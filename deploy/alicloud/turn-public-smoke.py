#!/usr/bin/python3 -I
"""使用带最小验收补丁的 coturn 4.18.0，验证 c.olume.cn；不读取 shared secret。"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import select
import signal
import stat
import subprocess
import sys
import time

HOST = 'c.olume.cn'
SOURCE = '23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b'
PROFILE = b'olume-public-turn-v1\n'
TIMEOUT = 25
MAX_OUTPUT = 1024 * 1024
CLEAN_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
URLS = {'turn:c.olume.cn:3478?transport=udp', 'turn:c.olume.cn:3478?transport=tcp',
        'turns:c.olume.cn:5349?transport=tcp'}


class SmokeError(Exception):
    """只携带固定错误码与脱敏计数，不包含文件内容或原工具输出。"""

    def __init__(self, code: str, diagnostics: dict[str, object] | None = None):
        super().__init__(code)
        self.diagnostics = diagnostics


def require(condition: object, code: str) -> None:
    if not condition:
        raise SmokeError(code)


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'DUPLICATE_JSON_FIELD')
        result[key] = value
    return result


def read_credentials(filename: Path) -> tuple[bytes, float]:
    require(filename.is_absolute(), 'ABSOLUTE_CREDENTIAL_PATH_REQUIRED')
    descriptor = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, 'rb') as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid()
                and stat.S_IMODE(info.st_mode) == 0o600 and info.st_size <= 16384, 'PRIVATE_0600_CREDENTIAL_FILE_REQUIRED')
        raw = stream.read(16385)
    require(len(raw) <= 16384, 'CREDENTIAL_FILE_TOO_LARGE')
    try:
        value = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_fields)
        require(isinstance(value, dict) and value.keys() == {'iceServers', 'expiresAt'}, 'INVALID_ICE_RESPONSE')
        require(isinstance(value['iceServers'], list) and len(value['iceServers']) == 1, 'INVALID_ICE_RESPONSE')
        server = value['iceServers'][0]
        require(isinstance(server, dict) and server.keys() == {'urls', 'username', 'credential'}, 'INVALID_ICE_RESPONSE')
        urls = server['urls']
        require(isinstance(urls, list) and len(urls) == len(URLS) and all(isinstance(url, str) for url in urls)
                and set(urls) == URLS, 'REQUIRED_PUBLIC_URLS_MISSING')
        username, password = server['username'], server['credential']
        require(isinstance(username, str) and re.fullmatch(r'[0-9]{10}:[a-f0-9]{64}', username), 'INVALID_SHORT_LIVED_USERNAME')
        require(isinstance(password, str) and re.fullmatch(r'[A-Za-z0-9+/]{27}=', password), 'INVALID_ICE_PASSWORD')
        require(isinstance(value['expiresAt'], str) and value['expiresAt'].endswith('Z'), 'INVALID_ICE_EXPIRY')
        expires = datetime.fromisoformat(value['expiresAt'][:-1] + '+00:00').timestamp()
        require(expires == int(username.split(':', 1)[0]), 'ICE_EXPIRY_MISMATCH')
        require(240 <= expires - time.time() <= 3600, 'FRESH_ICE_CREDENTIALS_REQUIRED')
        return (username + '\n' + password + '\n').encode('ascii'), expires
    except (ValueError, TypeError, KeyError, UnicodeError, RecursionError):
        raise SmokeError('INVALID_ICE_RESPONSE') from None


def checked_file(filename: Path, executable: bool = False) -> Path:
    require(filename.is_absolute(), 'ABSOLUTE_TOOL_PATH_REQUIRED')
    info = filename.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o7022,
            'UNTRUSTED_TOOL_OR_CA_FILE')
    require(not executable or os.access(filename, os.X_OK), 'TOOL_NOT_EXECUTABLE')
    return filename.resolve(strict=True)


def stop_process(process: subprocess.Popen) -> None:
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        process.wait()
        return
    try:
        process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=2)


def run_tool(argv: list[str], payload: bytes = b'', *, transport: str | None = None) -> tuple[int, str]:
    # 原始日志仅在有界内存中解析，不落盘、不转发；秘密只经过 stdin。
    process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                               cwd='/', env=CLEAN_ENV, close_fds=True, start_new_session=True, shell=False)
    deadline = time.monotonic() + TIMEOUT
    output = bytearray()
    try:
        try:
            process.stdin.write(payload)
            process.stdin.close()
        except BrokenPipeError:
            pass
        while True:
            remaining = deadline - time.monotonic()
            require(remaining > 0, 'TOOL_TIMEOUT_CLEANUP_UNCONFIRMED')
            ready, _, _ = select.select([process.stdout], [], [], remaining)
            require(ready, 'TOOL_TIMEOUT_CLEANUP_UNCONFIRMED')
            chunk = os.read(process.stdout.fileno(), 8192)
            if not chunk:
                break
            output.extend(chunk)
            require(len(output) <= MAX_OUTPUT, 'TOOL_OUTPUT_LIMIT_CLEANUP_UNCONFIRMED')
        code = process.wait(timeout=max(0.001, deadline - time.monotonic()))
        return code, output.decode('utf-8', errors='replace')
    except Exception as error:
        if isinstance(error, SmokeError):
            code = str(error)
        elif isinstance(error, subprocess.TimeoutExpired):
            code = 'TOOL_TIMEOUT_CLEANUP_UNCONFIRMED'
        else:
            code = 'TOOL_FAILED_CLEANUP_UNCONFIRMED'
        diagnostics = safe_diagnostics(transport, process.poll(), output.decode('utf-8', errors='replace')) if transport else None
        raise SmokeError(code, diagnostics) from None
    finally:
        stop_process(process)
        try:
            process.stdin.close()
        except BrokenPipeError:
            pass
        process.stdout.close()


def client_command(tool: Path, transport: str, ca_file: Path | None) -> list[str]:
    flags = [] if transport == 'udp' else ['-t']
    if transport == 'tls':
        flags += ['-S'] + (['-E', str(ca_file)] if ca_file else [])
    return [str(tool), '--olume-public-probe', '-y', '-c', '--no-even-port', '-X', '-m', '2', '-n', '10',
            '-l', '64', '-z', '20', '-p', '5349' if transport == 'tls' else '3478', *flags, HOST]


def marker_count(log: str, marker: str) -> int:
    return log.splitlines().count(marker)


def safe_diagnostics(transport: str, code: int | None, log: str) -> dict[str, object]:
    """只取固定格式的最终统计；msz 进度行不能冒充最终结果，缺失用 null。"""
    counts = re.findall(r'(?:^|\n)(?:[^\n]* start_mclient: )?'
                        r'tot_send_msgs=([0-9]{1,10}), tot_recv_msgs=([0-9]{1,10})\r?(?=\n|$)', log)
    losses = re.findall(r'(?:^|\n)(?:[^\n]* INFO )?Total lost packets ([0-9]{1,10}) \([0-9.]+%\), '
                        r'total send dropped ([0-9]{1,10})(?: \([0-9.]+%\))?\r?(?=\n|$)', log)
    sent, received = map(int, counts[-1]) if counts else (None, None)
    lost, dropped = map(int, losses[-1]) if losses else (None, None)
    result = {'transport': transport, 'exitCode': code, 'sent': sent, 'received': received, 'lost': lost, 'dropped': dropped,
              'authenticatedAllocations': marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED'),
              'releaseAcknowledgements': marker_count(log, 'OLUME_RELEASE_ACKNOWLEDGED')}
    # 仅返回协议数字和固定枚举；服务端错误文本、地址、用户名与原日志均不输出。
    errors = sorted({int(value) for value in re.findall(r'\berror ([345][0-9]{2}) \(', log)})
    stages = [name for text, name in (
        ('Cannot complete Allocation', 'allocation'), ('Cannot complete Refresh', 'refresh'),
        ('Allocation Bandwidth Quota Reached', 'allocation-bandwidth-quota'),
        ('channel bind error', 'channel-bind'), ('create permission error', 'permission'),
        ('recv:', 'receive'), ('send:', 'send'), ('bind:', 'bind'), ('connect:', 'connect'),
    ) if text in log]
    system_errors = [name for text, name in (
        ('Resource temporarily unavailable', 'temporarily-unavailable'),
        ('Connection refused', 'connection-refused'), ('Network is unreachable', 'network-unreachable'),
        ('Operation timed out', 'timed-out'), ('Address already in use', 'address-in-use'),
    ) if text in log]
    if errors: result['stunErrorCodes'] = errors
    if stages: result['failureStages'] = stages
    if system_errors: result['systemErrors'] = system_errors
    return result


def transfer_result(code: int, log: str, transport: str) -> dict[str, object]:
    require(code == 0, 'CLIENT_FAILED_CLEANUP_UNCONFIRMED')
    counts = re.findall(r'tot_send_msgs=(\d+), tot_recv_msgs=(\d+)', log)
    losses = re.findall(r'Total lost packets (\d+) .*?total send dropped (\d+)', log)
    require(counts and losses, 'MISSING_TRANSFER_SUMMARY')
    require(tuple(map(int, counts[-1])) == (20, 20) and tuple(map(int, losses[-1])) == (0, 0), 'INCOMPLETE_TRANSFER')
    require(marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED') == 3, 'AUTHENTICATED_ALLOCATIONS_NOT_PROVEN')
    require(marker_count(log, 'OLUME_RELEASE_ACKNOWLEDGED') == 3, 'ALLOCATION_CLEANUP_UNCONFIRMED')
    require(transport != 'tls' or marker_count(log, 'OLUME_TLS_VERIFIED') == 3, 'TLS_IDENTITY_NOT_PROVEN')
    return {'sent': 20, 'received': 20, 'lost': 0, 'dropped': 0, 'authenticatedAllocations': 3,
            'releaseAcknowledgements': 3, 'tlsHostnameVerified': transport == 'tls'}


def rejection_result(code: int, log: str, transport: str) -> None:
    require(code == 76 and marker_count(log, 'OLUME_AUTH_REJECTED_401') == 1
            and marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED') == 0
            and not re.search(r'tot_recv_msgs=[1-9]', log), 'WRONG_PASSWORD_REJECTION_NOT_PROVEN')
    require(transport != 'tls' or marker_count(log, 'OLUME_TLS_VERIFIED') == 1, 'TLS_IDENTITY_NOT_PROVEN')


def run_case(tool: Path, transport: str, payload: bytes, ca_file: Path | None,
             *, negative: bool = False) -> dict[str, object] | None:
    code, log = run_tool(client_command(tool, transport, ca_file), payload, transport=transport)
    try:
        if negative:
            rejection_result(code, log, transport)
            return None
        return transfer_result(code, log, transport)
    except SmokeError as error:
        raise SmokeError(str(error), safe_diagnostics(transport, code, log)) from None


def execute_cases(tool: Path, payload: bytes, expires: float, ca_file: Path | None) -> dict[str, object]:
    results = {}
    username = payload.split(b'\n', 1)[0]
    wrong = username + b'\n' + secrets.token_urlsafe(24).encode('ascii') + b'\n'
    for transport in ('udp', 'tcp', 'tls'):
        require(expires - time.time() > 3 * TIMEOUT + 10, 'ICE_CREDENTIALS_EXPIRE_DURING_TEST')
        before = run_case(tool, transport, payload, ca_file)
        run_case(tool, transport, wrong, ca_file, negative=True)
        after = run_case(tool, transport, payload, ca_file)
        results[transport] = {'before': before, 'wrongPasswordRejected': True, 'after': after}
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--uclient', type=Path, required=True)
    parser.add_argument('--uclient-sha256', required=True)
    parser.add_argument('--credentials-file', type=Path, required=True)
    parser.add_argument('--ca-file', type=Path)
    args = parser.parse_args()
    def interrupted(_number, _frame):
        raise SmokeError('INTERRUPTED_CLEANUP_UNCONFIRMED')
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    os.umask(0o077)
    try:
        require(os.getuid() != 0 and os.getuid() == os.geteuid(), 'SEPARATE_NONROOT_TEST_USER_REQUIRED')
        tool = checked_file(args.uclient, executable=True)
        require(re.fullmatch(r'[0-9a-f]{64}', args.uclient_sha256), 'INVALID_TOOL_DIGEST')
        require(hashlib.sha256(tool.read_bytes()).hexdigest() == args.uclient_sha256, 'TOOL_DIGEST_MISMATCH')
        ca_file = checked_file(args.ca_file) if args.ca_file else None
        code, profile = run_tool([str(tool), '--olume-probe-version'])
        require(code == 0 and profile.encode() == PROFILE, 'PATCHED_UCLIENT_REQUIRED')
        payload, expires = read_credentials(args.credentials_file)
        result = {'status': 'ok', 'scope': 'public-turn-ipv4-c2c-udp-relay', 'host': HOST,
                  'sourceCommit': SOURCE, 'uclientSha256': args.uclient_sha256,
                  'caSha256': hashlib.sha256(ca_file.read_bytes()).hexdigest() if ca_file else None,
                  'checkedAt': datetime.now(timezone.utc).isoformat(),
                  'checks': execute_cases(tool, payload, expires, ca_file)}
        print(json.dumps(result))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, SmokeError) else 'PUBLIC_TURN_SMOKE_FAILED'
        result = {'status': 'error', 'code': code, 'cleanupConfirmed': False}
        if isinstance(error, SmokeError) and error.diagnostics is not None:
            result['diagnostics'] = error.diagnostics
        print(json.dumps(result), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
