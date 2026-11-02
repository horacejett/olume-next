#!/usr/bin/python3 -I
"""仅 IPv4 回环：原 coturn peer 与独立 allocation；不接受公网地址或凭据。"""
from __future__ import annotations

import argparse
import base64
import contextlib
from dataclasses import dataclass
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


public = module('public_turn', 'turn-public-smoke.py')
loop = module('loop_turn', 'turn-loopback-smoke.py')


@dataclass
class LocalEnvironment:
    port: int
    peer_port: int
    payload: bytes
    certificate: Path
    directory: Path
    server: subprocess.Popen


def checked_tools(directory: Path) -> Path:
    public.require(directory.is_absolute(), 'ABSOLUTE_TOOLS_DIRECTORY_REQUIRED')
    for name in ('turnserver', 'turnutils_uclient', 'turnutils_peer'):
        public.checked_file(directory / name, executable=True)
    code, profile = public.run_tool([str(directory / 'turnutils_uclient'), '--olume-external-probe-version'])
    public.require(code == 0 and profile == 'olume-external-turn-v1\n', 'EXTERNAL_PEER_PROFILE_REQUIRED')
    return directory


@contextlib.contextmanager
def local_environment(tools: Path, openssl: Path, *, stun: bool = False):
    with tempfile.TemporaryDirectory(prefix='turn-external-local-') as temporary:
        root = Path(temporary).resolve()
        certificate, key = root / 'cert.pem', root / 'key.pem'
        made = subprocess.run([str(openssl), 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                               '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
                               '-keyout', str(key), '-out', str(certificate)], capture_output=True, timeout=15,
                              env=public.CLEAN_ENV)
        public.require(made.returncode == 0, 'SYNTHETIC_CERTIFICATE_FAILED')
        secret = 'SYNTHETIC_' + secrets.token_hex(32)
        username = str(int(time.time()) + 600) + ':' + 'a' * 64
        password = base64.b64encode(hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()).decode()
        payload = (username + '\n' + password + '\n').encode()
        with loop.reserved_ports() as (port, minimum, maximum, sockets):
            command = loop.server_command(tools / 'turnserver', port, minimum, maximum, secret)
            command.remove('--no-tls')
            if stun:
                command.remove('--no-stun')
            command += ['--tls-listening-port=' + str(port + 1), '--cert=' + str(certificate), '--pkey=' + str(key)]
            for descriptor in sockets:
                descriptor.close()
            with loop.child(command, root / 'server.log', root) as server:
                loop.wait_ready(server, port)
                yield LocalEnvironment(port, port + 4, payload, certificate, root, server)


@contextlib.contextmanager
def official_peer(tools: Path, fixture: LocalEnvironment):
    command = [str(tools / 'turnutils_peer'), '-L', '127.0.0.1', '-p', str(fixture.peer_port)]
    with loop.child(command, fixture.directory / ('peer-' + secrets.token_hex(4) + '.log'), fixture.directory) as peer:
        deadline = time.monotonic() + 5
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.bind(('127.0.0.1', 0))
            probe.settimeout(0.1)
            target = ('127.0.0.1', fixture.peer_port)
            while True:
                public.require(peer.poll() is None and time.monotonic() < deadline, 'PEER_NOT_READY')
                nonce = secrets.token_bytes(32)
                probe.sendto(nonce, target)
                try:
                    reply, source = probe.recvfrom(128)
                except socket.timeout:
                    continue
                if source == target and hmac.compare_digest(reply, nonce):
                    break
        yield peer


def client_command(client: Path, fixture: LocalEnvironment, transport: str) -> list[str]:
    flags = [] if transport == 'udp' else ['-t']
    if transport == 'tls':
        flags += ['-S', '-E', str(fixture.certificate)]
    return [str(client), '--olume-external-peer-probe', '-c', '--no-even-port', '-X', '-m', '1', '-n', '20',
            '-l', '64', '-z', '20', '-L', '127.0.0.1', '-e', '127.0.0.1', '-r', str(fixture.peer_port),
            '-p', str(fixture.port + 1 if transport == 'tls' else fixture.port), *flags, 'localhost']


def transfer_result(code: int, log: str, transport: str) -> dict[str, object]:
    stats = public.safe_diagnostics(transport, code, log)
    public.require(code == 0, 'EXTERNAL_CLIENT_FAILED')
    public.require([stats[key] for key in ('sent', 'received', 'lost', 'dropped')] == [20, 20, 0, 0],
                   'EXTERNAL_INCOMPLETE_TRANSFER')
    public.require(stats['authenticatedAllocations'] == stats['releaseAcknowledgements'] == 2,
                   'EXTERNAL_AUTH_OR_RELEASE_UNCONFIRMED')
    verified = public.marker_count(log, 'OLUME_PEER_ECHO_VERIFIED')
    public.require(verified == 20, 'EXTERNAL_FRESH_UNIQUE_ECHO_UNCONFIRMED')
    public.require(transport != 'tls' or public.marker_count(log, 'OLUME_TLS_VERIFIED') == 2, 'TLS_IDENTITY_NOT_PROVEN')
    return {**stats, 'freshUniqueEchoes': verified, 'tlsHostnameVerified': transport == 'tls'}


def execute(tools: Path, openssl: Path) -> dict[str, object]:
    checks = {}
    with local_environment(tools, openssl) as fixture, official_peer(tools, fixture):
        client = tools / 'turnutils_uclient'
        wrong = fixture.payload.split(b'\n')[0] + b'\nSYNTHETIC_WRONG_PASSWORD\n'
        for transport in ('udp', 'tcp', 'tls'):
            command = client_command(client, fixture, transport)
            before = transfer_result(*public.run_tool(command, fixture.payload, transport=transport), transport)
            public.rejection_result(*public.run_tool(command, wrong, transport=transport), transport)
            after = transfer_result(*public.run_tool(command, fixture.payload, transport=transport), transport)
            checks[transport] = {'before': before, 'wrongPasswordRejected': True, 'after': after}
        public.require(fixture.server.poll() is None, 'SYNTHETIC_SERVER_EXITED')
    return {'status': 'ok', 'scope': 'independent-peer-loopback-synthetic-only', 'publicRelayPoolVerified': False,
            'sourceCommit': public.SOURCE, 'checks': checks,
            'toolSha256': {name: hashlib.sha256((tools / name).read_bytes()).hexdigest()
                           for name in ('turnserver', 'turnutils_uclient', 'turnutils_peer')}}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools-dir', type=Path, required=True)
    parser.add_argument('--openssl', type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    def interrupted(_signal, _frame):
        raise public.SmokeError('INTERRUPTED_CLEANUP_UNCONFIRMED')
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    try:
        public.require(os.getuid() != 0 and os.getuid() == os.geteuid(), 'SEPARATE_NONROOT_TEST_USER_REQUIRED')
        tools = checked_tools(args.tools_dir)
        openssl = args.openssl.resolve(strict=True)
        public.checked_file(openssl, executable=True)
        print(json.dumps(execute(tools, openssl)))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, (public.SmokeError, loop.SmokeError)) else 'EXTERNAL_LOCAL_TEST_FAILED'
        print(json.dumps({'status': 'error', 'code': code, 'publicRelayPoolVerified': False}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
