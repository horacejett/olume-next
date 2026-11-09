#!/usr/bin/python3 -I
"""固定 olume 身份的离线账户/名片密钥入口；规则与原子锁由同版 V6 CLI 执行。"""
from __future__ import annotations

import grp
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import select
import signal
import stat
import subprocess
import sys
import time
import uuid

WRAPPER = Path('/usr/local/libexec/olume-account-admin')
ROOT = Path('/opt/olume-cloud')
NODE = Path('/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node')
CONFIG = Path('/etc/olume-cloud/cloud.env')
DATA_ROOT = Path('/var/lib/olume-cloud')
DATA = DATA_ROOT / 'data'
SYSTEMCTL = Path('/usr/bin/systemctl')
ACCOUNT_COMMANDS = ('account-create', 'account-revoke-sessions', 'account-disable', 'account-enable')
KEY_OPERATIONS = {'identity-key-init': 'init', 'identity-key-check': 'check', 'identity-key-rotate': 'rotate'}
COMMANDS = (*ACCOUNT_COMMANDS, *KEY_OPERATIONS)
CLEAN_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
LIMIT = 4096
TIMEOUT = 30
RELEASE_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}', re.ASCII)
OPERATIONS = 'apps/account-service/src/operations-cli.mjs'
IDENTITY_KEYS = 'apps/account-service/src/identity-keys-cli.mjs'


class AccountAdminError(Exception):
    pass


def require(value: object, code: str) -> None:
    if not value:
        raise AccountAdminError(code)


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = {}
    for key, value in pairs:
        require(key not in result, 'DUPLICATE_JSON_FIELD')
        result[key] = value
    return result


def decode_json(raw: bytes) -> object:
    def invalid_constant(_value: str) -> None:
        raise AccountAdminError('INVALID_JSON')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object, parse_constant=invalid_constant)
    except (ValueError, UnicodeError, RecursionError):
        raise AccountAdminError('INVALID_JSON') from None


def trusted_path(filename: Path, owners: tuple[int, ...] = (0,)) -> None:
    require(filename.is_absolute(), 'UNTRUSTED_PATH')
    for current in (filename, *filename.parents):
        info = current.lstat()
        require(info.st_uid in owners and not info.st_mode & 0o7022, 'UNTRUSTED_PATH')
        require(stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1), 'UNTRUSTED_PATH')


def private_file(filename: Path, uid: int, gid: int, mode: int) -> None:
    info = filename.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid
            and info.st_gid == gid and stat.S_IMODE(info.st_mode) == mode, 'PRIVATE_FILE_NOT_APPROVED')


def read_release_file(filename: Path, admin_uid: int, maximum: int) -> bytes:
    trusted_path(filename, (0, admin_uid))
    descriptor = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(descriptor, 'rb') as stream:
        before = os.fstat(stream.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_uid in (0, admin_uid)
                and not before.st_mode & 0o7022 and before.st_size <= maximum, 'RELEASE_FILE_NOT_APPROVED')
        raw = stream.read(maximum + 1)
        after = os.fstat(stream.fileno())
        require(len(raw) == before.st_size and (before.st_mtime_ns, before.st_ctime_ns) ==
                (after.st_mtime_ns, after.st_ctime_ns), 'RELEASE_CHANGED')
        return raw


def current_release(admin_uid: int, *, identity_keys: bool = False) -> Path:
    trusted_path(ROOT)
    current = ROOT / 'current'
    info = current.lstat()
    require(stat.S_ISLNK(info.st_mode) and info.st_uid == 0, 'CURRENT_NOT_APPROVED')
    target = Path(os.readlink(current))
    release = target if target.is_absolute() else ROOT / target
    require(release.parent == ROOT / 'releases' and RELEASE_ID.fullmatch(release.name), 'CURRENT_NOT_APPROVED')
    trusted_path(release, (0, admin_uid))
    require(release.is_dir() and release.resolve(strict=True) == release, 'RELEASE_NOT_APPROVED')
    manifest = decode_json(read_release_file(release / 'release.json', admin_uid, 1024 * 1024))
    require(isinstance(manifest, dict) and manifest.get('name') == 'olume-cloud' and manifest.get('nodeMajor') == 22
            and manifest.get('sourceDirty') is False and isinstance(manifest.get('files'), dict)
            and isinstance(manifest.get('sourceCommit'), str) and re.fullmatch(r'[0-9a-f]{40}', manifest['sourceCommit']), 'INVALID_RELEASE')
    entries = [('operations.mjs', OPERATIONS, 'OPERATIONS')]
    if identity_keys:
        entries.append(('identity-keys.mjs', IDENTITY_KEYS, 'IDENTITY_KEYS'))
    for entry, bundle, code in entries:
        for name in (entry, bundle):
            raw = read_release_file(release / name, admin_uid, 64 * 1024 * 1024)
            require(hashlib.sha256(raw).hexdigest() == manifest['files'].get(name), code + '_DIGEST_MISMATCH')
            if name == entry:
                require(raw == ('import "./' + bundle + '";\n').encode(), 'INVALID_' + code + '_ENTRY')
    return release


def preflight(args: list[str]) -> Path:
    require(len(args) == 1 and args[0] in COMMANDS, 'INVALID_COMMAND')
    user = pwd.getpwnam('olume')
    group = grp.getgrnam('olume').gr_gid
    require(sys.platform == 'linux' and sys.flags.isolated and user.pw_uid > 0 and group > 0
            and os.getuid() == os.geteuid() == user.pw_uid and os.getgid() == os.getegid() == group, 'OLUME_IDENTITY_REQUIRED')
    require(not any(name.startswith(('OLUME_', 'NODE_', 'PYTHON', 'LD_', 'DYLD_')) for name in os.environ), 'ENV_OVERRIDE_FORBIDDEN')
    for filename in (WRAPPER, NODE, SYSTEMCTL):
        trusted_path(filename)
        require(filename.is_file() and os.access(filename, os.X_OK), 'EXECUTABLE_NOT_APPROVED')
    trusted_path(CONFIG.parent)
    private_file(CONFIG, 0, group, 0o640)
    # HOME 由服务用户拥有；仅固定 HOME/data 两层允许 olume，上级仍须 root 控制。
    trusted_path(DATA_ROOT.parent)
    for directory in (DATA_ROOT, DATA):
        info = directory.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == user.pw_uid and info.st_gid == group
                and not info.st_mode & 0o7022, 'DATA_DIRECTORY_NOT_APPROVED')
    private_file(DATA / 'state.enc', user.pw_uid, group, 0o600)
    admin_uid = pwd.getpwnam('olume-admin').pw_uid
    require(admin_uid > 0 and admin_uid != user.pw_uid, 'PUBLISHER_IDENTITY_REQUIRED')
    return current_release(admin_uid, identity_keys=args[0] in KEY_OPERATIONS)


def read_bounded(fd: int, deadline: float, maximum: int, timeout_code: str) -> bytes:
    chunks = []
    length = 0
    while True:
        remaining = deadline - time.monotonic()
        require(remaining > 0, timeout_code)
        readable, _, _ = select.select([fd], [], [], remaining)
        require(readable, timeout_code)
        chunk = os.read(fd, min(4096, maximum + 1 - length))
        if not chunk:
            return b''.join(chunks)
        length += len(chunk)
        require(length <= maximum, 'INPUT_OR_OUTPUT_TOO_LARGE')
        chunks.append(chunk)


def valid_uuid(value: object) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', value):
        return False
    return str(uuid.UUID(value)) == value.lower()


def parse_input(command: str, raw: bytes) -> dict[str, object]:
    require(0 < len(raw) <= LIMIT, 'INVALID_ACCOUNT_INPUT')
    value = decode_json(raw)
    fields = {'login', 'password', 'displayName'} if command == 'account-create' else {'accountId'}
    require(isinstance(value, dict) and value.keys() == fields, 'INVALID_ACCOUNT_INPUT')
    if command == 'account-create':
        # 只检查传输类型与上限；trim、Unicode、密码强度与唯一性仍由原 CLI 校验。
        for name, maximum in (('login', 64), ('password', 1024), ('displayName', LIMIT)):
            item = value[name]
            require(isinstance(item, str), 'INVALID_ACCOUNT_INPUT')
            try:
                require(0 < len(item.encode('utf-16-le')) // 2 <= maximum, 'INVALID_ACCOUNT_INPUT')
            except UnicodeError:
                raise AccountAdminError('INVALID_ACCOUNT_INPUT') from None
    else:
        require(valid_uuid(value['accountId']), 'INVALID_ACCOUNT_INPUT')
    return value


def stop_child(process: subprocess.Popen) -> None:
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        process.wait()
        return
    try:
        process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass
    # 只清理本次独立进程组，包含父进程已退出而仍持有输出管道的子进程。
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=2)


def invoke(args: list[str], payload: bytes | None = None) -> bytes:
    process = subprocess.Popen(args, env=CLEAN_ENV, cwd='/', stdin=subprocess.PIPE if payload is not None else subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, shell=False, close_fds=True, start_new_session=True)
    deadline = time.monotonic() + TIMEOUT
    try:
        if payload is not None:
            try:
                process.stdin.write(payload)
                process.stdin.close()
            except BrokenPipeError:
                pass
        raw = read_bounded(process.stdout.fileno(), deadline, LIMIT, 'ACCOUNT_COMMAND_TIMEOUT')
        status = process.wait(timeout=max(0.001, deadline - time.monotonic()))
        require(status == 0, 'ACCOUNT_COMMAND_FAILED')
        return raw
    except subprocess.TimeoutExpired:
        raise AccountAdminError('ACCOUNT_COMMAND_TIMEOUT') from None
    finally:
        stop_child(process)
        if process.stdin:
            process.stdin.close()
        process.stdout.close()


def require_stopped() -> None:
    require(not os.path.lexists(DATA / 'service.lock'), 'ACCOUNT_LOCK_PRESENT')
    raw = invoke([str(SYSTEMCTL), 'show', 'olume-cloud.service', '--no-pager',
                  '--property=LoadState,ActiveState,SubState,MainPID'])
    pairs = [line.split('=', 1) for line in raw.decode('ascii').splitlines()]
    require(all(len(pair) == 2 for pair in pairs), 'UNIT_STATE_INVALID')
    state = unique_object(pairs)
    require(state == {'LoadState': 'loaded', 'ActiveState': 'inactive', 'SubState': 'dead', 'MainPID': '0'}, 'SERVICE_MUST_BE_STOPPED')


def safe_result(raw: bytes, command: str, region: str, request: dict[str, object]) -> dict[str, object]:
    result = decode_json(raw)
    expected = {'operation', 'status', 'accountId', 'region'}
    if command != 'account-create':
        expected.add('revokedSessionCount')
    if command in ('account-disable', 'account-enable'):
        expected.add('accountStatus')
    require(isinstance(result, dict) and result.keys() == expected and result.get('status') == 'ok'
            and result.get('operation') == command and result.get('region') == region
            and valid_uuid(result.get('accountId')), 'INVALID_ACCOUNT_RESULT')
    if command != 'account-create':
        require(result['accountId'] == request['accountId'] and type(result['revokedSessionCount']) is int
                and 0 <= result['revokedSessionCount'] <= 10000, 'INVALID_ACCOUNT_RESULT')
    if command in ('account-disable', 'account-enable'):
        require(result['accountStatus'] == ('disabled' if command == 'account-disable' else 'active'), 'INVALID_ACCOUNT_RESULT')
    return result


def safe_key_result(raw: bytes, operation: str) -> dict[str, object]:
    result = decode_json(raw)
    require(isinstance(result, dict) and result.get('operation') == operation, 'INVALID_IDENTITY_KEY_RESULT')
    if result.get('status') == 'disabled':
        require(operation == 'check' and result.keys() == {'operation', 'status'}, 'INVALID_IDENTITY_KEY_RESULT')
        return result
    require(result.keys() == {'operation', 'status', 'kid', 'revision', 'previousKeys'} and result.get('status') == 'ready'
            and valid_uuid(result.get('kid')) and type(result.get('revision')) is int
            and 1 <= result['revision'] <= 9007199254740991 and type(result.get('previousKeys')) is int
            and 0 <= result['previousKeys'] <= 8, 'INVALID_IDENTITY_KEY_RESULT')
    return result


def run(args: list[str], stdin) -> dict[str, object]:
    release = preflight(args)
    key_operation = KEY_OPERATIONS.get(args[0])
    raw = None
    request = {}
    if key_operation:
        # 密钥命令无输入；终端无需等待，管道必须 EOF，子进程永远接 /dev/null。
        if not stdin.isatty():
            require(read_bounded(stdin.fileno(), time.monotonic() + TIMEOUT, LIMIT, 'ACCOUNT_INPUT_TIMEOUT') == b'',
                    'IDENTITY_KEY_INPUT_FORBIDDEN')
    else:
        require(not stdin.isatty(), 'PIPE_INPUT_REQUIRED')
        raw = read_bounded(stdin.fileno(), time.monotonic() + TIMEOUT, LIMIT, 'ACCOUNT_INPUT_TIMEOUT')
        request = parse_input(args[0], raw)
    require_stopped()
    entry = str(release / 'operations.mjs')
    inspection = decode_json(invoke([str(NODE), entry, 'preflight', str(CONFIG)]))
    require(isinstance(inspection, dict) and inspection.get('operation') == 'preflight'
            and inspection.get('status') == 'checked' and inspection.get('stateCheck') == 'checked'
            and inspection.get('schemaVersion') == 6 and inspection.get('migrationRequired') is False
            and inspection.get('blockingIssues') == [] and inspection.get('region') in ('cn', 'global'), 'V6_PREFLIGHT_REQUIRED')
    require_stopped()
    if key_operation:
        result = invoke([str(NODE), str(release / 'identity-keys.mjs'), key_operation, str(CONFIG)])
        return safe_key_result(result, key_operation)
    result = invoke([str(NODE), entry, args[0], str(CONFIG)], raw)
    return safe_result(result, args[0], inspection['region'], request)


def main(args: list[str]) -> int:
    def interrupted(_number, _frame):
        raise AccountAdminError('ACCOUNT_COMMAND_INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    os.umask(0o077)
    try:
        print(json.dumps(run(args, sys.stdin.buffer)))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, AccountAdminError) else 'ACCOUNT_ADMIN_FAILED'
        print(json.dumps({'status': 'error', 'code': code}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
