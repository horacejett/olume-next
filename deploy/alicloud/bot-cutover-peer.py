#!/usr/bin/python3 -I
"""只将已确认由账户进程接收的 TCP 套接字交给临时转发器。"""
from array import array
from contextlib import suppress
import json
import os
from pathlib import Path
import pwd
import selectors
import signal
import socket
import stat
import struct
import subprocess
import sys
import time


RUNTIME = Path('/run/olume-bot-cutover')
BROKER = RUNTIME / 'peer.sock'
PIN = RUNTIME / 'account.json'
PAUSE = RUNTIME / 'pause'
PROC = Path('/proc')
TARGET = ('127.0.0.1', 8787)
ACCOUNT_CGROUP = '0::/system.slice/olume-cloud.service'
MAX_OPEN = 64


def endpoint_text(endpoint):
    address, port = endpoint
    number = int.from_bytes(socket.inet_aton(address), sys.byteorder)
    return f'{number:08X}:{port:04X}'


def socket_inode(lines, local, remote, uid):
    local = endpoint_text(local)
    remote = endpoint_text(remote)
    for index, line in enumerate(lines):
        if index >= 65536:
            break
        fields = line.split()
        if (len(fields) > 9 and fields[1:4] == [local, remote, '01'] and
                fields[7] == str(uid) and fields[9].isdigit() and fields[9] != '0'):
            return f'socket:[{fields[9]}]'
    return None


def start_ticks(process):
    value = (process / 'stat').read_text('ascii').rsplit(')', 1)[1].split()[19]
    return int(value)


def process_matches(process, ticks, uid):
    try:
        return (process.stat().st_uid == uid and start_ticks(process) == ticks and
                (process / 'cgroup').read_text('ascii').strip() == ACCOUNT_CGROUP)
    except (OSError, ValueError, IndexError):
        return False


def was_accepted(connected, process, uid):
    with (PROC / 'net/tcp').open(encoding='ascii') as table:
        inode = socket_inode(table, connected.getpeername(), connected.getsockname(), uid)
    if not inode:
        return False
    for descriptor in (process / 'fd').iterdir():
        with suppress(FileNotFoundError):
            if os.readlink(descriptor) == inode:
                return True
    return False


def check_runtime():
    info = RUNTIME.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise PermissionError('CUTOVER_RUNTIME_UNTRUSTED')


def pin():
    fd = os.open(PIN, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or info.st_mode & 0o077 or info.st_size > 256:
            raise PermissionError('CUTOVER_ACCOUNT_PIN_UNTRUSTED')
        value = json.loads(source.read(257))
    if (set(value) != {'pid', 'start_ticks'} or not all(type(value[key]) is int for key in value) or
            not 1 < value['pid'] < 2**31 or value['start_ticks'] < 1):
        raise ValueError('CUTOVER_ACCOUNT_PIN_INVALID')
    return value['pid'], value['start_ticks']


def paused():
    # 任何疑似标记均暂停。移除标记只能由状态目录的 root 所有者执行。
    return os.path.lexists(PAUSE)


def open_account(uid):
    if paused():
        return None
    pid, ticks = pin()
    process = PROC / str(pid)
    if not process_matches(process, ticks, uid):
        return None
    connected = socket.create_connection(TARGET, timeout=0.25)
    deadline = time.monotonic() + 0.35
    try:
        while not paused() and time.monotonic() < deadline:
            if was_accepted(connected, process, uid) and process_matches(process, ticks, uid) and pin() == (pid, ticks):
                connected.setblocking(False)
                result, connected = connected, None
                return result
            time.sleep(0.01)
    finally:
        if connected is not None:
            connected.close()
    return None


def serve(listener, gateway_uid, account_uid):
    with selectors.DefaultSelector() as selector:
        selector.register(listener, selectors.EVENT_READ)
        open_handles = set()
        while True:
            for event, _ in selector.select():
                if event.fileobj is not listener:
                    peer = event.fileobj
                    selector.unregister(peer)
                    open_handles.discard(peer)
                    peer.close()
                    continue
                peer, _ = listener.accept()
                keep = False
                try:
                    peer.settimeout(0.15)
                    _, uid, _ = struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                    if uid == 0 and peer.recv(1) == b'S':
                        peer.sendall(f'{int(paused())} {len(open_handles)}\n'.encode('ascii'))
                    elif uid == gateway_uid and len(open_handles) < MAX_OPEN and peer.recv(1) == b'C':
                        connected = open_account(account_uid)
                        if connected is not None:
                            with connected:
                                if not paused():
                                    fds = array('i', [connected.fileno()])
                                    peer.sendmsg([b'O'], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, fds.tobytes())])
                                    selector.register(peer, selectors.EVENT_READ)
                                    open_handles.add(peer)
                                    keep = True
                except (OSError, ValueError, TypeError, IndexError):
                    pass
                finally:
                    if not keep:
                        peer.close()


def drain_status():
    unit = 'olume-bot-cutover-peer.service'
    main_pid = int(subprocess.check_output(['/usr/bin/systemctl', 'show', unit, '-p', 'MainPID', '--value'],
                                          timeout=3, text=True).strip())
    if main_pid < 2:
        raise RuntimeError('CUTOVER_PEER_NOT_RUNNING')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        channel.settimeout(2)
        channel.connect(os.fspath(BROKER))
        pid, uid, _ = struct.unpack('3i', channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if pid != main_pid or uid != 0:
            raise PermissionError('CUTOVER_PEER_UNAPPROVED')
        channel.sendall(b'S')
        with channel.makefile('rb') as reply:
            response = reply.readline(32).strip().split()
    if len(response) != 2 or response[0] not in (b'0', b'1') or not response[1].isdigit():
        raise RuntimeError('CUTOVER_DRAIN_STATUS_INVALID')
    return {'paused': response[0] == b'1', 'active': int(response[1])}


def main():
    if sys.platform != 'linux' or not sys.flags.isolated or os.getuid() != 0 or os.geteuid() != 0:
        raise SystemExit('CUTOVER_PEER_START_REFUSED')
    check_runtime()
    if sys.argv[1:] == ['assert-drained']:
        state = drain_status()
        if not state['paused'] or state['active']:
            raise SystemExit('CUTOVER_PEER_NOT_DRAINED')
        print(json.dumps(state))
        return
    if len(sys.argv) != 1:
        raise SystemExit('CUTOVER_PEER_START_REFUSED')
    gateway = pwd.getpwnam('olume-cutover')
    account = pwd.getpwnam('olume')
    if min(account.pw_uid, gateway.pw_uid) == 0 or account.pw_uid == gateway.pw_uid:
        raise SystemExit('CUTOVER_PEER_IDENTITY_REFUSED')
    os.umask(0o777)
    def terminate(_signum, _frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, terminate)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        listener.bind(os.fspath(BROKER))
        original = BROKER.lstat()
        try:
            os.chown(BROKER, 0, gateway.pw_gid)
            os.chmod(BROKER, 0o660)
            listener.listen(MAX_OPEN + 4)
            serve(listener, gateway.pw_uid, account.pw_uid)
        finally:
            with suppress(FileNotFoundError):
                current = BROKER.lstat()
                if (current.st_dev, current.st_ino) == (original.st_dev, original.st_ino):
                    BROKER.unlink()


if __name__ == '__main__':
    main()
