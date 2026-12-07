#!/usr/bin/python3 -I
"""固定运维入口；安装到 root 拥有的 /usr/local/sbin/olume-admin。"""
from __future__ import annotations

import configparser
import contextlib
import fcntl
import grp
import hashlib
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import pwd
import re
import selectors
import shlex
import socket
import stat
import subprocess
import sys
import time
import uuid

ROOT = Path('/opt/olume-cloud')
RELEASES = ROOT / 'releases'
LOCK = Path('/run/olume-admin.lock')
RECOVERY_STOP = Path('/run/olume-cloud-recovery/interrupted.json')
UNIT_DIRECTORY = Path('/etc/systemd/system')
SYSTEMCTL = '/usr/bin/systemctl'
JOURNALCTL = '/usr/bin/journalctl'
NGINX = '/usr/sbin/nginx'
NGINX_CONFIG = Path('/etc/nginx')
TURN_CONFIG = Path('/etc/olume-cloud/turn-issuer.json')
NODE = '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node'
CLOUD = 'olume-cloud.service'
UNITS = {'olume-cloud': ('olume', 'olume'), 'olume-turnserver': ('olume-turn', 'olume-turn')}
STATUS_UNITS = (*UNITS, 'olume-turn-firewall')
RELEASE_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}', re.ASCII)
CLEAN_ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'LC_ALL': 'C',
             'SYSTEMD_PAGER': '', 'SYSTEMD_COLORS': '0', 'SYSTEMD_ASK_PASSWORD': '0'}


DIAGNOSTIC_FIELDS = ('LoadState,ActiveState,SubState,Result,MainPID,ExecMainCode,ExecMainStatus,'
                     'NRestarts,MemoryCurrent,MemoryPeak,MemoryMax,ControlGroup')
DIAGNOSTIC_SYSTEMD = (SYSTEMCTL, '--no-pager', 'show', '--property=' + DIAGNOSTIC_FIELDS, CLOUD)
DIAGNOSTIC_JOURNAL = (JOURNALCTL, '--no-pager', '--quiet', '--boot', '--unit=' + CLOUD,
                      '--since=-2h', '--lines=40', '--output=json', '--output-fields=MESSAGE')
DIAGNOSTIC_TIMEOUT_SECONDS = 3
DIAGNOSTIC_CGROUP = '/system.slice/' + CLOUD
DIAGNOSTIC_CGROUP_ROOT = Path('/sys/fs/cgroup') / DIAGNOSTIC_CGROUP.lstrip('/')
DIAGNOSTIC_ENUMS = {
    'loadState': ('LoadState', frozenset(('loaded', 'not-found', 'masked', 'error', 'bad-setting', 'stub', 'merged'))),
    'activeState': ('ActiveState', frozenset(('active', 'reloading', 'inactive', 'failed', 'activating', 'deactivating', 'maintenance', 'refreshing'))),
    'subState': ('SubState', frozenset(('running', 'dead', 'failed', 'exited', 'start', 'start-pre', 'start-post', 'stop', 'stop-sigterm', 'stop-sigkill', 'auto-restart'))),
    'result': ('Result', frozenset(('success', 'resources', 'timeout', 'exit-code', 'signal', 'core-dump', 'watchdog', 'start-limit-hit', 'oom-kill', 'protocol'))),
}


class AdminError(Exception):
    """只携带固定错误码与恢复状态，不回显配置或子进程日志。"""

    def __init__(self, code: str, details: dict[str, object] | None = None):
        super().__init__(code)
        self.details = details or {}


def require(value: object, code: str) -> None:
    if not value:
        raise AdminError(code)


def parse_command(args: list[str]) -> tuple[str, str]:
    if len(args) == 2 and args[0] == 'status' and args[1] in STATUS_UNITS:
        return args[0], args[1]
    if len(args) == 2 and args[0] in ('start', 'restart', 'stop') and args[1] in UNITS:
        return args[0], args[1]
    if len(args) == 2 and args[0] == 'activate-cloud' and RELEASE_ID.fullmatch(args[1]):
        return args[0], args[1]
    if len(args) == 2 and args[0] == 'configure-turn' and args[1] in ('enabled', 'disabled'):
        return args[0], args[1]
    if len(args) == 1 and args[0] in ('nginx-test', 'nginx-reload', 'diagnose-cloud'):
        return args[0], ''
    raise AdminError('INVALID_COMMAND')


def trusted_path(filename: Path, *, links: bool = False) -> None:
    """受信路径及每级父目录必须由 root 控制；链接只能由 root 创建。"""
    require(filename.is_absolute(), 'UNTRUSTED_PATH')
    for current in [filename, *filename.parents]:
        info = current.lstat()
        require(info.st_uid == 0, 'UNTRUSTED_OWNER')
        if stat.S_ISLNK(info.st_mode):
            require(links, 'UNTRUSTED_LINK')
            trusted_path(current.resolve(strict=True), links=False)
        else:
            require(not info.st_mode & 0o7022, 'UNTRUSTED_MODE')
            require(stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode), 'UNTRUSTED_TYPE')


def run(argv: list[str], *, output: bool = False) -> str:
    # 现有管理动作的子进程边界；诊断另用固定只读命令。
    require(argv[0] in (SYSTEMCTL, NGINX), 'EXECUTABLE_DENIED')
    trusted_path(Path(argv[0]), links=True)
    completed = subprocess.run(argv, shell=False, env=CLEAN_ENV, cwd='/', stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE if output else subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, text=True, timeout=45, close_fds=True)
    require(completed.returncode == 0, 'COMMAND_FAILED')
    return completed.stdout if output else ''


def unit_state(unit: str) -> dict[str, str]:
    fields = 'LoadState,ActiveState,SubState,User,Group,FragmentPath,DropInPaths,NeedDaemonReload'
    text = run([SYSTEMCTL, '--no-pager', 'show', '--property=' + fields, unit], output=True)
    return dict(line.split('=', 1) for line in text.splitlines() if '=' in line)


def check_unit(name: str) -> dict[str, str]:
    unit = name + '.service'
    state = unit_state(unit)
    filename = UNIT_DIRECTORY / unit
    trusted_path(filename)
    require(state.get('LoadState') == 'loaded' and state.get('FragmentPath') == str(filename)
            and state.get('DropInPaths') == '' and state.get('NeedDaemonReload') == 'no', 'UNIT_NOT_APPROVED')
    user, group = UNITS[name]
    require(pwd.getpwnam(user).pw_uid > 0 and grp.getgrnam(group).gr_gid > 0, 'UNIT_IDENTITY_MISMATCH')
    require(state.get('User') == user and state.get('Group') == group, 'UNIT_IDENTITY_MISMATCH')
    text = filename.read_text(encoding='utf-8')
    require(len(text) < 65536 and '\\' not in text, 'UNIT_NOT_APPROVED')
    parser = configparser.ConfigParser(interpolation=None, strict=True)
    parser.optionxform = str
    parser.read_string(text)
    service = parser['Service']
    require(service.get('User') == user and service.get('Group') == group, 'UNIT_IDENTITY_MISMATCH')
    require([key for key in service if key.startswith('Exec')] == ['ExecStart'], 'UNIT_EXEC_NOT_APPROVED')
    argv = shlex.split(service['ExecStart'])
    if name == 'olume-cloud':
        require(service.get('NoNewPrivileges') in ('true', 'yes') and not service.get('AmbientCapabilities', '')
                and not service.get('SupplementaryGroups', ''), 'UNIT_PRIVILEGES_NOT_APPROVED')
        require(argv == [NODE, '--env-file=/etc/olume-cloud/cloud.env', str(ROOT / 'current/start.mjs')], 'UNIT_EXEC_NOT_APPROVED')
        require(service.get('WorkingDirectory') == str(ROOT / 'current'), 'UNIT_EXEC_NOT_APPROVED')
    else:
        require(argv and argv[0].startswith('/opt/olume-turnserver/') and Path(argv[0]).name == 'turnserver', 'UNIT_EXEC_NOT_APPROVED')
    # 绝对路径也排除 systemd 的 +/! 等逐命令提权前缀。
    trusted_path(Path(argv[0]), links=True)
    return state


@contextlib.contextmanager
def operation_lock():
    trusted_path(LOCK.parent)
    descriptor = os.open(LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        info = os.fstat(descriptor)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and not info.st_mode & 0o077, 'UNTRUSTED_LOCK')
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise AdminError('OPERATION_BUSY') from None
        yield
    finally:
        os.close(descriptor)


def invalidate_recovery_stop() -> None:
    """在管理锁内取消先前自动停止的续跑资格。"""
    try:
        trusted_path(RECOVERY_STOP.parent)
        directory = os.open(RECOVERY_STOP.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except FileNotFoundError:
        return
    try:
        require(stat.S_IMODE(os.fstat(directory).st_mode) == 0o700, 'RECOVERY_STATE_DIRECTORY_NOT_APPROVED')
        try:
            os.unlink(RECOVERY_STOP.name, dir_fd=directory)
        except FileNotFoundError:
            pass
    finally:
        os.close(directory)


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        require(key not in result, 'DUPLICATE_MANIFEST_KEY')
        result[key] = value
    return result


def safe_name(value: str) -> bool:
    parts = PurePosixPath(value)
    return (0 < len(value) <= 1024 and not parts.is_absolute() and str(parts) == value
            and '..' not in parts.parts and value != '.' and not re.search(r'[\x00-\x1f\\]', value))


def check_release(release_id: str, admin_uid: int) -> dict[str, object]:
    require(RELEASE_ID.fullmatch(release_id), 'INVALID_RELEASE_ID')
    trusted_path(ROOT)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    parent = os.open(RELEASES, flags)
    descriptors = [parent]
    try:
        require(os.fstat(parent).st_uid in (0, admin_uid) and not os.fstat(parent).st_mode & 0o7022, 'RELEASE_OWNER')
        root = os.open(release_id, flags, dir_fd=parent)
        descriptors.append(root)
        device = os.fstat(root).st_dev
        hashes: dict[str, str] = {}
        captures: dict[str, bytes] = {}
        total = 0
        count = 0

        def walk(directory: int, prefix: str) -> None:
            nonlocal total, count
            directory_info = os.fstat(directory)
            require(directory_info.st_uid in (0, admin_uid) and not directory_info.st_mode & 0o7022
                    and directory_info.st_dev == device, 'RELEASE_DIRECTORY')
            with os.scandir(directory) as entries:
                for entry in entries:
                    count += 1
                    require(count <= 10000, 'RELEASE_TOO_LARGE')
                    name = prefix + entry.name
                    require(safe_name(name), 'RELEASE_PATH')
                    # 所有子路径相对已打开的目录 fd；换链接不能把 root 读取引向树外。
                    info = os.stat(entry.name, dir_fd=directory, follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode):
                        child = os.open(entry.name, flags, dir_fd=directory)
                        try:
                            walk(child, name + '/')
                        finally:
                            os.close(child)
                        continue
                    require(stat.S_ISREG(info.st_mode), 'RELEASE_FILE_TYPE')
                    file = os.open(entry.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=directory)
                    with os.fdopen(file, 'rb') as stream:
                        before = os.fstat(stream.fileno())
                        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_dev == device
                                and before.st_uid in (0, admin_uid) and not before.st_mode & 0o7022, 'RELEASE_FILE')
                        total += before.st_size
                        require(total <= 512 * 1024 ** 2, 'RELEASE_TOO_LARGE')
                        capture = name in ('release.json', 'start.mjs')
                        require(not capture or before.st_size <= 1024 * 1024, 'MANIFEST_TOO_LARGE')
                        digest = hashlib.sha256()
                        chunks: list[bytes] = []
                        length = 0
                        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                            length += len(chunk)
                            require(length <= before.st_size, 'RELEASE_CHANGED')
                            digest.update(chunk)
                            if capture:
                                chunks.append(chunk)
                        after = os.fstat(stream.fileno())
                        require(length == before.st_size and (before.st_mtime_ns, before.st_ctime_ns) ==
                                (after.st_mtime_ns, after.st_ctime_ns), 'RELEASE_CHANGED')
                        hashes[name] = digest.hexdigest()
                        if capture:
                            captures[name] = b''.join(chunks)
        walk(root, '')
        manifest = json.loads(captures.get('release.json', b''), object_pairs_hook=unique_object)
        require(isinstance(manifest, dict) and manifest.get('name') == 'olume-cloud'
                and manifest.get('nodeMajor') == 22 and manifest.get('sourceDirty') is False, 'INVALID_MANIFEST')
        require(isinstance(manifest.get('version'), str) and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', manifest['version'])
                and isinstance(manifest.get('sourceCommit'), str) and re.fullmatch(r'[0-9a-f]{40}', manifest['sourceCommit']), 'INVALID_MANIFEST')
        files = manifest.get('files')
        require(isinstance(files, dict) and files and all(safe_name(key) and isinstance(value, str)
                and re.fullmatch(r'[0-9a-f]{64}', value) for key, value in files.items()), 'INVALID_MANIFEST')
        hashes.pop('release.json', None)
        require(hashes == files and {'start.mjs', 'operations.mjs', 'apps/account-service/src/cloud-server.mjs',
                'apps/account-service/src/operations-cli.mjs'} <= files.keys(), 'RELEASE_DIGEST_MISMATCH')
        require(captures.get('start.mjs') == b'import "./apps/account-service/src/cloud-server.mjs";\n', 'INVALID_START_ENTRY')
        return {'version': manifest['version'], 'sourceCommit': manifest['sourceCommit']}
    finally:
        for descriptor in reversed(descriptors):
            os.close(descriptor)


def current_release() -> str:
    trusted_path(ROOT)
    current = ROOT / 'current'
    info = current.lstat()
    require(stat.S_ISLNK(info.st_mode) and info.st_uid == 0, 'CURRENT_NOT_APPROVED')
    target = os.readlink(current)
    candidate = Path(target) if Path(target).is_absolute() else ROOT / target
    require(candidate.parent == RELEASES and RELEASE_ID.fullmatch(candidate.name), 'CURRENT_NOT_APPROVED')
    return candidate.name


def switch_current(release_id: str) -> None:
    require(RELEASE_ID.fullmatch(release_id), 'INVALID_RELEASE_ID')
    temporary = ROOT / ('.current-' + uuid.uuid4().hex)
    os.symlink(str(RELEASES / release_id), temporary)
    try:
        os.replace(temporary, ROOT / 'current')
        descriptor = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    finally:
        # 只删除本次 root 创建的随机临时链接，永不递归处理发布目录。
        if temporary.is_symlink():
            temporary.unlink()


def healthy_cloud() -> None:
    for _ in range(20):
        connection = http.client.HTTPConnection('127.0.0.1', 8787, timeout=1)
        try:
            connection.request('GET', '/healthz')
            response = connection.getresponse()
            body = response.read(4097)
            if response.status == 200 and len(body) <= 4096:
                payload = json.loads(body)
                if isinstance(payload, dict) and payload.get('status') == 'ok':
                    require(unit_state(CLOUD).get('ActiveState') == 'active', 'CLOUD_NOT_ACTIVE')
                    return
        except (OSError, ValueError, http.client.HTTPException):
            pass
        finally:
            connection.close()
        time.sleep(0.25)
    raise AdminError('HEALTH_CHECK_FAILED')


def record_activation(receipt: dict[str, object]) -> None:
    temporary = ROOT / ('.activation-' + uuid.uuid4().hex)
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, 'w', encoding='utf-8') as output:
            json.dump(receipt, output)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, ROOT / 'activation-state.json')
        descriptor = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    finally:
        if temporary.exists():
            temporary.unlink()


def activate(release_id: str, admin_uid: int) -> dict[str, object]:
    state = check_unit('olume-cloud')
    require(state.get('ActiveState') in ('active', 'inactive', 'failed'), 'UNIT_BUSY')
    info = check_release(release_id, admin_uid)
    previous = current_release()
    if previous == release_id:
        return {'status': 'unchanged', **info}
    receipt: dict[str, object] = {'previousRelease': previous, 'attemptedRelease': release_id,
                                  'currentRelease': previous, 'phase': 'prepared'}
    record_activation(receipt)
    try:
        run([SYSTEMCTL, 'stop', CLOUD])
        switch_current(release_id)
        run([SYSTEMCTL, 'start', CLOUD])
        healthy_cloud()
        receipt.update(currentRelease=release_id, phase='active')
        record_activation(receipt)
    except Exception:
        # 没有 schema 兼容证明时只停机；绝不自动运行旧 loader 或回写数据。
        stopped = False
        try:
            run([SYSTEMCTL, 'stop', CLOUD])
            stopped = True
        except Exception:
            pass
        try:
            receipt['currentRelease'] = current_release()
        except Exception:
            receipt['currentRelease'] = 'unknown'
        receipt.update(phase='review-required', stopConfirmed=stopped)
        code = 'ACTIVATION_FAILED_REVIEW_REQUIRED' if stopped else 'ACTIVATION_FAILED_STOP_UNCONFIRMED'
        try:
            record_activation(receipt)
        except Exception:
            receipt['recordWriteFailed'] = True
        raise AdminError(code, receipt) from None
    return {'status': 'ok', **info}


def nginx_check() -> None:
    # 配置树和启用链接由 root 控制；模块/证书/日志等外部依赖仍由安装者审计。
    for directory, directories, files in os.walk(NGINX_CONFIG):
        trusted_path(Path(directory))
        for name in [*directories, *files]:
            filename = Path(directory) / name
            trusted_path(filename, links=True)
            require(not filename.is_symlink() or not filename.is_dir(), 'NGINX_DIRECTORY_LINK')
    trusted_path(NGINX_CONFIG / 'nginx.conf')
    run([NGINX, '-t', '-c', str(NGINX_CONFIG / 'nginx.conf')])


def check_turn_file(info: os.stat_result, group: int) -> None:
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_gid == group
            and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o640, 'TURN_CONFIG_NOT_APPROVED')
    require(0 < info.st_size <= 16384, 'TURN_CONFIG_SIZE')


def read_turn_config(directory: int, group: int) -> tuple[bytes, dict[str, object]]:
    descriptor = os.open(TURN_CONFIG.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=directory)
    with os.fdopen(descriptor, 'rb') as source:
        before = os.fstat(source.fileno())
        check_turn_file(before, group)
        raw = source.read(16385)
        after = os.fstat(source.fileno())
        require(len(raw) == before.st_size and (before.st_mtime_ns, before.st_ctime_ns) ==
                (after.st_mtime_ns, after.st_ctime_ns), 'TURN_CONFIG_CHANGED')
    try:
        value = json.loads(raw, object_pairs_hook=unique_object)
        require(isinstance(value, dict) and type(value.get('enabled')) is bool, 'INVALID_TURN_CONFIG')
        # JSON 的其他字段只保留，不在 root helper 中复制业务配置校验器。
        json.dumps(value, allow_nan=False)
    except (ValueError, AdminError):
        raise AdminError('INVALID_TURN_CONFIG') from None
    return raw, value


def replace_turn_config(directory: int, group: int, raw: bytes) -> None:
    temporary = '.turn-issuer-' + uuid.uuid4().hex
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                         0o600, dir_fd=directory)
    try:
        with os.fdopen(descriptor, 'wb') as output:
            output.write(raw)
            output.flush()
            os.fchown(output.fileno(), 0, group)
            os.fchmod(output.fileno(), 0o640)
            os.fsync(output.fileno())
        os.replace(temporary, TURN_CONFIG.name, src_dir_fd=directory, dst_dir_fd=directory)
        os.fsync(directory)
    finally:
        # 仅删除本次 O_EXCL 创建的临时文件；不碰配置之外的现有文件。
        try:
            os.unlink(temporary, dir_fd=directory)
        except FileNotFoundError:
            pass


def configure_turn(target: str) -> dict[str, object]:
    require(target in ('enabled', 'disabled'), 'INVALID_COMMAND')
    enabled = target == 'enabled'
    cloud = check_unit('olume-cloud')
    turn = check_unit('olume-turnserver')
    require(cloud.get('ActiveState') in ('active', 'inactive', 'failed'), 'UNIT_BUSY')
    require(not enabled or turn.get('ActiveState') == 'active', 'TURN_NOT_ACTIVE')
    trusted_path(TURN_CONFIG)
    group = grp.getgrnam('olume').gr_gid
    require(group > 0, 'UNIT_IDENTITY_MISMATCH')
    directory = os.open(TURN_CONFIG.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        info = os.fstat(directory)
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and info.st_gid == group
                and stat.S_IMODE(info.st_mode) == 0o750, 'TURN_CONFIG_DIRECTORY_NOT_APPROVED')
        previous, value = read_turn_config(directory, group)
        if value['enabled'] == enabled:
            return {'status': 'unchanged'}
        value['enabled'] = enabled
        updated = (json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + '\n').encode('utf-8')
        require(len(updated) <= 16384, 'TURN_CONFIG_SIZE')
        try:
            replace_turn_config(directory, group, updated)
            run([SYSTEMCTL, 'restart', CLOUD])
            healthy_cloud()
        except Exception:
            restored = False
            stopped = False
            try:
                replace_turn_config(directory, group, previous)
                restored = True
            except Exception:
                pass
            try:
                run([SYSTEMCTL, 'stop', CLOUD])
                stopped = True
            except Exception:
                pass
            code = 'TURN_CONFIG_FAILED_REVIEW_REQUIRED' if restored and stopped else 'TURN_CONFIG_FAILED_RECOVERY_UNCONFIRMED'
            raise AdminError(code, {'restoreConfirmed': restored, 'stopConfirmed': stopped}) from None
        return {'status': 'ok'}
    finally:
        os.close(directory)


def diagnostic_command(argv: tuple[str, ...]) -> bytes:
    if argv == DIAGNOSTIC_SYSTEMD:
        limit = 4096
    elif argv == DIAGNOSTIC_JOURNAL:
        limit = 64 * 1024
    else:
        raise AdminError('DIAGNOSTIC_COMMAND_DENIED')
    trusted_path(Path(argv[0]), links=True)
    deadline = time.monotonic() + DIAGNOSTIC_TIMEOUT_SECONDS
    with subprocess.Popen(argv, shell=False, env=CLEAN_ENV, cwd='/', stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, close_fds=True) as process:
        try:
            output = bytearray()
            with selectors.DefaultSelector() as readers:
                readers.register(process.stdout, selectors.EVENT_READ)
                while True:
                    remaining = deadline - time.monotonic()
                    require(remaining > 0 and readers.select(remaining), 'DIAGNOSTIC_TIMEOUT')
                    block = os.read(process.stdout.fileno(), min(8192, limit + 1 - len(output)))
                    if not block:
                        break
                    output.extend(block)
                    require(len(output) <= limit, 'DIAGNOSTIC_OUTPUT_LIMIT')
            require(process.wait(timeout=max(0, deadline - time.monotonic())) == 0, 'DIAGNOSTIC_UNAVAILABLE')
            return bytes(output)
        finally:
            if process.poll() is None:
                process.kill()


def diagnostic_number(value: str | None) -> int | None:
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{1,19}', value):
        return None
    parsed = int(value)
    return parsed if parsed <= (1 << 63) - 1 else None


def diagnostic_cgroup_file(filename: str) -> dict[str, int | None]:
    require(filename in ('memory.events', 'cgroup.events'), 'DIAGNOSTIC_FILE_DENIED')
    target = DIAGNOSTIC_CGROUP_ROOT / filename
    try:
        trusted_path(target)
        fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        try:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022, 'DIAGNOSTIC_FILE_DENIED')
            data = os.read(fd, 1025)
        finally:
            os.close(fd)
        require(len(data) <= 1024, 'DIAGNOSTIC_OUTPUT_LIMIT')
        return {key: diagnostic_number(value) for key, value in
                (line.split(' ', 1) for line in data.decode('ascii').splitlines() if ' ' in line)}
    except (AdminError, OSError, UnicodeError):
        return {}


def diagnostic_health() -> str:
    deadline = time.monotonic() + 1
    try:
        with socket.create_connection(('127.0.0.1', 8787), timeout=1) as connection:
            connection.settimeout(max(0.001, deadline - time.monotonic()))
            connection.sendall(b'GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:8787\r\nConnection: close\r\n\r\n')
            status_line = bytearray()
            while b'\r\n' not in status_line and len(status_line) < 128:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return 'unavailable'
                connection.settimeout(remaining)
                block = connection.recv(128 - len(status_line))
                if not block:
                    break
                status_line.extend(block)
        first, separator, _ = bytes(status_line).partition(b'\r\n')
        if not separator or not re.match(rb'^HTTP/1\.[01] [0-9]{3}(?: |$)', first):
            return 'unavailable'
        return 'ok' if first[9:12] == b'200' else 'not-ok'
    except OSError:
        return 'unavailable'


def diagnostic_journal() -> dict[str, object]:
    try:
        data = diagnostic_command(DIAGNOSTIC_JOURNAL)
    except (AdminError, OSError, subprocess.SubprocessError):
        return {'available': False, 'recentSignals': []}
    signals: set[str] = set()
    for line in data.splitlines()[:40]:
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError, RecursionError):
            continue
        message = event.get('MESSAGE') if isinstance(event, dict) else None
        if not isinstance(message, str):
            continue
        if message.startswith('FATAL ERROR:') and 'JavaScript heap out of memory' in message:
            signals.add('V8_HEAP_OOM')
        if 'EEXIST: file already exists' in message and re.search(r'(?:/service\.lock|/\.writer\.lock)(?:[\s\'"]|$)', message):
            signals.add('WRITER_LOCK_CONFLICT')
        if 'EADDRINUSE: address already in use' in message and re.search(r'/review\.sock(?:[\s\'"]|$)', message):
            signals.add('REVIEW_SOCKET_CONFLICT')
    return {'available': True, 'recentSignals': sorted(signals)}


def diagnose_cloud() -> dict[str, object]:
    try:
        raw = diagnostic_command(DIAGNOSTIC_SYSTEMD).decode('ascii')
        unit = dict(line.split('=', 1) for line in raw.splitlines() if '=' in line)
    except (AdminError, OSError, UnicodeError, subprocess.SubprocessError):
        unit = {}
    try:
        release = current_release()
    except (AdminError, OSError):
        release = None
    cgroup_attached = unit.get('ControlGroup') == DIAGNOSTIC_CGROUP
    memory = diagnostic_cgroup_file('memory.events') if cgroup_attached else {}
    cgroup = diagnostic_cgroup_file('cgroup.events') if cgroup_attached else {}
    return {
        'schemaVersion': 1,
        'observedAtUnix': int(time.time()),
        'releaseId': release,
        'unit': {
            **{name: unit[field] if unit.get(field) in allowed else 'unknown'
               for name, (field, allowed) in DIAGNOSTIC_ENUMS.items()},
            'mainPid': diagnostic_number(unit.get('MainPID')),
            'exitCode': diagnostic_number(unit.get('ExecMainCode')),
            'exitStatus': diagnostic_number(unit.get('ExecMainStatus')),
            'restarts': diagnostic_number(unit.get('NRestarts')),
        },
        'memory': {
            'currentBytes': diagnostic_number(unit.get('MemoryCurrent')),
            'peakBytes': diagnostic_number(unit.get('MemoryPeak')),
            'limitBytes': diagnostic_number(unit.get('MemoryMax')),
            'oomEvents': memory.get('oom'),
            'oomKills': memory.get('oom_kill'),
        },
        'cgroupPopulated': cgroup.get('populated') if cgroup.get('populated') in (0, 1) else None,
        'loopbackHealth': diagnostic_health(),
        'journal': diagnostic_journal(),
    }


def dispatch(action: str, target: str, admin_uid: int) -> dict[str, object]:
    if action == 'diagnose-cloud':
        return diagnose_cloud()
    if action == 'activate-cloud':
        return activate(target, admin_uid)
    if action == 'configure-turn':
        return configure_turn(target)
    if action.startswith('nginx-'):
        nginx_check()
        if action == 'nginx-reload':
            run([SYSTEMCTL, 'reload', 'nginx.service'])
        return {'status': 'ok'}
    unit = target + '.service'
    if action == 'status':
        state = unit_state(unit)
        return {key: state.get(key, 'unknown') for key in ('LoadState', 'ActiveState', 'SubState')}
    check_unit(target)
    if unit == CLOUD:
        invalidate_recovery_stop()
    run([SYSTEMCTL, action, unit])
    return {'status': 'ok'}


def main(args: list[str]) -> int:
    try:
        action, target = parse_command(args)
        require(sys.platform == 'linux' and os.geteuid() == 0 and sys.flags.isolated, 'INSTALLATION_REQUIRED')
        trusted_path(Path('/usr/local/sbin/olume-admin'))
        admin_uid = pwd.getpwnam('olume-admin').pw_uid
        require(admin_uid != 0 and admin_uid != pwd.getpwnam('olume').pw_uid, 'IDENTITY_NOT_APPROVED')
        os.umask(0o077)
        if action == 'diagnose-cloud':
            result = dispatch(action, target, admin_uid)
        else:
            with operation_lock():
                result = dispatch(action, target, admin_uid)
        print(json.dumps({'operation': action, **result}, ensure_ascii=False))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, AdminError) else 'OPERATION_FAILED'
        print(json.dumps({'status': 'error', 'code': code, **(error.details if isinstance(error, AdminError) else {})}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
