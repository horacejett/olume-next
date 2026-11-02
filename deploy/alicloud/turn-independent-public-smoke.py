#!/usr/bin/python3 -I
"""固定 c.olume.cn 新实例的独立公网 peer 验收；短期 ICE JSON 仅从 stdin 输入。"""
from __future__ import annotations

import argparse
import contextlib
from datetime import datetime, timezone
import hashlib
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import select
import signal
import subprocess
import sys
import time

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('independent_mapped_base', Path(__file__).with_name('turn-mapped-loopback-smoke.py'))
mapped = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = mapped
spec.loader.exec_module(mapped)
public = mapped.public
HOST = 'c.olume.cn'
SERVER = '120.76.219.42'
PORT = 3478
TLS_PORT = 5349
POOL = (49160, 49259)
PROFILE = 'olume-public-independent-v1\n'
TIMEOUT = 35
FAILURES = {
    'OLUME_PUBLIC_ENDPOINT_DEPENDENT_MAPPING': 'PEER_MAPPING_DEPENDS_ON_RELAY_ENDPOINT',
    'OLUME_PUBLIC_RETURN_SOURCE_MISMATCH': 'RELAY_RETURN_SOURCE_MISMATCH',
    'OLUME_PUBLIC_RELAY_OUTSIDE_APPROVED_POOL': 'RELAY_OUTSIDE_APPROVED_POOL',
    'OLUME_PUBLIC_MAPPING_NOT_INDEPENDENT': 'PEER_MAPPING_NOT_INDEPENDENT',
    'OLUME_PUBLIC_PUNCH_NOT_OBSERVED': 'PEER_PUNCH_NOT_OBSERVED',
    'OLUME_PUBLIC_RETURN_NOT_OBSERVED': 'PEER_RETURN_NOT_OBSERVED',
}


def read_credentials(stdin) -> tuple[bytes, float]:
    public.require(not stdin.isatty(), 'PIPE_ICE_RESPONSE_REQUIRED')
    raw = bytearray()
    deadline = time.monotonic() + 10
    while True:
        remaining = deadline - time.monotonic()
        public.require(remaining > 0, 'ICE_INPUT_TIMEOUT')
        ready, _, _ = select.select([stdin.fileno()], [], [], remaining)
        public.require(ready, 'ICE_INPUT_TIMEOUT')
        chunk = os.read(stdin.fileno(), 4096)
        if not chunk:
            break
        raw.extend(chunk)
        public.require(len(raw) <= 16384, 'ICE_INPUT_TOO_LARGE')
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=public.unique_fields)
        public.require(isinstance(value, dict) and value.keys() == {'iceServers', 'expiresAt'}, 'INVALID_ICE_RESPONSE')
        public.require(isinstance(value['iceServers'], list) and len(value['iceServers']) == 1, 'INVALID_ICE_RESPONSE')
        server = value['iceServers'][0]
        public.require(isinstance(server, dict) and server.keys() == {'urls', 'username', 'credential'}, 'INVALID_ICE_RESPONSE')
        urls = server['urls']
        public.require(isinstance(urls, list) and len(urls) == 3 and all(isinstance(url, str) for url in urls)
                       and set(urls) == public.URLS, 'REQUIRED_PUBLIC_URLS_MISSING')
        username, password = server['username'], server['credential']
        public.require(isinstance(username, str) and re.fullmatch(r'[0-9]{10}:[a-f0-9]{64}', username), 'INVALID_SHORT_LIVED_USERNAME')
        public.require(isinstance(password, str) and re.fullmatch(r'[A-Za-z0-9+/]{27}=', password), 'INVALID_ICE_PASSWORD')
        public.require(isinstance(value['expiresAt'], str) and value['expiresAt'].endswith('Z'), 'INVALID_ICE_EXPIRY')
        expires = datetime.fromisoformat(value['expiresAt'][:-1] + '+00:00').timestamp()
        public.require(expires == int(username.split(':', 1)[0]), 'ICE_EXPIRY_MISMATCH')
        public.require(240 <= expires - time.time() <= 3600, 'FRESH_ICE_CREDENTIALS_REQUIRED')
        return (username + '\n' + password + '\n').encode('ascii'), expires
    except (ValueError, TypeError, KeyError, UnicodeError, RecursionError):
        raise public.SmokeError('INVALID_ICE_RESPONSE') from None


def checked_tool(filename: Path, digest: str, version_flag: str) -> Path:
    tool = public.checked_file(filename, executable=True)
    public.require(re.fullmatch(r'[0-9a-f]{64}', digest), 'INVALID_TOOL_DIGEST')
    public.require(hashlib.sha256(tool.read_bytes()).hexdigest() == digest, 'TOOL_DIGEST_MISMATCH')
    code, version = public.run_tool([str(tool), version_flag])
    public.require(code == 0 and version == PROFILE, 'PRODUCTION_INDEPENDENT_PROFILE_REQUIRED')
    return tool


def check_dns() -> None:
    # DNS 只核对固定端点；隔离子进程限时5秒，不继承凭据 stdin/env。
    query = ("import json,socket; print(json.dumps(sorted({row[4][0] for row in "
             "socket.getaddrinfo('c.olume.cn',3478,socket.AF_INET,socket.SOCK_DGRAM)})))")
    try:
        result = subprocess.run([sys.executable, '-I', '-c', query], stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=5, cwd='/', env=public.CLEAN_ENV)
    except subprocess.TimeoutExpired:
        raise public.SmokeError('APPROVED_DNS_LOOKUP_TIMEOUT') from None
    public.require(result.returncode == 0 and len(result.stdout) <= 4096, 'APPROVED_DNS_LOOKUP_FAILED')
    try:
        answers = json.loads(result.stdout)
    except (ValueError, UnicodeError):
        raise public.SmokeError('APPROVED_DNS_LOOKUP_FAILED') from None
    public.require(answers == [SERVER], 'DNS_DOES_NOT_MATCH_APPROVED_INSTANCE')


def endpoint(line: bytes, marker: bytes, *, relay: bool) -> tuple[str, int]:
    match = re.fullmatch(re.escape(marker) + rb' ([0-9.]{7,15}) ([0-9]{1,5})', line)
    public.require(match is not None, 'INVALID_PUBLIC_ENDPOINT')
    try:
        address = ipaddress.IPv4Address(match.group(1).decode('ascii'))
    except ValueError:
        raise public.SmokeError('INVALID_PUBLIC_ENDPOINT') from None
    port = int(match.group(2))
    public.require(0 < port <= 65535 and str(address).encode() == match.group(1), 'INVALID_PUBLIC_ENDPOINT')
    if relay:
        public.require(str(address) == SERVER and POOL[0] <= port <= POOL[1], 'RELAY_OUTSIDE_APPROVED_POOL')
    else:
        public.require(address.is_global and not address.is_multicast and str(address) != SERVER, 'PEER_MAPPING_NOT_INDEPENDENT')
    return str(address), port


def client_command(tool: Path, peer: tuple[str, int], transport: str, ca_file: Path | None) -> list[str]:
    flags = [] if transport == 'udp' else ['-t']
    if transport == 'tls':
        flags += ['-S'] + (['-E', str(ca_file)] if ca_file else [])
    return [str(tool), '--olume-independent-probe', '-c', '--no-even-port', '-X', '-m', '1', '-n', '20',
            '-l', '64', '-z', '20', '-L', '0.0.0.0', '-e', peer[0], '-r', str(peer[1]),
            '-p', str(TLS_PORT if transport == 'tls' else PORT), *flags, HOST]


def collect(instance) -> tuple[int | None, str]:
    if instance is None:
        return None, ''
    try:
        if not instance.process.stdin.closed:
            instance.send(b'', close=True)
        return instance.finish()
    except Exception:
        return instance.process.poll(), instance.output.decode('utf-8', errors='replace')


def diagnostics(transport: str, stage: str, client_code, client_log: str, peer_code, peer_log: str) -> dict[str, object]:
    counts = public.safe_diagnostics(transport, client_code, client_log)
    return {'stage': stage, 'client': counts, 'peerExitCode': peer_code,
            'mappingChecks': public.marker_count(peer_log, 'OLUME_STUN_MAPPING_VERIFIED'),
            'punchSent': public.marker_count(peer_log, 'OLUME_PUBLIC_PUNCH_SENT'),
            'punchVerified': public.marker_count(client_log, 'OLUME_PUBLIC_PUNCH_VERIFIED'),
            'returnVerified': public.marker_count(peer_log, 'OLUME_PUBLIC_RETURN_VERIFIED'),
            'peerEchoes': public.marker_count(peer_log, 'OLUME_MAPPED_PEER_ECHO_VERIFIED'),
            'peerRejected': public.marker_count(peer_log, 'OLUME_MAPPED_PEER_REJECTED'),
            'stunErrors': [{'phase': phase, 'code': int(code)} for phase, code in
                           re.findall(r'^OLUME_PUBLIC_STUN_ERROR (allocate|channel_bind|refresh) ([3-6][0-9]{2})$', client_log, re.M)][:8],
            'quotaReleaseConfirmed': False,
            'releaseAcknowledgementsComplete': counts['authenticatedAllocations'] > 0 and
                                counts['authenticatedAllocations'] == counts['releaseAcknowledgements']}


def run_case(uclient: Path, peer_tool: Path, payload: bytes, transport: str,
             ca_file: Path | None, *, negative: bool = False) -> dict[str, object]:
    stage = 'stun-mapping'
    peer = client = None
    client_code = peer_code = None
    client_log = peer_log = ''
    with contextlib.ExitStack() as stack:
        try:
            peer = stack.enter_context(mapped.child([str(peer_tool), '--olume-independent-peer'], Path('/')))
            peer.deadline = time.monotonic() + TIMEOUT
            challenge = secrets.token_hex(48).encode() + b'\n'
            peer.send(challenge)
            mapping = endpoint(peer.until(b'OLUME_STUN_MAPPING '), b'OLUME_STUN_MAPPING', relay=False)
            stage = 'allocate-and-bind'
            client = stack.enter_context(mapped.child(client_command(uclient, mapping, transport, ca_file), Path('/')))
            client.deadline = time.monotonic() + TIMEOUT
            client.send(payload + challenge)
            if negative:
                client.send(b'', close=True)
                client_code, client_log = client.finish()
                public.rejection_result(client_code, client_log, transport)
                peer_code, peer_log = collect(peer)
                return {'wrongPasswordRejected': True, 'authenticatedAllocations': 0, 'releaseAcknowledgements': 0}
            relay = endpoint(client.until(b'OLUME_RELAY_ENDPOINT '), b'OLUME_RELAY_ENDPOINT', relay=True)
            stage = 'same-socket-punch'
            peer.send((relay[0] + ' ' + str(relay[1]) + '\n').encode(), close=True)
            client.send(b'PUNCH\n')
            public.require(peer.until(b'OLUME_MAPPED_PEER_READY') == b'OLUME_MAPPED_PEER_READY', 'PEER_RETURN_NOT_CONFIRMED')
            stage = 'data-and-release'
            client.send(b'READY\n', close=True)
            peer_code, peer_log = peer.finish()
            client_code, client_log = client.finish()
            result = mapped.external.transfer_result(client_code, client_log, transport)
            detail = diagnostics(transport, stage, client_code, client_log, peer_code, peer_log)
            public.require(peer_code == 0 and detail['mappingChecks'] == 2 and detail['punchSent'] == 1
                           and detail['punchVerified'] == 1 and detail['returnVerified'] == 1
                           and detail['peerEchoes'] == 20 and detail['peerRejected'] == 0, 'INDEPENDENT_PEER_PROOF_INCOMPLETE')
            return {**result, 'sameSocketMappingChecks': 2, 'relayEndpointPunchVerified': True,
                    'exactRelayReturnVerified': True, 'sourcePinnedPeerEchoes': 20}
        except Exception as error:
            # 先向等待 READY 的客户端发 EOF，尽量取得 Refresh(0) 回执；不重试 allocation。
            if client_log == '':
                client_code, client_log = collect(client)
            if peer_log == '':
                peer_code, peer_log = collect(peer)
            reason = str(error) if isinstance(error, public.SmokeError) else 'PUBLIC_INDEPENDENT_CASE_FAILED'
            for marker, code in FAILURES.items():
                if public.marker_count(client_log + '\n' + peer_log, marker):
                    reason = code
                    break
            raise public.SmokeError(reason, diagnostics(transport, stage, client_code, client_log, peer_code, peer_log)) from None


def execute(uclient: Path, peer: Path, payload: bytes, expires: float, ca_file: Path | None) -> dict[str, object]:
    checks = {}
    wrong = payload.split(b'\n', 1)[0] + b'\n' + secrets.token_urlsafe(24).encode() + b'\n'
    for transport in ('udp', 'tcp', 'tls'):
        public.require(expires - time.time() > 3 * TIMEOUT + 15, 'ICE_CREDENTIALS_EXPIRE_DURING_TEST')
        outcomes = {}
        for phase, credential, negative in (('before', payload, False), ('wrongPassword', wrong, True), ('after', payload, False)):
            try:
                outcomes[phase] = run_case(uclient, peer, credential, transport, ca_file, negative=negative)
            except public.SmokeError as error:
                detail = {**(error.diagnostics or {}), 'case': phase, 'completedChecks': checks, 'currentChecks': outcomes}
                raise public.SmokeError(str(error), detail) from None
        checks[transport] = {'before': outcomes['before'], 'wrongPasswordRejected': True, 'after': outcomes['after']}
    return checks


class PublicParser(argparse.ArgumentParser):
    def error(self, _message):
        # 参数误放密码时也不由 argparse 回显原 argv。
        self.exit(2, json.dumps({'status': 'error', 'code': 'INVALID_ARGUMENTS', 'publicRelayPoolVerified': False}) + '\n')


def main() -> int:
    parser = PublicParser(description=__doc__)
    parser.add_argument('--uclient', type=Path, required=True)
    parser.add_argument('--uclient-sha256', required=True)
    parser.add_argument('--peer', type=Path, required=True)
    parser.add_argument('--peer-sha256', required=True)
    parser.add_argument('--ca-file', type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    def interrupted(_signal, _frame):
        raise public.SmokeError('INTERRUPTED_CLEANUP_UNCONFIRMED')
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    try:
        public.require(os.getuid() != 0 and os.getuid() == os.geteuid(), 'SEPARATE_NONROOT_TEST_USER_REQUIRED')
        uclient = checked_tool(args.uclient, args.uclient_sha256, '--olume-independent-probe-version')
        peer = checked_tool(args.peer, args.peer_sha256, '--olume-independent-peer-version')
        ca_file = public.checked_file(args.ca_file) if args.ca_file else None
        payload, expires = read_credentials(sys.stdin.buffer)
        check_dns()
        checks = execute(uclient, peer, payload, expires, ca_file)
        print(json.dumps({'status': 'ok', 'scope': 'public-independent-peer-same-socket-udp-relay',
                          'host': HOST, 'approvedIpv4': SERVER, 'relayPool': list(POOL), 'sourceCommit': public.SOURCE,
                          'checkedAt': datetime.now(timezone.utc).isoformat(), 'publicRelayPoolVerified': True,
                          'endpointIndependentNatProven': False, 'checks': checks,
                          'toolSha256': {'uclient': args.uclient_sha256, 'peer': args.peer_sha256}}))
        return 0
    except Exception as error:
        result = {'status': 'error', 'code': str(error) if isinstance(error, public.SmokeError) else 'PUBLIC_INDEPENDENT_SMOKE_FAILED',
                  'publicRelayPoolVerified': False, 'releaseAcknowledgementsComplete': False, 'quotaReleaseConfirmed': False}
        if isinstance(error, public.SmokeError) and error.diagnostics is not None:
            result['diagnostics'] = error.diagnostics
            result['releaseAcknowledgementsComplete'] = error.diagnostics.get('releaseAcknowledgementsComplete', False)
        print(json.dumps(result), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
