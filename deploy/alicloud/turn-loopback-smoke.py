#!/usr/bin/python3 -I
"""只编排 coturn 4.18.0 官方工具；新临时目录、合成密钥、IPv4 loopback。"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import signal
import socket
import stat
import subprocess
import sys
import time

VERSION = '4.18.0'
SOURCE_COMMIT = '23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b'
CLIENT_TIMEOUT = 30
START_TIMEOUT = 8
CLEAN_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
MESSAGES = 10
CLIENTS = 2


class SmokeError(Exception):
    """错误仅输出固定原因；原始官方工具日志保留在私密临时目录。"""


def require(value: object, code: str) -> None:
    if not value:
        raise SmokeError(code)


def prepare_paths(tools: str, temporary: str) -> tuple[Path, Path]:
    require(os.geteuid() != 0 and pwd.getpwuid(os.geteuid()).pw_name not in ('olume', 'olume-turn'), 'USE_SEPARATE_NONROOT_TEST_USER')
    require(Path(tools).is_absolute() and Path(temporary).is_absolute(), 'ABSOLUTE_PATH_REQUIRED')
    require(not any(character in tools + temporary for character in '\r\n\0'), 'INVALID_PATH')
    directory = Path(tools).resolve(strict=True)
    require(directory.is_dir(), 'TOOLS_DIRECTORY_REQUIRED')
    requested = Path(temporary)
    parent = requested.parent.resolve(strict=True)
    target = parent / requested.name
    roots = (Path('/tmp').resolve(), Path('/var/tmp').resolve())
    require(any(root in target.parents for root in roots), 'TEMP_DIRECTORY_REQUIRED')
    require(directory not in target.parents and target not in directory.parents and target != directory, 'PATH_OVERLAP')
    require(not target.exists() and not target.is_symlink(), 'TARGET_EXISTS')
    for name in ('turnserver', 'turnutils_uclient'):
        executable = directory / name
        info = executable.lstat()
        require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o7022 and os.access(executable, os.X_OK), 'INVALID_TOOL_FILE')
    target.mkdir(mode=0o700)
    return directory, target


def read_log(filename: Path) -> str:
    require(filename.stat().st_size <= 4 * 1024 ** 2, 'LOG_TOO_LARGE')
    return filename.read_text(encoding='utf-8', errors='replace')


def stop_process(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    # 每个子进程创建自己的 session；只终止本次持有的进程组，不按名字 pkill。
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait(timeout=2)


@contextlib.contextmanager
def child(argv: list[str], output: Path, cwd: Path):
    with output.open('xb') as log:
        output.chmod(0o600)
        process = subprocess.Popen(argv, cwd=cwd, env=CLEAN_ENV, stdin=subprocess.DEVNULL,
                                   stdout=log, stderr=subprocess.STDOUT, shell=False, start_new_session=True, close_fds=True)
        try:
            yield process
        finally:
            stop_process(process)


def run_tool(argv: list[str], output: Path, cwd: Path, timeout: float) -> tuple[int, str]:
    with child(argv, output, cwd) as process:
        try:
            code = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            raise SmokeError('TOOL_TIMEOUT') from None
    return code, read_log(output)


@contextlib.contextmanager
def reserved_ports():
    # 避开生产 3478/5349 与 49160–49259：保留一段 20000–40037 的回环端口。
    for _ in range(50):
        sockets = []
        base = 20000 + secrets.randbelow(10000) * 2
        try:
            for port in range(base, base + 40):
                for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
                    descriptor = socket.socket(socket.AF_INET, kind)
                    sockets.append(descriptor)
                    descriptor.bind(('127.0.0.1', port))
        except OSError:
            for descriptor in sockets:
                descriptor.close()
            continue
        try:
            yield base, base + 8, base + 39, sockets
            return
        finally:
            for descriptor in sockets:
                descriptor.close()
    raise SmokeError('NO_ISOLATED_PORT_RANGE')


def server_command(tool: Path, port: int, minimum: int, maximum: int, secret: str) -> list[str]:
    return [str(tool), '-n', '--log-file=stdout', '--pidfile=', '--listening-ip=127.0.0.1',
            '--relay-ip=127.0.0.1', '--listening-port=' + str(port), '--min-port=' + str(minimum), '--max-port=' + str(maximum),
            '--realm=synthetic-loopback.invalid', '--use-auth-secret', '--static-auth-secret=' + secret,
            '--no-tls', '--dtls=0', '--cli=0', '--web-admin=0', '--no-tcp-relay', '--no-stun',
            '--allow-loopback-peers', '--allowed-peer-ip=127.0.0.1', '--denied-peer-ip=0.0.0.0-255.255.255.255',
            '--denied-peer-ip=::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '--no-multicast-peers',
            '--relay-threads=1', '--user-quota=8', '--total-quota=16', '--max-allocate-lifetime=60']


def client_command(tool: Path, port: int, secret: str, transport: str, *, negative: bool = False) -> list[str]:
    return [str(tool), '-y', '-c', '--no-even-port', '-m', str(CLIENTS), '-n', str(MESSAGES), '-l', '64', '-z', '20',
            '-L', '127.0.0.1', '-p', str(port), '-u', 'synthetic-negative' if negative else 'synthetic-positive',
            '-W', secret, *(['-t'] if transport == 'tcp' else []), '127.0.0.1']


def wait_ready(process: subprocess.Popen, port: int) -> None:
    deadline = time.monotonic() + START_TIMEOUT
    while time.monotonic() < deadline:
        require(process.poll() is None, 'SERVER_EXITED')
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.05)
    raise SmokeError('SERVER_NOT_READY')


def transfer_result(code: int, text: str) -> dict[str, int]:
    require(code == 0, 'CLIENT_FAILED')
    counts = re.findall(r'tot_send_msgs=(\d+), tot_recv_msgs=(\d+)', text)
    losses = re.findall(r'Total lost packets (\d+) .*?total send dropped (\d+)', text)
    require(counts and losses, 'MISSING_TRANSFER_SUMMARY')
    sent, received = map(int, counts[-1])
    lost, dropped = map(int, losses[-1])
    require(sent >= MESSAGES * CLIENTS and received == sent and lost == dropped == 0, 'INCOMPLETE_TRANSFER')
    return {'sent': sent, 'received': received, 'lost': lost, 'dropped': dropped}


def execute_cases(tools: Path, directory: Path) -> dict[str, object]:
    server = tools / 'turnserver'
    client = tools / 'turnutils_uclient'
    # --version 在 v4.18.0 源码中先退出，不读取默认配置；实际运行使用 -n。
    code, version = run_tool([str(server), '--version'], directory / 'version.log', directory, 5)
    require(code == 0 and version.strip() == VERSION, 'COTURN_VERSION_MISMATCH')
    secret = 'SYNTHETIC_LOOPBACK_' + secrets.token_hex(32)
    wrong_secret = 'SYNTHETIC_WRONG_' + secrets.token_hex(32)
    results = {}
    with reserved_ports() as (port, minimum, maximum, sockets):
        argv = server_command(server, port, minimum, maximum, secret)
        # 先证明端口空闲，再交给官方 server；若被竞争抢占，独立随机密钥使验收不能误认其他实例。
        for descriptor in sockets:
            descriptor.close()
        with child(argv, directory / 'server.log', directory) as process:
            wait_ready(process, port)
            for transport in ('udp', 'tcp'):
                code, log = run_tool(client_command(client, port, secret, transport), directory / (transport + '.log'), directory, CLIENT_TIMEOUT)
                results[transport] = transfer_result(code, log)
                require(process.poll() is None, 'SERVER_EXITED')
            code, negative_log = run_tool(client_command(client, port, wrong_secret, 'tcp', negative=True),
                                          directory / 'wrong-secret.log', directory, CLIENT_TIMEOUT)
            # 上游在重复鉴权挑战后明确输出此失败；超时、连接失败或单纯非零退出不算鉴权拒绝。
            require(code != 0 and 'Cannot complete Allocation' in negative_log
                    and not re.search(r'tot_recv_msgs=[1-9]', negative_log), 'AUTH_REJECTION_NOT_PROVEN')
            require(process.poll() is None, 'SERVER_EXITED')
            code, log = run_tool(client_command(client, port, secret, 'tcp'), directory / 'after-negative.log', directory, CLIENT_TIMEOUT)
            results['afterNegative'] = transfer_result(code, log)
            results['wrongSecretRejected'] = True
    # 不接受 coturn 在临时目录默默创建 DB/PID 的退化路径。
    require(not any(path.suffix in ('.db', '.sqlite', '.sqlite3') or path.name in ('turndb', 'turnserver.pid')
                    for path in directory.iterdir()), 'UNEXPECTED_PERSISTENCE')
    return {'status': 'ok', 'scope': 'isolated-loopback-only', 'coturnVersion': VERSION,
            'expectedSourceCommit': SOURCE_COMMIT, 'ports': {'listener': port, 'relayMin': minimum, 'relayMax': maximum},
            'toolSha256': {tool.name: hashlib.sha256(tool.read_bytes()).hexdigest() for tool in (server, client)}, 'checks': results}


def write_result(target: Path, result: dict[str, object]) -> None:
    descriptor = os.open(target / 'result.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'w', encoding='utf-8') as report:
        json.dump(result, report, indent=2)


def run_smoke(tools: str, temporary: str) -> dict[str, object]:
    directory, target = prepare_paths(tools, temporary)
    try:
        result = execute_cases(directory, target)
    except Exception as error:
        write_result(target, {'status': 'error', 'code': str(error) if isinstance(error, SmokeError) else 'SMOKE_FAILED'})
        raise
    write_result(target, result)
    return result


def main(args: list[str]) -> int:
    parser = argparse.ArgumentParser(description='隔离 coturn v4.18.0 loopback 演练；仅官方工具与自动生成的合成密钥。', allow_abbrev=False)
    parser.add_argument('--tools-dir', required=True)
    parser.add_argument('--temp-dir', required=True)
    options = parser.parse_args(args)
    def interrupted(_number, _frame):
        raise SmokeError('INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    os.umask(0o077)
    try:
        print(json.dumps(run_smoke(options.tools_dir, options.temp_dir)))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, SmokeError) else 'SMOKE_FAILED'
        print(json.dumps({'status': 'error', 'code': code}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
