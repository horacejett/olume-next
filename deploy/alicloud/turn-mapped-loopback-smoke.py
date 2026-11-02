#!/usr/bin/python3 -I
"""同 socket STUN + 独立 coturn peer；仅固定 IPv4 回环，不接受公网地址/凭据。"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import importlib.util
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
spec = importlib.util.spec_from_file_location('external_mapped_base', Path(__file__).with_name('turn-external-loopback-smoke.py'))
external = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = external
spec.loader.exec_module(external)
public, loop = external.public, external.loop


class ControlChild:
    """有界私密控制管道；不向报告输出地址、原日志、凭据或 challenge。"""
    def __init__(self, command: list[str], directory: Path):
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                        cwd=directory, env=public.CLEAN_ENV, start_new_session=True, bufsize=0)
        self.deadline = time.monotonic() + 25
        self.pending = b''
        self.output = bytearray()

    def send(self, data: bytes, *, close: bool = False):
        self.process.stdin.write(data)
        self.process.stdin.flush()
        if close:
            self.process.stdin.close()

    def line(self) -> bytes | None:
        while b'\n' not in self.pending:
            remaining = self.deadline - time.monotonic()
            public.require(remaining > 0, 'MAPPED_CONTROL_TIMEOUT')
            readable, _, _ = select.select([self.process.stdout.fileno()], [], [], remaining)
            public.require(readable, 'MAPPED_CONTROL_TIMEOUT')
            chunk = os.read(self.process.stdout.fileno(), 4096)
            if not chunk:
                public.require(not self.pending, 'MAPPED_INCOMPLETE_CONTROL_LINE')
                return None
            self.output.extend(chunk)
            public.require(len(self.output) <= 512 * 1024, 'MAPPED_OUTPUT_TOO_LARGE')
            self.pending += chunk
        line, self.pending = self.pending.split(b'\n', 1)
        return line

    def until(self, prefix: bytes) -> bytes:
        while True:
            line = self.line()
            public.require(line is not None, 'MAPPED_CONTROL_CLOSED')
            if line.startswith(prefix):
                return line

    def finish(self) -> tuple[int, str]:
        while self.line() is not None:
            pass
        code = self.process.wait(timeout=max(0.001, self.deadline - time.monotonic()))
        return code, self.output.decode('utf-8', errors='replace')

    def close(self):
        # 控制握手失败先给 EOF，让原 CLI 有机会发送 Refresh(0)，再限时清理本进程组。
        try:
            self.process.stdin.close()
            if self.process.poll() is None:
                try:
                    self.process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            loop.stop_process(self.process)
            self.process.stdout.close()


@contextlib.contextmanager
def child(command: list[str], directory: Path):
    instance = ControlChild(command, directory)
    try:
        yield instance
    finally:
        instance.close()


def checked_tools(directory: Path) -> Path:
    external.checked_tools(directory)
    for name, flag, expected in (
        ('turnutils_uclient', '--olume-mapped-probe-version', 'olume-mapped-turn-v1\n'),
        ('turnutils_peer', '--olume-mapped-peer-version', 'olume-mapped-peer-v1\n'),
    ):
        code, version = public.run_tool([str(directory / name), flag])
        public.require(code == 0 and version == expected, 'MAPPED_PROFILE_REQUIRED')
    return directory


def endpoint(line: bytes, marker: bytes, minimum: int, maximum: int) -> int:
    match = re.fullmatch(re.escape(marker) + rb' 127\.0\.0\.1 ([0-9]{5})', line)
    public.require(match is not None, 'MAPPED_ENDPOINT_INVALID')
    port = int(match.group(1))
    public.require(minimum <= port <= maximum, 'MAPPED_ENDPOINT_OUTSIDE_LOCAL_POOL')
    return port


def peer_command(tools: Path, fixture) -> list[str]:
    return [str(tools / 'turnutils_peer'), '--olume-mapped-peer', str(fixture.port), str(fixture.peer_port)]


def client_command(tools: Path, fixture, transport: str) -> list[str]:
    command = external.client_command(tools / 'turnutils_uclient', fixture, transport)
    command[1] = '--olume-mapped-peer-probe'
    return command


def run_transfer(tools: Path, fixture, transport: str) -> dict[str, object]:
    challenge = secrets.token_hex(48).encode() + b'\n'
    with child(peer_command(tools, fixture), fixture.directory) as peer:
        peer.send(challenge)
        endpoint(peer.until(b'OLUME_STUN_MAPPING '), b'OLUME_STUN_MAPPING', fixture.peer_port, fixture.peer_port)
        with child(client_command(tools, fixture, transport), fixture.directory) as client:
            client.send(fixture.payload + challenge)
            relay_port = endpoint(client.until(b'OLUME_RELAY_ENDPOINT '), b'OLUME_RELAY_ENDPOINT', fixture.port + 8, fixture.port + 39)
            peer.send(('127.0.0.1 ' + str(relay_port) + '\n').encode(), close=True)
            public.require(peer.until(b'OLUME_MAPPED_PEER_READY') == b'OLUME_MAPPED_PEER_READY', 'MAPPED_PEER_NOT_READY')
            client.send(b'READY\n', close=True)
            peer_code, peer_log = peer.finish()
            code, log = client.finish()
    result = external.transfer_result(code, log, transport)
    public.require(peer_code == 0 and public.marker_count(peer_log, 'OLUME_STUN_MAPPING_VERIFIED') == 2
                   and public.marker_count(peer_log, 'OLUME_MAPPED_PEER_ECHO_VERIFIED') == 20
                   and public.marker_count(peer_log, 'OLUME_MAPPED_PEER_REJECTED') == 0, 'MAPPED_PEER_PROOF_INCOMPLETE')
    return {**result, 'sameSocketMappingChecks': 2, 'sourcePinnedPeerEchoes': 20}


def execute(tools: Path, openssl: Path) -> dict[str, object]:
    checks = {}
    with external.local_environment(tools, openssl, stun=True) as fixture:
        wrong = fixture.payload.split(b'\n')[0] + b'\nSYNTHETIC_WRONG_PASSWORD\n'
        for transport in ('udp', 'tcp', 'tls'):
            before = run_transfer(tools, fixture, transport)
            public.rejection_result(*public.run_tool(client_command(tools, fixture, transport),
                                                     wrong + secrets.token_hex(48).encode() + b'\n',
                                                     transport=transport), transport)
            after = run_transfer(tools, fixture, transport)
            checks[transport] = {'before': before, 'wrongPasswordRejected': True, 'after': after}
        public.require(fixture.server.poll() is None, 'SYNTHETIC_SERVER_EXITED')
    return {'status': 'ok', 'scope': 'same-socket-stun-independent-peer-loopback-only', 'publicRelayPoolVerified': False,
            'publicNatMappingVerified': False, 'sourceCommit': public.SOURCE, 'checks': checks,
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
        code = str(error) if isinstance(error, (public.SmokeError, loop.SmokeError)) else 'MAPPED_LOCAL_TEST_FAILED'
        print(json.dumps({'status': 'error', 'code': code, 'publicRelayPoolVerified': False,
                          'publicNatMappingVerified': False}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
