#!/usr/bin/python3 -I
"""保留进程级排它锁，清理已退出 BOT 进程的固定写锁并启动 Node。"""
import fcntl
import os
from pathlib import Path
import pwd
import re
import stat
import sys

DATA = Path('/var/lib/olume-bot/companions')
RUNTIME = Path('/run/olume-bot')
NODE = '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node'
ENTRY = '/opt/olume-bot/current/bot-worker.mjs'
WRITER_LOCKS = ('.writer.lock', 'objects/.writer.lock')


def require(test, code):
    if not test:
        raise RuntimeError(code)


def private_directory(path, uid):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid
            and not info.st_mode & 0o077 and path.resolve(strict=True) == path, 'BOT_DATA_UNTRUSTED')


def same_file(first, second):
    return (first.st_dev, first.st_ino, first.st_ctime_ns) == (second.st_dev, second.st_ino, second.st_ctime_ns)


def private_file(info, uid):
    return stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_nlink == 1 and not info.st_mode & 0o077


def live(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def clear_dead_locks(data, uid):
    private_directory(data, uid)
    stale = []
    for name in WRITER_LOCKS:
        path = data / name
        try:
            private_directory(path.parent, uid)
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        except FileNotFoundError:
            continue
        with os.fdopen(descriptor, 'rb') as lock:
            info = os.fstat(lock.fileno())
            require(private_file(info, uid) and 1 <= info.st_size < 16, 'BOT_WRITER_LOCK_UNTRUSTED')
            value = lock.read(16).strip()
            require(re.fullmatch(rb'[1-9][0-9]{0,9}', value), 'BOT_WRITER_LOCK_UNTRUSTED')
            pid = int(value)
            require(1 < pid <= 2147483647 and not live(pid), 'BOT_WRITER_ACTIVE')
            stale.append((path, info, pid))
    for path, info, pid in stale:
        require(same_file(info, path.lstat()) and not live(pid), 'BOT_WRITER_CHANGED')
    for path, _, _ in stale:
        path.unlink()
    return len(stale)


def process_lock(runtime, uid):
    private_directory(runtime, uid)
    fd = os.open(runtime / 'process.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        require(private_file(os.fstat(fd), uid), 'BOT_PROCESS_LOCK_UNTRUSTED')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except BaseException:
        os.close(fd)
        raise


def main():
    uid = pwd.getpwnam('olume-bot').pw_uid
    require(sys.platform == 'linux' and sys.flags.isolated and not sys.argv[1:]
            and uid > 0 and os.getuid() == os.geteuid() == uid, 'BOT_WORKER_IDENTITY_REQUIRED')
    fd = process_lock(RUNTIME, uid)
    try:
        healed = clear_dead_locks(DATA, uid)
        if healed:
            print(f'BOT_WRITER_LOCKS_RECOVERED={healed}', flush=True)
        # Node 继承同一 FD，退出时由内核释放排它锁。
        os.set_inheritable(fd, True)
        os.execv(NODE, [NODE, ENTRY])
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, KeyError):
        print('BOT_STARTUP_GUARD_FAILED', file=sys.stderr)
        sys.exit(1)
