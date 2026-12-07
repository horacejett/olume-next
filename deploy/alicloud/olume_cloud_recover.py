#!/usr/bin/python3 -I
"""仅供定时恢复策略导入。固定账户单元、发布物和临时文件白名单。"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import stat
import subprocess
import sys
import tempfile
import time

UNIT = 'olume-cloud.service'
UNIT_FILE = Path('/etc/systemd/system') / UNIT
UNIT_SHA = 'af2ad36629d77ecbf1b9d4187e6e0ada885f244cb1b5bd0126b8ae92839f79ef'
EXPECTED_RELEASE = '0.1.46-c15965f7'
EXPECTED_SOURCE = 'c15965f7779850361578b75bda9d4f40fca56092'
EXPECTED_VERSION = '0.1.46'
MANIFEST_SHA = '6ca48037cdc3f74e68c8d6d8815c8807d096854e1292db4b9e6021f42bdc6c66'
ROOT = Path('/opt/olume-cloud')
DATA = Path('/var/lib/olume-cloud/data')
ARCHIVE_ROOT = Path('/var/lib/olume-cloud-recovery')
LOCK = Path('/run/olume-admin.lock')
ARMED = Path('/etc/olume-cloud-recovery/armed')
MAINTENANCE = Path('/run/olume-cloud-recovery/maintenance')
INTERRUPTED = MAINTENANCE.with_name('interrupted.json')
PROC = Path('/proc')
SYSTEMCTL = '/usr/bin/systemctl'
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'LC_ALL': 'C',
       'SYSTEMD_PAGER': '', 'SYSTEMD_COLORS': '0', 'SYSTEMD_ASK_PASSWORD': '0'}
UNIT_FIELDS = ('LoadState,ActiveState,SubState,Result,MainPID,ExecMainPID,ControlPID,Job,InvocationID,'
               'User,Group,FragmentPath,DropInPaths,NeedDaemonReload,UnitFileState,Restart,'
               'ActiveEnterTimestampMonotonic,InactiveEnterTimestampMonotonic,ControlGroup')
PID_LOCKS = ('service.lock', 'companions/.writer.lock', 'companions/objects/.writer.lock',
             'plugin-market/.writer.lock', 'skillhub/.writer.lock')
REVIEW_SOCKETS = ('plugin-market/review.sock', 'skillhub/review.sock')
FAILED_RESULTS = ('core-dump', 'exit-code', 'oom-kill', 'signal', 'timeout', 'watchdog')
MIN_HANG_NS = 120 * 10**9
RESUME_WINDOW_US = 600 * 10**6
INVOCATION_PATTERN = r'(?!0{32}$)[a-f0-9]{32}'
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC


class RecoveryError(Exception):
    def __init__(self, code, *, skipped=False):
        super().__init__(code)
        self.code = code
        self.skipped = skipped


def require(condition, code, *, skipped=False):
    if not condition:
        raise RecoveryError(code, skipped=skipped)


def trusted_directory(path, owners=(0,)):
    for current in (*reversed(path.parents), path):
        info = current.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid in owners and not info.st_mode & 0o7022,
                'UNTRUSTED_DIRECTORY')


def read_regular(path, owners, maximum, *, private=False):
    flags = 0o7077 if private else 0o7022
    fd = os.open(path, FILE_FLAGS)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(stream.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_uid in owners and before.st_nlink == 1 and
                not before.st_mode & flags and 0 < before.st_size <= maximum, 'UNTRUSTED_FILE')
        data = stream.read(maximum + 1)
        require(len(data) == before.st_size and stamp(before) == stamp(os.fstat(stream.fileno())), 'FILE_CHANGED')
        return data


def stamp(info):
    return info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mode, info.st_uid, info.st_gid, info.st_nlink


def run(args, *, timeout=5, code='SYSTEM_COMMAND_FAILED'):
    result = subprocess.run(args, cwd='/', env=ENV, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=timeout, close_fds=True)
    require(result.returncode == 0 and len(result.stdout) <= 8192, code)
    return result.stdout


def inspect_unit():
    """供策略读取固定 systemd 属性。执行恢复时会在锁内复查。"""
    raw = run([SYSTEMCTL, '--no-pager', 'show', '--all', '--property=' + UNIT_FIELDS, UNIT],
              code='UNIT_STATE_UNAVAILABLE')
    state = {}
    allowed = set(UNIT_FIELDS.split(','))
    for line in raw.decode('ascii').splitlines():
        field, found, value = line.partition('=')
        require(found and field in allowed and field not in state, 'UNIT_STATE_UNAVAILABLE')
        state[field] = value
    require(set(state) == allowed, 'UNIT_STATE_UNAVAILABLE')
    return state


def approved_unit(state):
    require(state['LoadState'] == 'loaded' and state['FragmentPath'] == str(UNIT_FILE) and
            state['UnitFileState'] == 'enabled' and state['User'] == 'olume' and state['Group'] == 'olume' and
            state['DropInPaths'] == '' and state['NeedDaemonReload'] == 'no' and state['Restart'] == 'no',
            'UNIT_NOT_APPROVED')
    trusted_directory(UNIT_FILE.parent)
    require(sha256(read_regular(UNIT_FILE, (0,), 65536)).hexdigest() == UNIT_SHA, 'UNIT_NOT_APPROVED')


def verify_release():
    trusted_directory(ROOT)
    pointer = ROOT / 'current'
    link = pointer.lstat()
    expected = ROOT / 'releases' / EXPECTED_RELEASE
    require(stat.S_ISLNK(link.st_mode) and link.st_uid == 0 and pointer.resolve(strict=True) == expected and
            stamp(pointer.lstat()) == stamp(link), 'RELEASE_NOT_APPROVED')
    owners = (0, pwd.getpwnam('olume-admin').pw_uid)
    trusted_directory(expected, owners)
    raw = read_regular(expected / 'release.json', owners, 1024 * 1024)
    require(sha256(raw).hexdigest() == MANIFEST_SHA, 'RELEASE_NOT_APPROVED')
    manifest = json.loads(raw)
    require(manifest.get('name') == 'olume-cloud' and manifest.get('version') == EXPECTED_VERSION and
            manifest.get('sourceCommit') == EXPECTED_SOURCE and manifest.get('sourceDirty') is False and
            manifest.get('nodeMajor') == 22 and isinstance(manifest.get('files'), dict) and
            0 < len(manifest['files']) <= 1024, 'RELEASE_NOT_APPROVED')
    require({'start.mjs', 'apps/account-service/src/cloud-server.mjs'} <= manifest['files'].keys(),
            'RELEASE_NOT_APPROVED')
    for name, digest in manifest['files'].items():
        relative = PurePosixPath(name)
        require(relative.parts and not relative.is_absolute() and '..' not in relative.parts and
                relative.as_posix() == name and re.fullmatch(r'[a-f0-9]{64}', digest), 'RELEASE_NOT_APPROVED')
        file = expected / relative
        trusted_directory(file.parent, owners)
        # 每个发布物有独立大小上限。账户数据和配置不在发布树中。
        require(sha256(read_regular(file, owners, 64 * 1024 * 1024)).hexdigest() == digest,
                'RELEASE_FILE_CHANGED')
    require(stamp(pointer.lstat()) == stamp(link) and pointer.resolve(strict=True) == expected,
            'RELEASE_NOT_APPROVED')


@contextmanager
def lifecycle_lock():
    trusted_directory(LOCK.parent)
    fd = os.open(LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and
                not info.st_mode & 0o7077 and stamp(LOCK.lstat()) == stamp(info), 'LIFECYCLE_LOCK_UNTRUSTED')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RecoveryError('OPERATION_BUSY', skipped=True) from None
        yield
    finally:
        os.close(fd)


def permit_maintenance():
    try:
        directory = MAINTENANCE.parent.lstat()
    except FileNotFoundError:
        return
    trusted_directory(MAINTENANCE.parent)
    require(not directory.st_mode & 0o7077, 'MAINTENANCE_PATH_UNTRUSTED')
    try:
        marker = MAINTENANCE.lstat()
    except FileNotFoundError:
        return
    require(stat.S_ISREG(marker.st_mode) and marker.st_uid == 0 and marker.st_nlink == 1 and
            not marker.st_mode & 0o7077, 'MAINTENANCE_PATH_UNTRUSTED')
    raise RecoveryError('MAINTENANCE', skipped=True)


def require_authorized():
    try:
        trusted_directory(ARMED.parent)
        marker = read_regular(ARMED, (0,), 64, private=True)
    except (OSError, RecoveryError):
        raise RecoveryError('RECOVERY_NOT_ARMED', skipped=True) from None
    require(marker == b'armed-v1\n', 'RECOVERY_NOT_ARMED', skipped=True)
    permit_maintenance()


def no_job(state):
    return state['ControlPID'] == '0' and state['Job'] in ('', '0')


def stopped_identity(state):
    ident = state.get('InvocationID', '')
    pid = state.get('ExecMainPID', '')
    stopped_at = state.get('InactiveEnterTimestampMonotonic', '')
    if (no_job(state) and state['ActiveState'] == 'inactive' and state['SubState'] == 'dead' and
            state['MainPID'] == '0' and state['Result'] == 'success' and
            re.fullmatch(INVOCATION_PATTERN, ident) and re.fullmatch(r'[0-9]{1,10}', pid) and
            1 < int(pid) < 2**31 and re.fullmatch(r'[0-9]{1,18}', stopped_at) and int(stopped_at) > 0):
        return {'mode': 'resume', 'invocation_id': ident, 'pid': int(pid), 'stopped_at': int(stopped_at)}
    return None


def interrupted_recovery(state, now):
    identity = stopped_identity(state)
    if identity is None or not 0 <= now // 1000 - identity['stopped_at'] < RESUME_WINDOW_US:
        return None
    try:
        trusted_directory(INTERRUPTED.parent)
        saved = json.loads(read_regular(INTERRUPTED, (0,), 512, private=True))
    except FileNotFoundError:
        return None
    return identity if saved == identity else None


def record_interruption(state, request):
    identity = stopped_identity(state)
    require(identity is not None and identity['invocation_id'] == request['invocation_id'] and
            identity['pid'] == request['pid'] and identity['stopped_at'] * 1000 >= request['unhealthy_since_ns'],
            'STATE_CHANGED', skipped=True)
    trusted_directory(INTERRUPTED.parent)
    with tempfile.NamedTemporaryFile(dir=INTERRUPTED.parent, prefix='.interrupted-', delete=False) as stream:
        pending = Path(stream.name)
        try:
            stream.write(json.dumps(identity, separators=(',', ':')).encode('ascii'))
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(pending, INTERRUPTED)
            fd = os.open(INTERRUPTED.parent, DIRECTORY_FLAGS)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            pending.unlink(missing_ok=True)


def pid_exists(pid):
    try:
        (PROC / str(pid)).lstat()
    except FileNotFoundError:
        return False
    return True


def no_account_processes():
    result = subprocess.run(['/usr/bin/pgrep', '-u', 'olume'], cwd='/', env=ENV,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=3)
    require(result.returncode == 1, 'WRITER_PROCESS_PRESENT')


def local_health():
    """只接受回环 HTTP，响应即表示有服务可应答，与纯超时区分开。"""
    connection = http.client.HTTPConnection('127.0.0.1', 8787, timeout=1)
    try:
        connection.request('GET', '/healthz')
        with connection.getresponse() as response:
            return 'healthy' if response.status == 200 else 'responded'
    except TimeoutError:
        return 'timeout'
    except (OSError, http.client.HTTPException):
        return 'unreachable'
    finally:
        connection.close()


def match_observation(state, observation):
    require(no_job(state) and state['InvocationID'] == observation['invocation_id'], 'STATE_CHANGED', skipped=True)
    if observation['mode'] == 'resume':
        require(interrupted_recovery(state, time.monotonic_ns()) == observation, 'STATE_CHANGED', skipped=True)
        return
    if observation['mode'] == 'failed':
        require(state['ActiveState'] == 'failed' and state['SubState'] == 'failed' and
                state['Result'] in FAILED_RESULTS and state['MainPID'] == '0' and
                state['ExecMainPID'] == str(observation['pid']), 'STATE_CHANGED', skipped=True)
        return
    first = observation['unhealthy_since_ns']
    now = time.monotonic_ns()
    activated = state['ActiveEnterTimestampMonotonic']
    require(activated.isdecimal() and 0 < int(activated) * 1000 <= first and
            MIN_HANG_NS <= now - first and state['ActiveState'] == 'active' and
            state['SubState'] == 'running' and state['MainPID'] == str(observation['pid']),
            'STATE_CHANGED', skipped=True)


def quiesced(pid):
    state = inspect_unit()
    require(no_job(state) and state['MainPID'] == '0' and state['ActiveState'] in ('inactive', 'failed'),
            'SERVICE_NOT_STOPPED')
    require(not pid_exists(pid), 'OLD_PID_PRESENT')
    no_account_processes()
    return state


def same_stopped_invocation(state, stopped):
    require(all(state.get(key) == stopped.get(key) for key in
                ('ActiveState', 'InvocationID', 'ExecMainPID', 'InactiveEnterTimestampMonotonic')),
            'STATE_CHANGED', skipped=True)


def verify_hung_process(pid, user, state):
    group = '/system.slice/' + UNIT
    path = PROC / str(pid)
    require(state['ControlGroup'] == group and path.stat().st_uid == user.pw_uid,
            'HANG_IDENTITY_CHANGED', skipped=True)
    with (path / 'cgroup').open(encoding='ascii') as stream:
        require(stream.read(4096).splitlines() == ['0::' + group], 'HANG_IDENTITY_CHANGED', skipped=True)


@dataclass
class Artifact:
    relative: str
    info: os.stat_result
    directory: os.stat_result


def data_container(user):
    container = DATA.parent
    trusted_directory(container.parent)
    info = container.lstat()
    identity = (info.st_uid, info.st_gid)
    mode = stat.S_IMODE(info.st_mode)
    require(stat.S_ISDIR(info.st_mode) and
            ((identity == (0, 0) and mode in (0o700, 0o755)) or
             (identity == (user.pw_uid, user.pw_gid) and mode == 0o700)), 'DATA_DIRECTORY_UNTRUSTED')
    return info


def account_directory(path, user, device):
    base = DATA.parent
    info = data_container(user)
    require(info.st_dev == device, 'DATA_DIRECTORY_UNTRUSTED')
    current = base
    for name in path.relative_to(base).parts:
        current /= name
        info = current.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_dev == device and
                (info.st_uid, info.st_gid) == (user.pw_uid, user.pw_gid) and
                stat.S_IMODE(info.st_mode) == 0o700, 'DATA_DIRECTORY_UNTRUSTED')
    return info


def directory_identity(info):
    return info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid


def archive_parent(device):
    trusted_directory(ARCHIVE_ROOT.parent)
    require(ARCHIVE_ROOT.parent.stat().st_dev == device, 'ARCHIVE_VOLUME_MISMATCH')
    try:
        ARCHIVE_ROOT.mkdir(mode=0o700)
    except FileExistsError:
        pass
    info = ARCHIVE_ROOT.lstat()
    require(stat.S_ISDIR(info.st_mode) and (info.st_uid, info.st_gid) == (0, 0) and
            stat.S_IMODE(info.st_mode) == 0o700, 'ARCHIVE_UNTRUSTED')
    require(info.st_dev == device, 'ARCHIVE_VOLUME_MISMATCH')
    return ARCHIVE_ROOT


def unix_socket_paths():
    # 固定服务单元使用同一网络命名空间。保守地拒绝仍登记的任何同路径 socket。
    paths = set()
    with (PROC / 'net/unix').open(encoding='utf-8') as entries:
        for line in entries:
            fields = line.rstrip('\n').split(maxsplit=7)
            if len(fields) == 8:
                paths.add(fields[7])
    return paths


def inspect_artifacts(user, pid):
    output = []
    device = data_container(user).st_dev
    account_directory(DATA, user, device)
    sockets = unix_socket_paths()
    for relative in (*PID_LOCKS, *REVIEW_SOCKETS):
        path = DATA / relative
        try:
            directory = account_directory(path.parent, user, device)
            info = path.lstat()
        except FileNotFoundError:
            continue
        require(info.st_dev == device and (info.st_uid, info.st_gid) == (user.pw_uid, user.pw_gid) and
                stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1, 'ARTIFACT_UNTRUSTED')
        if relative in PID_LOCKS:
            require(stat.S_ISREG(info.st_mode), 'ARTIFACT_UNTRUSTED')
            raw = read_regular(path, (user.pw_uid,), 16, private=True)
            require(re.fullmatch(rb'[1-9][0-9]{0,9}\n?', raw) and int(raw) == pid and
                    stamp(path.lstat()) == stamp(info), 'ARTIFACT_PID_MISMATCH')
        else:
            require(stat.S_ISSOCK(info.st_mode), 'ARTIFACT_UNTRUSTED')
            require(str(path) not in sockets, 'REVIEW_SOCKET_ACTIVE')
        output.append(Artifact(relative, info, directory))
    return output


def archive_artifacts(artifacts, user, pid, stopped, moved):
    if not artifacts:
        return
    parent = archive_parent(data_container(user).st_dev)
    archive = Path(tempfile.mkdtemp(prefix='recovery-', dir=parent))
    destination = os.open(archive, DIRECTORY_FLAGS)
    try:
        archive_info = os.fstat(destination)
        require((archive_info.st_uid, archive_info.st_gid) == (0, 0) and
                stat.S_IMODE(archive_info.st_mode) == 0o700, 'ARCHIVE_UNTRUSTED')
        for artifact in artifacts:
            require_authorized()
            same_stopped_invocation(quiesced(pid), stopped)
            original = DATA / artifact.relative
            current = account_directory(original.parent, user, archive_info.st_dev)
            require(directory_identity(current) == directory_identity(artifact.directory), 'ARTIFACT_DIRECTORY_CHANGED')
            source = os.open(original.parent, DIRECTORY_FLAGS)
            try:
                require(directory_identity(os.fstat(source)) == directory_identity(artifact.directory),
                        'ARTIFACT_DIRECTORY_CHANGED')
                member = os.stat(original.name, dir_fd=source, follow_symlinks=False)
                require(stamp(member) == stamp(artifact.info), 'ARTIFACT_CHANGED')
                if artifact.relative in REVIEW_SOCKETS:
                    require(str(original) not in unix_socket_paths(), 'REVIEW_SOCKET_ACTIVE')
                saved = artifact.relative.replace('/', '__')
                os.rename(original.name, saved, src_dir_fd=source, dst_dir_fd=destination)
                moved.append(artifact.relative)
                os.fsync(source)
                os.fsync(destination)
            finally:
                os.close(source)
        fd = os.open(parent, DIRECTORY_FLAGS)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        os.close(destination)


def require_runtime():
    require(sys.platform == 'linux' and sys.flags.isolated and os.getuid() == os.geteuid() == 0,
            'RECOVERY_IDENTITY_REQUIRED')


def validate_observation(state):
    require(isinstance(state, dict) and state.get('mode') in ('failed', 'hung', 'resume') and
            isinstance(state.get('invocation_id'), str) and
            re.fullmatch(INVOCATION_PATTERN, state['invocation_id']) and type(state.get('pid')) is int and
            1 < state['pid'] <= 2147483647 and (state['mode'] != 'hung' or
            type(state.get('unhealthy_since_ns')) is int), 'INVALID_OBSERVATION')


def wait_for_service(previous):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        current = inspect_unit()
        if (current['ActiveState'] == 'active' and current['SubState'] == 'running' and
                current['InvocationID'] != previous and int(current['MainPID']) > 1 and local_health() == 'healthy'):
            return
        if current['ActiveState'] == 'failed':
            break
        time.sleep(0.25)
    raise RecoveryError('START_UNHEALTHY')


def recover(state):
    """只返回固定代码及已归档项目数量。没有业务内容或持久配置输出。"""
    moved = []
    phase = 'PREFLIGHT_FAILED'
    try:
        require_runtime()
        validate_observation(state)
        with lifecycle_lock():
            require_authorized()
            current = inspect_unit()
            match_observation(current, state)
            approved_unit(current)
            verify_release()
            user = pwd.getpwnam('olume')
            require(user.pw_uid > 0 and user.pw_gid > 0, 'UNIT_NOT_APPROVED')
            pid = state['pid']
            require_authorized()
            current = inspect_unit()
            match_observation(current, state)
            initial_stop = None
            if state['mode'] == 'hung':
                verify_hung_process(pid, user, current)
                require(local_health() == 'timeout', 'HANG_NOT_CONFIRMED', skipped=True)
                require_authorized()
                current = inspect_unit()
                match_observation(current, state)
                verify_hung_process(pid, user, current)
                phase = 'STOP_FAILED'
                run([SYSTEMCTL, 'stop', '--job-mode=fail', UNIT], timeout=30, code='STOP_FAILED')
                phase = 'CHECKPOINT_FAILED'
                initial_stop = inspect_unit()
                if initial_stop['ActiveState'] != 'failed':
                    record_interruption(initial_stop, state)
                else:
                    match_observation(initial_stop, {**state, 'mode': 'failed'})
            phase = 'QUIESCENCE_FAILED'
            stopped = quiesced(pid)
            if initial_stop is not None:
                same_stopped_invocation(stopped, initial_stop)
            else:
                match_observation(stopped, state)
            phase = 'ARCHIVE_FAILED'
            files = inspect_artifacts(user, pid)
            archive_artifacts(files, user, pid, stopped, moved)
            phase = 'PRESTART_CHECK_FAILED'
            require_authorized()
            current = quiesced(pid)
            same_stopped_invocation(current, stopped)
            approved_unit(current)
            verify_release()
            require_authorized()
            same_stopped_invocation(quiesced(pid), stopped)
            phase = 'START_FAILED'
            run([SYSTEMCTL, 'start', '--job-mode=fail', UNIT], timeout=15, code='START_FAILED')
            phase = 'START_UNHEALTHY'
            wait_for_service(state['invocation_id'])
            INTERRUPTED.unlink(missing_ok=True)
        return {'status': 'recovered', 'code': 'RECOVERED', 'archived': len(moved)}
    except RecoveryError as error:
        if moved and phase == 'ARCHIVE_FAILED':
            return {'status': 'failed', 'code': 'ARCHIVE_INCOMPLETE', 'archived': len(moved)}
        return {'status': 'skipped' if error.skipped else 'failed', 'code': error.code, 'archived': len(moved)}
    except (OSError, subprocess.SubprocessError, UnicodeError, LookupError, ValueError, TypeError):
        if moved and phase == 'ARCHIVE_FAILED':
            phase = 'ARCHIVE_INCOMPLETE'
        return {'status': 'failed', 'code': phase, 'archived': len(moved)}
