#!/usr/bin/python3 -I
"""固定 olume 身份的冷备份入口；不授予 root、restore 或任意 CLI 参数。"""
from __future__ import annotations

from datetime import datetime, timezone
import grp
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import signal
import stat
import subprocess
import sys
import tempfile
import uuid

WRAPPER = Path('/usr/local/libexec/olume-cloud-backup')
ROOT = Path('/opt/olume-cloud')
NODE = Path('/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node')
CONFIG = Path('/etc/olume-cloud/cloud.env')
KEY = Path('/etc/olume-cloud/cold-backup.key')
BACKUPS = Path('/var/backups/olume-cloud/encrypted')
CLEAN_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
TIMEOUT = 3600
RELEASE_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}', re.ASCII)


class BackupError(Exception):
    def __init__(self, code: str, **details: object):
        super().__init__(code)
        self.details = details


def require(value: object, code: str) -> None:
    if not value:
        raise BackupError(code)


def trusted_path(filename: Path, owners: tuple[int, ...] = (0,)) -> None:
    require(filename.is_absolute(), 'UNTRUSTED_PATH')
    for current in (filename, *filename.parents):
        info = current.lstat()
        require(info.st_uid in owners and not info.st_mode & 0o7022, 'UNTRUSTED_PATH')
        require(stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1), 'UNTRUSTED_PATH')


def private_file(filename: Path, owner: int, group: int, modes: tuple[int, ...]) -> None:
    trusted_path(filename.parent)
    info = filename.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == owner
            and info.st_gid == group and stat.S_IMODE(info.st_mode) in modes, 'PRIVATE_FILE_NOT_APPROVED')


def read_release_file(filename: Path, admin_uid: int, maximum: int) -> bytes:
    trusted_path(filename, (0, admin_uid))
    descriptor = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(descriptor, 'rb') as source:
        info = os.fstat(source.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid in (0, admin_uid) and info.st_nlink == 1
                and not info.st_mode & 0o7022 and info.st_size <= maximum, 'RELEASE_FILE_NOT_APPROVED')
        raw = source.read(maximum + 1)
        after = os.fstat(source.fileno())
        require(len(raw) == info.st_size and (info.st_mtime_ns, info.st_ctime_ns) ==
                (after.st_mtime_ns, after.st_ctime_ns), 'RELEASE_CHANGED')
        return raw


def current_release(admin_uid: int) -> Path:
    trusted_path(ROOT)
    current = ROOT / 'current'
    info = current.lstat()
    require(stat.S_ISLNK(info.st_mode) and info.st_uid == 0, 'CURRENT_NOT_APPROVED')
    target = Path(os.readlink(current))
    release = target if target.is_absolute() else ROOT / target
    require(release.parent == ROOT / 'releases' and RELEASE_ID.fullmatch(release.name), 'CURRENT_NOT_APPROVED')
    trusted_path(release, (0, admin_uid))
    require(release.is_dir() and release.resolve(strict=True) == release, 'RELEASE_NOT_APPROVED')
    manifest = json.loads(read_release_file(release / 'release.json', admin_uid, 1024 * 1024))
    require(isinstance(manifest, dict) and manifest.get('name') == 'olume-cloud' and manifest.get('nodeMajor') == 22
            and manifest.get('sourceDirty') is False and isinstance(manifest.get('files'), dict), 'INVALID_RELEASE')
    source = read_release_file(release / 'full-backup.mjs', admin_uid, 4 * 1024 * 1024)
    require(hashlib.sha256(source).hexdigest() == manifest['files'].get('full-backup.mjs'), 'BACKUP_TOOL_DIGEST_MISMATCH')
    return release


def preflight(args: list[str]) -> Path:
    require(args == ['create'], 'INVALID_COMMAND')
    user = pwd.getpwnam('olume')
    group = grp.getgrnam('olume').gr_gid
    require(sys.platform == 'linux' and sys.flags.isolated and user.pw_uid > 0 and group > 0
            and os.getuid() == os.geteuid() == user.pw_uid and os.getgid() == os.getegid() == group, 'OLUME_IDENTITY_REQUIRED')
    trusted_path(WRAPPER)
    trusted_path(NODE)
    require(NODE.is_file() and os.access(NODE, os.X_OK), 'NODE_NOT_APPROVED')
    private_file(CONFIG, 0, group, (0o640,))
    private_file(KEY, user.pw_uid, group, (0o400, 0o600))
    trusted_path(BACKUPS.parent)
    info = BACKUPS.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == user.pw_uid and info.st_gid == group
            and stat.S_IMODE(info.st_mode) == 0o700, 'BACKUP_DIRECTORY_NOT_APPROVED')
    admin_uid = pwd.getpwnam('olume-admin').pw_uid
    require(admin_uid > 0 and admin_uid != user.pw_uid, 'PUBLISHER_IDENTITY_REQUIRED')
    return current_release(admin_uid)


def stop_child(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait(timeout=5)


def invoke(release: Path, operation: str, output: Path) -> dict[str, int]:
    args = [str(NODE), str(release / 'full-backup.mjs'), operation, '--key-file', str(KEY)]
    if operation == 'create':
        args.extend(['--release', str(release), '--config', str(CONFIG), '--output', str(output)])
    else:
        args.extend(['--backup', str(output)])
    code = 'BACKUP_CREATE_FAILED' if operation == 'create' else 'BACKUP_VERIFY_FAILED'
    # 匿名私密临时文件避免向终端转发 CLI 原始输出；不在日志中保存配置或错误正文。
    with tempfile.TemporaryFile(dir='/tmp') as captured:
        process = subprocess.Popen(args, env=CLEAN_ENV, cwd='/', stdin=subprocess.DEVNULL,
                                   stdout=captured, stderr=subprocess.DEVNULL, shell=False, close_fds=True, start_new_session=True)
        try:
            try:
                status = process.wait(timeout=TIMEOUT)
            except subprocess.TimeoutExpired:
                raise BackupError('BACKUP_TIMEOUT') from None
        finally:
            stop_child(process)
        if status != 0:
            raise BackupError(code, cliExitCode=status)
        require(captured.tell() <= 4096, 'INVALID_BACKUP_RESULT')
        captured.seek(0)
        try:
            result = json.loads(captured.read(4097))
        except ValueError:
            raise BackupError('INVALID_BACKUP_RESULT') from None
    require(isinstance(result, dict) and result.get('status') == 'ok' and result.get('operation') == operation, 'INVALID_BACKUP_RESULT')
    counts = {name: result.get(name) for name in ('files', 'bytes')}
    require(all(type(value) is int and value >= 0 for value in counts.values())
            and counts['files'] <= 100000 and counts['bytes'] <= 64 * 1024 ** 3, 'INVALID_BACKUP_RESULT')
    return counts


def create_backup(args: list[str]) -> dict[str, object]:
    release = preflight(args)
    backup_id = 'cold-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ-') + uuid.uuid4().hex
    output = BACKUPS / backup_id
    require(not output.exists() and not output.is_symlink(), 'BACKUP_TARGET_EXISTS')
    try:
        created = invoke(release, 'create', output)
        verified = invoke(release, 'verify', output)
        require(created == verified, 'BACKUP_RESULT_MISMATCH')
    except BackupError as error:
        error.details['backupId'] = backup_id
        raise
    except Exception:
        raise BackupError('BACKUP_FAILED', backupId=backup_id) from None
    return {'operation': 'create', 'status': 'ok', 'backupId': backup_id, 'verified': True, **verified}


def main(args: list[str]) -> int:
    def interrupted(_number, _frame):
        raise BackupError('BACKUP_INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    os.umask(0o077)
    try:
        print(json.dumps(create_backup(args)))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, BackupError) else 'BACKUP_PREFLIGHT_FAILED'
        details = error.details if isinstance(error, BackupError) else {}
        print(json.dumps({'status': 'error', 'code': code, **details}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
