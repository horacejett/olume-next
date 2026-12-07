#!/usr/bin/python3 -I
"""安装、启用或移除固定的云恢复计时器，保留正在运行的账户服务。"""

import argparse
import contextlib
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import sys
import tempfile
import time


SYSTEMD = Path('/etc/systemd/system')
LIBEXEC = Path('/usr/local/libexec/olume-cloud-recovery')
CONFIG = Path('/etc/olume-cloud-recovery')
ARMED = CONFIG / 'armed'
INTERRUPTED = Path('/run/olume-cloud-recovery/interrupted.json')
ARMED_BYTES = b'armed-v1\n'
LOCK = Path('/run/olume-admin.lock')
CLOUD = 'olume-cloud.service'
SERVICE = 'olume-cloud-recovery.service'
TIMER = 'olume-cloud-recovery.timer'
RELEASE = '0.1.46-c15965f7'
MANIFEST_SHA = '6ca48037cdc3f74e68c8d6d8815c8807d096854e1292db4b9e6021f42bdc6c66'
UNIT_SHA = 'af2ad36629d77ecbf1b9d4187e6e0ada885f244cb1b5bd0126b8ae92839f79ef'
CURRENT = Path('/opt/olume-cloud/current')
RELEASES = Path('/opt/olume-cloud/releases')
FILES = {
    'olume_cloud_recover.py': LIBEXEC / 'olume_cloud_recover.py',
    'olume_cloud_recovery_policy.py': LIBEXEC / 'olume_cloud_recovery_policy.py',
    SERVICE: SYSTEMD / SERVICE,
    TIMER: SYSTEMD / TIMER,
}
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}


def require(condition, code):
    if not condition:
        raise ValueError(code)


def sha(value):
    return hashlib.sha256(value).hexdigest()


def trusted(name, release_parent_owner=None):
    for path in (*reversed(name.parents), name):
        info = path.lstat()
        valid_owner = info.st_uid == 0 or (path == RELEASES and info.st_uid == release_parent_owner)
        require(valid_owner and not info.st_mode & 0o022 and not stat.S_ISLNK(info.st_mode),
                'RECOVERY_PATH_UNTRUSTED')


def read(name, limit=1024 * 1024, release_parent_owner=None):
    trusted(name, release_parent_owner)
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and
                not info.st_mode & 0o022 and info.st_size <= limit,
                'RECOVERY_FILE_UNAPPROVED')
        value = stream.read(limit + 1)
        require(len(value) == info.st_size, 'RECOVERY_FILE_CHANGED')
        return value


def sync_parent(path):
    fd = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_new(path, value, mode):
    trusted(path.parent)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.cloud-recovery-', delete=False) as stream:
        tmp = Path(stream.name)
        linked = False
        try:
            os.fchmod(stream.fileno(), mode)
            stream.write(value)
            stream.flush()
            os.fsync(stream.fileno())
            os.link(tmp, path, follow_symlinks=False)
            linked = True
            tmp.unlink()
            sync_parent(path)
        except BaseException:
            if linked:
                path.unlink()
                sync_parent(path)
            raise
        finally:
            tmp.unlink(missing_ok=True)


@contextlib.contextmanager
def operation_lock():
    trusted(LOCK.parent)
    fd = os.open(LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        require(info.st_uid == 0 and stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
                stat.S_IMODE(info.st_mode) == 0o600, 'RECOVERY_LOCK_UNTRUSTED')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def command(args, timeout=30):
    outcome = subprocess.run(args, env=ENV, cwd='/', stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, timeout=timeout, check=False)
    require(outcome.returncode == 0 and len(outcome.stdout) < 32768, 'RECOVERY_SYSTEM_COMMAND_FAILED')
    return outcome.stdout


def ctl(*args, timeout=30):
    return command(['/usr/bin/systemctl', *args], timeout=timeout)


def unit(name):
    raw = ctl('show', '--all', '-p', 'ActiveState,MainPID,FragmentPath,DropInPaths', name, timeout=5)
    return dict(line.split('=', 1) for line in raw.decode().splitlines() if '=' in line)


def check_baseline():
    target = RELEASES / RELEASE
    trusted(CURRENT.parent)
    require(CURRENT.is_symlink() and CURRENT.lstat().st_uid == 0 and CURRENT.resolve(strict=True) == target,
            'RECOVERY_RELEASE_CHANGED')
    # 发布入口的父目录由受权上传用户管理。具体运行目录、清单和 unit 仍须 root 持有。
    release_parent_owner = pwd.getpwnam('olume-admin').pw_uid
    require(sha(read(target / 'release.json', release_parent_owner=release_parent_owner)) == MANIFEST_SHA and
            sha(read(SYSTEMD / CLOUD)) == UNIT_SHA,
            'RECOVERY_BASELINE_CHANGED')
    state = unit(CLOUD)
    require(state.get('FragmentPath') == str(SYSTEMD / CLOUD) and state.get('DropInPaths') == '',
            'RECOVERY_ACCOUNT_UNIT_CHANGED')
    return state


def healthy_account():
    state = check_baseline()
    pid = int(state.get('MainPID', '0'))
    require(state.get('ActiveState') == 'active' and pid > 1, 'RECOVERY_ACCOUNT_NOT_ACTIVE')
    for route in ('/healthz', '/api/auth/providers'):
        connection = http.client.HTTPConnection('127.0.0.1', 8787, timeout=3)
        try:
            connection.request('GET', route, headers={'Connection': 'close'})
            response = connection.getresponse()
            require(response.status == 200, 'RECOVERY_ACCOUNT_PROBE_FAILED')
        finally:
            connection.close()
    return pid


def load_artifact(manifest_sha):
    root = Path(__file__).absolute().parent
    require(root.parent == Path('/root') and root.name == 'olume-cloud-recovery-' + manifest_sha[:12],
            'RECOVERY_STAGE_UNAPPROVED')
    trusted(Path(__file__).absolute())
    raw = read(root / 'manifest.json')
    require(sha(raw) == manifest_sha, 'RECOVERY_MANIFEST_MISMATCH')
    manifest = json.loads(raw)
    require(manifest.get('schemaVersion') == 1 and set(manifest.get('files', {})) == set(FILES),
            'RECOVERY_MANIFEST_INVALID')
    payload = {name: read(root / name) for name in FILES}
    require(all(sha(value) == manifest['files'][name] for name, value in payload.items()),
            'RECOVERY_PAYLOAD_MISMATCH')
    return payload


def verify_installed(payload):
    for name, target in FILES.items():
        require(read(target) == payload[name], 'RECOVERY_INSTALLATION_CHANGED')
    for name in (SERVICE, TIMER):
        info = unit(name)
        require(info.get('FragmentPath') == str(SYSTEMD / name) and info.get('DropInPaths') == '',
                'RECOVERY_UNIT_CHANGED')


def wait_until_idle():
    deadline = time.monotonic() + 150
    while unit(SERVICE).get('ActiveState') in ('active', 'activating', 'deactivating', 'reloading'):
        require(time.monotonic() < deadline, 'RECOVERY_OPERATION_BUSY')
        time.sleep(0.5)


def observe(*codes):
    since = f'@{int(time.time())}'
    ctl('start', SERVICE, timeout=20)
    output = command(['/usr/bin/journalctl', '-u', SERVICE, '--since', since, '-n', '16',
                      '--output=cat', '--no-pager'], timeout=5)
    reports = []
    for line in output.splitlines():
        try:
            report = json.loads(line)
        except ValueError:
            continue
        if isinstance(report, dict) and report.get('status') == 'observed':
            reports.append(report)
    require(bool(reports) and reports[-1].get('mode') == 'observe' and reports[-1].get('code') in codes,
            'RECOVERY_OBSERVATION_FAILED')


def install(payload):
    written = []
    activated = False
    dirs = []
    with operation_lock():
        pid = healthy_account()
        require(not any(os.path.lexists(target) for target in (*FILES.values(), LIBEXEC, CONFIG)),
                'RECOVERY_TARGET_EXISTS')
        try:
            for path, mode in ((LIBEXEC, 0o755), (CONFIG, 0o700)):
                trusted(path.parent)
                path.mkdir(mode=mode)
                dirs.append(path)
            for name, target in FILES.items():
                write_new(target, payload[name], 0o644)
                written.append(target)
            command(['/usr/bin/systemd-analyze', 'verify', str(SYSTEMD / SERVICE), str(SYSTEMD / TIMER)])
            ctl('daemon-reload')
            verify_installed(payload)
            activated = True
            ctl('enable', '--now', TIMER)
            require(unit(TIMER).get('ActiveState') == 'active', 'RECOVERY_TIMER_NOT_ACTIVE')
            require(healthy_account() == pid, 'RECOVERY_ACCOUNT_PID_CHANGED')
        except BaseException:
            if activated:
                ctl('disable', '--now', TIMER)
                wait_until_idle()
            for target in reversed(written):
                target.unlink()
                sync_parent(target)
            for path in reversed(dirs):
                path.rmdir()
            ctl('daemon-reload')
            raise
    # 定时器也要取得管理锁采样。安装者先释放，才能验到实际账户健康。
    try:
        observe('POLICY_HEALTHY', 'POLICY_START_GRACE')
    except (OSError, ValueError, subprocess.SubprocessError):
        rollback(payload)
        raise
    return pid


def arm(payload):
    require(not os.path.lexists(ARMED), 'RECOVERY_ALREADY_ARMED')
    observe('POLICY_HEALTHY')
    with operation_lock():
        pid = healthy_account()
        verify_installed(payload)
        require(unit(TIMER).get('ActiveState') == 'active', 'RECOVERY_TIMER_NOT_ACTIVE')
        require(not os.path.lexists(ARMED), 'RECOVERY_ALREADY_ARMED')
        write_new(ARMED, ARMED_BYTES, 0o600)
    return pid


def disarm(payload):
    with operation_lock():
        verify_installed(payload)
        if os.path.lexists(ARMED):
            require(read(ARMED) == ARMED_BYTES, 'RECOVERY_ARM_STATE_CHANGED')
            ARMED.unlink()
            sync_parent(ARMED)
        if os.path.lexists(INTERRUPTED):
            read(INTERRUPTED, 512)
            INTERRUPTED.unlink()
            sync_parent(INTERRUPTED)
    return None


def rollback(payload):
    disarm(payload)
    ctl('disable', '--now', TIMER)
    wait_until_idle()
    with operation_lock():
        verify_installed(payload)
        require(not os.path.lexists(ARMED), 'RECOVERY_ALREADY_ARMED')
        for target in FILES.values():
            target.unlink()
            sync_parent(target)
        LIBEXEC.rmdir()
        CONFIG.rmdir()
        ctl('daemon-reload')
    return None


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    operations = {'install': install, 'arm': arm, 'disarm': disarm, 'rollback': rollback}
    parser.add_argument('operation', choices=operations)
    parser.add_argument('manifest_sha256')
    args = parser.parse_args()
    try:
        require(sys.platform == 'linux' and sys.flags.isolated and os.getuid() == os.geteuid() == 0,
                'RECOVERY_INSTALL_IDENTITY_REQUIRED')
        require(re.fullmatch('[0-9a-f]{64}', args.manifest_sha256), 'RECOVERY_MANIFEST_INVALID')
        payload = load_artifact(args.manifest_sha256)
        pid = operations[args.operation](payload)
        print(json.dumps({'status': 'ok', 'operation': args.operation, 'accountPid': pid}))
    except (OSError, LookupError, ValueError, subprocess.SubprocessError) as error:
        code = str(error) if isinstance(error, ValueError) and re.fullmatch(r'RECOVERY_[A-Z_]+', str(error)) else 'RECOVERY_INSTALL_FAILED'
        print(json.dumps({'status': 'error', 'code': code}), file=sys.stderr)
        sys.exit(1)
