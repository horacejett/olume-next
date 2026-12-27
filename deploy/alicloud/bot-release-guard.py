"""独立 BOT 交接的只读证明。无管理 CLI，调用者负责校验安装材料、持管理锁和停止接入。"""
from contextlib import contextmanager
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import time


def require(condition, code):
    if not condition:
        raise ValueError(code)


@contextmanager
def lifecycle_lock(path, owner):
    """与已有发布器、备份和恢复器使用同一种非阻塞文件锁。路径必须由受信任的宿主提供。"""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        info = os.fstat(fd)

        def check():
            current = path.lstat()
            require(stat.S_ISREG(current.st_mode) and current.st_nlink == 1 and current.st_uid == owner and
                    not current.st_mode & 0o7077 and os.path.samestat(current, info), 'LIFECYCLE_LOCK_CHANGED')

        check()
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield check


def live_pid(pid):
    fields = Path(f'/proc/{pid}/stat').read_text('ascii').rsplit(')', 1)[1].split()
    require(fields[0] in ('R', 'S', 'I') and int(fields[19]) > 0, 'PROCESS_NOT_RESPONSIVE')
    return pid, int(fields[19])


def running(state, user, fragment, uid):
    """PID 复用、单元重启、待执行作业及异常挂起都使原观察失效。"""
    require(state.get('User') == user and state.get('FragmentPath') == str(fragment) and
            state.get('DropInPaths') == '' and state.get('ActiveState') == 'active' and
            state.get('SubState') == 'running' and state.get('ControlPID') == '0' and
            state.get('Job') in ('', '0') and re.fullmatch('[a-f0-9]{32}', state.get('InvocationID', '')),
            'SYSTEMD_UNIT_UNAPPROVED')
    pid = int(state.get('MainPID', '0'))
    group = state.get('ControlGroup', '')
    require(pid > 1 and group.startswith('/') and group.endswith('/' + Path(fragment).name), 'SYSTEMD_PID_INVALID')
    require(Path(f'/proc/{pid}').stat().st_uid == uid and
            '0::' + group in Path(f'/proc/{pid}/cgroup').read_text().splitlines(), 'SYSTEMD_CGROUP_CHANGED')
    return state['InvocationID'], *live_pid(pid)


def ready_generation(snapshot, check, deadline=3):
    before = snapshot()
    started = time.monotonic()
    check()
    require(time.monotonic() - started < deadline, 'SERVICE_PROBE_LATE')
    require(before == snapshot(), 'SYSTEMD_GENERATION_CHANGED')
    return before


def workers(master, children, expected):
    """接管前后都要识别整代 worker，不能以任意一个新 PID 代替旧代全部退出。"""
    require(live_pid(master[0]) == master and expected > 0, 'NGINX_MASTER_CHANGED')
    rows = children(master)
    require(len(rows) == expected and all(ticks and live_pid(pid) == (pid, ticks) for pid, ticks in rows.items()),
            'NGINX_GENERATION_UNSTABLE')
    return tuple(sorted(rows.items()))


def archive_pin(archive):
    """保存文件身份，交接前再核对。可读性本身必须由 verify 和空目录 restore 建立。"""
    digest = sha256()
    for entry in [archive, *sorted(archive.rglob('*'))]:
        meta = entry.lstat()
        require((stat.S_ISDIR(meta.st_mode) or stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1) and
                not meta.st_mode & 0o077, 'BACKUP_PATH_INVALID')
        digest.update(json.dumps([str(entry.relative_to(archive)), meta.st_dev, meta.st_ino, meta.st_ctime_ns,
                                  meta.st_size, meta.st_uid, meta.st_mode]).encode())
    return digest.hexdigest()


def prove_readable(command, node, tool, release, archive, key, scratch, workers):
    """在备份读取者的普通身份下运行。恢复仅以同版发布物为目标，不会替换任何服务卷。"""
    require(len(workers) == 2 and workers[0] != workers[1], 'BOT_RELEASE_PAIR_INVALID')
    pin = archive_pin(archive)
    args = ['--backup', str(archive), '--key-file', str(key)]
    report = json.loads(command([node, str(tool), 'verify', *args], timeout=3600))
    require(report.get('status') == 'ok' and report.get('operation') == 'verify' and
            all(type(report.get(k)) is int and report[k] > 0 for k in ('bytes', 'files')), 'BACKUP_UNREADABLE')
    with tempfile.TemporaryDirectory(dir=scratch, prefix='verified-restore-') as directory:
        target = Path(directory) / 'empty'
        restored = json.loads(command([node, str(tool), 'restore', '--release', str(release),
                                       *args, '--target', str(target)], timeout=3600))
        require(restored.get('operation') == 'restore' and restored.get('status') == 'ok' and
                restored.get('sessionsRevoked') is True and
                all(restored.get(key) == report[key] for key in ('bytes', 'files')), 'RESTORE_INVALID')
        data = target / 'data' / 'companions'
        for root in (data, data / 'objects'):
            db = (root / 'state.sqlite').lstat()
            require(stat.S_ISREG(db.st_mode) and db.st_nlink == 1 and db.st_size > 0 and
                    not db.st_mode & 0o077, 'BOT_BACKUP_INCOMPLETE')
        for worker in workers:
            result = json.loads(command([node, str(worker / 'bot-storage.mjs'), 'check', str(data)], timeout=90))
            require(result == {'status': 'ok', 'operation': 'check'}, 'BOT_RESTORE_INVALID')
    require(archive_pin(archive) == pin, 'BACKUP_CHANGED')
    return pin


def frozen_check(check_lock, observed, snapshot, check_gate, active, idle, archive, verified, *, pin=archive_pin):
    """绑定到本次事务，写 pending 前和每次实际停机前都现场复核。"""
    def check():
        check_lock()
        check_gate()
        require(pin(archive) == verified, 'BACKUP_CHANGED')
        require(ready_generation(snapshot, active) == observed, 'SYSTEMD_GENERATION_CHANGED')
        idle()
        check_gate()
        require(snapshot() == observed, 'SYSTEMD_GENERATION_CHANGED')
        check_lock()
    return check
