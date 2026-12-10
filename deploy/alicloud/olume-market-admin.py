#!/usr/bin/python3 -I
"""固定 olume 身份和已批准 CLI 的在线市场审核入口；不提供任意执行或恢复能力。"""
from __future__ import annotations

from datetime import datetime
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
import tempfile
import time
import uuid

WRAPPER = Path('/usr/local/libexec/olume-market-admin')
CLI = Path('/usr/local/libexec/olume-market-admin-cli.mjs')
APPROVAL = Path('/etc/olume-cloud/market-admin-release.json')
ROOT = Path('/opt/olume-cloud')
NODE = Path('/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node')
SYSTEMCTL = Path('/usr/bin/systemctl')
DATA_ROOT = Path('/var/lib/olume-cloud')
DATA = DATA_ROOT / 'data' / 'plugin-market'
ENTRY = 'market-review.mjs'
BUNDLE = 'apps/account-service/src/market-review-cli.mjs'
READ_COMMANDS = ('pending', 'inspect')
WRITE_COMMANDS = ('approve', 'reject', 'list', 'unlist', 'revoke', 'grant-submit', 'revoke-submit')
COMMANDS = (*READ_COMMANDS, *WRITE_COMMANDS)
CLEAN_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
INPUT_LIMIT = 65536
OUTPUT_LIMIT = 4 * 1024 * 1024
TIMEOUT = 10
RELEASE_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}', re.ASCII)
PLUGIN_ID = re.compile(r'c[a-z0-9]{24}', re.ASCII)
SHA256 = re.compile(r'[0-9a-f]{64}', re.ASCII)
MARKET_CATEGORIES = ('productivity', 'communication', 'creative', 'knowledge',
                     'development', 'assistant', 'lifestyle', 'other')


class MarketAdminError(Exception):
    pass


def require(value: object, code: str) -> None:
    if not value:
        raise MarketAdminError(code)


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = {}
    for key, value in pairs:
        require(key not in result, 'DUPLICATE_JSON_FIELD')
        result[key] = value
    return result


def decode_json(raw: bytes) -> object:
    def invalid_constant(_value: str) -> None:
        raise MarketAdminError('INVALID_JSON')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object, parse_constant=invalid_constant)
    except (ValueError, UnicodeError, RecursionError):
        raise MarketAdminError('INVALID_JSON') from None


def trusted_path(filename: Path, owners: tuple[int, ...] = (0,)) -> None:
    require(filename.is_absolute(), 'UNTRUSTED_PATH')
    for current in (filename, *filename.parents):
        info = current.lstat()
        require(info.st_uid in owners and not info.st_mode & 0o7022, 'UNTRUSTED_PATH')
        require(stat.S_ISDIR(info.st_mode) or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1), 'UNTRUSTED_PATH')


def read_checked(filename: Path, owners: tuple[int, ...], maximum: int) -> bytes:
    trusted_path(filename, owners)
    descriptor = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(descriptor, 'rb') as stream:
        before = os.fstat(stream.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_uid in owners
                and not before.st_mode & 0o7022 and before.st_size <= maximum, 'FILE_NOT_APPROVED')
        raw = stream.read(maximum + 1)
        after = os.fstat(stream.fileno())
        require(len(raw) == before.st_size and (before.st_mtime_ns, before.st_ctime_ns) ==
                (after.st_mtime_ns, after.st_ctime_ns), 'FILE_CHANGED')
        return raw


def valid_uuid(value: object) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', value):
        return False
    return str(uuid.UUID(value)) == value.lower()


def valid_plugin(value: object) -> bool:
    return isinstance(value, str) and PLUGIN_ID.fullmatch(value) is not None


def valid_timestamp(value: object) -> bool:
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z', value):
        return False
    try:
        datetime.strptime(value, '%Y-%m-%dT%H:%M:%S.%fZ')
        return True
    except ValueError:
        return False


def validate_revision(value: object, release_id: str) -> None:
    require(isinstance(value, dict) and value.keys() == {'releaseId', 'sha256', 'displayUpdatedAt'}
            and value['releaseId'] == release_id and isinstance(value['sha256'], str)
            and SHA256.fullmatch(value['sha256']) and valid_timestamp(value['displayUpdatedAt']), 'INVALID_REVISION')


def reason_valid(value: object, required: bool) -> bool:
    if value is None:
        return not required
    if not isinstance(value, str) or (required and not value.strip()):
        return False
    try:
        return len(value.encode('utf-16-le')) // 2 <= 10000
    except UnicodeError:
        return False


def parse_input(command: str, raw: bytes) -> dict[str, object]:
    require(command in COMMANDS and len(raw) <= INPUT_LIMIT, 'INVALID_COMMAND')
    value = decode_json(raw or (b'{}' if command == 'pending' else b''))
    require(isinstance(value, dict), 'INVALID_MARKET_INPUT')
    if command == 'pending':
        require(value.keys() <= {'after', 'limit'}, 'INVALID_MARKET_INPUT')
        require('after' not in value or valid_uuid(value['after']), 'INVALID_MARKET_INPUT')
        require('limit' not in value or type(value['limit']) is int and 1 <= value['limit'] <= 10, 'INVALID_MARKET_INPUT')
        return {'action': 'pending', **value}
    fields = {'pluginId'}
    if command not in ('unlist', 'grant-submit', 'revoke-submit'):
        fields.add('releaseId')
    if command in ('approve', 'reject', 'revoke'):
        fields.add('expectedRelease')
    if command in ('approve', 'reject', 'list', 'unlist', 'revoke'):
        fields.add('reason')
    if command in ('grant-submit', 'revoke-submit'):
        fields.add('accountId')
    if command == 'list' and 'marketCategory' in value:
        fields.add('marketCategory')
        require(value['marketCategory'] in MARKET_CATEGORIES, 'INVALID_MARKET_CATEGORY')
    require(value.keys() == fields and valid_plugin(value['pluginId']), 'INVALID_MARKET_INPUT')
    if 'releaseId' in fields:
        require(valid_uuid(value['releaseId']), 'INVALID_MARKET_INPUT')
    if 'expectedRelease' in fields:
        validate_revision(value['expectedRelease'], value['releaseId'])
    if 'reason' in fields:
        require(reason_valid(value['reason'], command in ('reject', 'unlist', 'revoke')), 'INVALID_REASON')
    if command == 'inspect':
        return {'action': 'inspect', **value}
    result = {**value, 'actor': 'olume-admin'}
    if command in ('grant-submit', 'revoke-submit'):
        require(valid_uuid(result['accountId']), 'INVALID_MARKET_INPUT')
        result.update(action='submit-permission', ownerId=result.pop('accountId'), allowed=command == 'grant-submit')
    elif command in ('approve', 'reject'):
        result.update(action='review', decision='approved' if command == 'approve' else 'rejected')
    elif command in ('list', 'unlist'):
        result.update(action='listing')
        if command == 'unlist':
            result['releaseId'] = None
    else:
        result['action'] = 'revoke'
    return result


def approved_release(admin_uid: int, service_gid: int) -> Path:
    approval_info = APPROVAL.lstat()
    require(approval_info.st_uid == 0 and approval_info.st_gid == service_gid
            and stat.S_IMODE(approval_info.st_mode) == 0o640, 'APPROVAL_NOT_APPROVED')
    approval = decode_json(read_checked(APPROVAL, (0,), 4096))
    require(isinstance(approval, dict) and approval.keys() == {'schemaVersion', 'release', 'sourceCommit', 'manifestSha256'}
            and type(approval['schemaVersion']) is int and approval['schemaVersion'] == 1
            and isinstance(approval['release'], str) and RELEASE_ID.fullmatch(approval['release'])
            and isinstance(approval['sourceCommit'], str) and re.fullmatch(r'[0-9a-f]{40}', approval['sourceCommit'])
            and isinstance(approval['manifestSha256'], str) and SHA256.fullmatch(approval['manifestSha256']), 'INVALID_APPROVAL')
    trusted_path(ROOT)
    current = ROOT / 'current'
    info = current.lstat()
    require(stat.S_ISLNK(info.st_mode) and info.st_uid == 0, 'CURRENT_NOT_APPROVED')
    target = Path(os.readlink(current))
    release = target if target.is_absolute() else ROOT / target
    require(release == ROOT / 'releases' / approval['release'] and release.resolve(strict=True) == release, 'CURRENT_NOT_APPROVED')
    raw_manifest = read_checked(release / 'release.json', (0, admin_uid), 1024 * 1024)
    require(hashlib.sha256(raw_manifest).hexdigest() == approval['manifestSha256'], 'MANIFEST_DIGEST_MISMATCH')
    manifest = decode_json(raw_manifest)
    require(isinstance(manifest, dict) and manifest.get('name') == 'olume-cloud' and type(manifest.get('nodeMajor')) is int
            and manifest['nodeMajor'] == 22 and manifest.get('sourceDirty') is False
            and manifest.get('sourceCommit') == approval['sourceCommit'] and isinstance(manifest.get('files'), dict), 'INVALID_RELEASE')
    for filename in (ENTRY, BUNDLE):
        raw = read_checked(release / filename, (0, admin_uid), 64 * 1024 * 1024)
        require(hashlib.sha256(raw).hexdigest() == manifest['files'].get(filename), 'CLI_DIGEST_MISMATCH')
        if filename == ENTRY:
            require(raw == ('import "./' + BUNDLE + '";\n').encode(), 'INVALID_CLI_ENTRY')
    # 只执行 root 固定副本；不以管理员可写发布文件通过校验后仍不变为前提。
    installed = read_checked(CLI, (0,), 64 * 1024 * 1024)
    require(hashlib.sha256(installed).hexdigest() == manifest['files'][BUNDLE], 'INSTALLED_CLI_DIGEST_MISMATCH')
    return release


def read_bounded(fd: int, deadline: float, maximum: int) -> bytes:
    chunks = []
    length = 0
    while True:
        remaining = deadline - time.monotonic()
        require(remaining > 0, 'MARKET_COMMAND_TIMEOUT')
        readable, _, _ = select.select([fd], [], [], remaining)
        require(readable, 'MARKET_COMMAND_TIMEOUT')
        chunk = os.read(fd, min(65536, maximum + 1 - length))
        if not chunk:
            return b''.join(chunks)
        length += len(chunk)
        require(length <= maximum, 'INPUT_OR_OUTPUT_TOO_LARGE')
        chunks.append(chunk)


def stop_child(process: subprocess.Popen) -> None:
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        process.wait()
        return
    try:
        process.wait(timeout=1)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=1)


def invoke(args: list[str], payload: bytes = b'') -> bytes:
    # 匿名 0600 文件避免写满 stdin 管道而绕过超时；目录固定且只由 olume 写入。
    with tempfile.TemporaryFile(dir=DATA_ROOT) as source:
        source.write(payload)
        source.seek(0)
        process = subprocess.Popen(args, env=CLEAN_ENV, cwd='/', stdin=source, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, shell=False, close_fds=True, start_new_session=True)
        deadline = time.monotonic() + TIMEOUT
        try:
            raw = read_bounded(process.stdout.fileno(), deadline, OUTPUT_LIMIT)
            status = process.wait(timeout=max(0.001, deadline - time.monotonic()))
            require(status == 0, 'MARKET_COMMAND_FAILED')
            return raw
        except subprocess.TimeoutExpired:
            raise MarketAdminError('MARKET_COMMAND_TIMEOUT') from None
        finally:
            stop_child(process)
            process.stdout.close()


def require_running(release: Path, service_uid: int, service_gid: int) -> None:
    raw = invoke([str(SYSTEMCTL), 'show', 'olume-cloud.service', '--no-pager', '--property=LoadState,ActiveState,SubState,MainPID'])
    pairs = [line.split('=', 1) for line in raw.decode('ascii').splitlines()]
    require(all(len(pair) == 2 for pair in pairs), 'UNIT_STATE_INVALID')
    state = unique_object(pairs)
    require(state.keys() == {'LoadState', 'ActiveState', 'SubState', 'MainPID'} and state['LoadState'] == 'loaded'
            and state['ActiveState'] == 'active' and state['SubState'] == 'running'
            and re.fullmatch(r'[1-9][0-9]{0,9}', state['MainPID']), 'SERVICE_MUST_BE_RUNNING')
    proc = Path('/proc') / state['MainPID']
    require((proc / 'cwd').resolve(strict=True) == release and (proc / 'exe').resolve(strict=True) == NODE, 'RUNNING_RELEASE_MISMATCH')
    lines = (proc / 'status').read_text().splitlines()
    uid = next((line.split()[1:] for line in lines if line.startswith('Uid:')), [])
    gid = next((line.split()[1:] for line in lines if line.startswith('Gid:')), [])
    require(uid == [str(service_uid)] * 4 and gid == [str(service_gid)] * 4, 'RUNNING_IDENTITY_MISMATCH')


def preflight(args: list[str]) -> Path:
    require(len(args) == 1 and args[0] in COMMANDS, 'INVALID_COMMAND')
    service = pwd.getpwnam('olume')
    service_gid = grp.getgrnam('olume').gr_gid
    admin = pwd.getpwnam('olume-admin')
    require(sys.platform == 'linux' and sys.flags.isolated and service.pw_uid > 0 and service_gid > 0
            and admin.pw_uid > 0 and admin.pw_uid != service.pw_uid
            and os.getuid() == os.geteuid() == service.pw_uid and os.getgid() == os.getegid() == service_gid,
            'OLUME_IDENTITY_REQUIRED')
    require(os.environ.get('SUDO_USER') == 'olume-admin' and os.environ.get('SUDO_UID') == str(admin.pw_uid), 'ADMIN_CALLER_REQUIRED')
    require(not any(name.startswith(('OLUME_', 'NODE_', 'PYTHON', 'LD_', 'DYLD_')) for name in os.environ), 'ENV_OVERRIDE_FORBIDDEN')
    for filename in (WRAPPER, NODE, SYSTEMCTL):
        trusted_path(filename)
        require(filename.is_file() and os.access(filename, os.X_OK), 'EXECUTABLE_NOT_APPROVED')
    trusted_path(DATA_ROOT.parent)
    for directory in (DATA_ROOT, DATA_ROOT / 'data', DATA):
        info = directory.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == service.pw_uid and info.st_gid == service_gid
                and not info.st_mode & 0o7022, 'DATA_DIRECTORY_NOT_APPROVED')
    require(stat.S_IMODE(DATA.stat().st_mode) == 0o700, 'PRIVATE_MARKET_DIRECTORY_REQUIRED')
    socket_info = (DATA / 'review.sock').lstat()
    require(stat.S_ISSOCK(socket_info.st_mode) and socket_info.st_uid == service.pw_uid and socket_info.st_gid == service_gid
            and stat.S_IMODE(socket_info.st_mode) == 0o600, 'REVIEW_SOCKET_NOT_APPROVED')
    release = approved_release(admin.pw_uid, service_gid)
    require_running(release, service.pw_uid, service_gid)
    return release


def safe_result(raw: bytes, command: str, request: dict[str, object]) -> object:
    result = decode_json(raw)
    if command == 'pending':
        require(isinstance(result, dict) and result.keys() == {'releases', 'nextCursor'}
                and isinstance(result['releases'], list) and len(result['releases']) <= request.get('limit', 10)
                and (result['nextCursor'] is None or valid_uuid(result['nextCursor'])), 'INVALID_MARKET_RESULT')
        for item in result['releases']:
            safe_inspection(item)
        return result
    if command == 'inspect':
        safe_inspection(result)
        require(result['pluginId'] == request['pluginId'] and result['releaseId'] == request['releaseId'], 'INVALID_MARKET_RESULT')
        return result
    if command in ('approve', 'reject'):
        require(isinstance(result, dict) and result.get('releaseId') == request['releaseId']
                and result.get('revision') == request['expectedRelease'] and result.get('reviewStatus') == request['decision'], 'INVALID_MARKET_RESULT')
    else:
        require(result is None, 'INVALID_MARKET_RESULT')
    # 写操作只返回已核验的摘要，不转发意外额外字段或未经验证的原始输出。
    return {'command': command, 'status': 'ok', 'pluginId': request['pluginId']}


def safe_inspection(value: object) -> None:
    fields = {'pluginId', 'releaseId', 'revision', 'submittedAt', 'subject', 'accountId', 'source', 'manifest',
              'displayAuthorSnapshot', 'reviewStatus', 'reason', 'sha256', 'sizeBytes', 'packageFile'}
    require(isinstance(value, dict) and value.keys() == fields and valid_plugin(value['pluginId'])
            and valid_uuid(value['releaseId']) and valid_uuid(value['accountId']) and valid_timestamp(value['submittedAt'])
            and value['source'] in ('manual', 'ai') and value['reviewStatus'] in ('pending', 'approved', 'rejected', 'cancelled')
            and isinstance(value['manifest'], dict) and isinstance(value['displayAuthorSnapshot'], str)
            and reason_valid(value['reason'], False) and isinstance(value['sha256'], str) and SHA256.fullmatch(value['sha256'])
            and type(value['sizeBytes']) is int and 0 < value['sizeBytes'] <= 128 * 1024 * 1024, 'INVALID_MARKET_RESULT')
    validate_revision(value['revision'], value['releaseId'])
    require(value['revision']['sha256'] == value['sha256'], 'INVALID_MARKET_RESULT')
    subject = value['subject']
    require(isinstance(subject, dict) and subject.keys() == {'authority', 'membershipId'}
            and isinstance(subject['authority'], str) and subject['authority'].startswith('https://')
            and isinstance(subject['membershipId'], str) and 0 < len(subject['membershipId']) <= 256, 'INVALID_MARKET_RESULT')
    filename = value['packageFile']
    require(isinstance(filename, str), 'INVALID_MARKET_RESULT')
    package = Path(filename)
    require(
        package.parent == DATA / 'objects' and package.suffix in ('.olume', '.cindy')
        and valid_uuid(package.stem), 'INVALID_MARKET_RESULT'
    )


def run(args: list[str], stdin) -> object:
    release = preflight(args)
    if args[0] == 'pending' and stdin.isatty():
        raw = b'{}'
    else:
        require(not stdin.isatty(), 'PIPE_INPUT_REQUIRED')
        raw = read_bounded(stdin.fileno(), time.monotonic() + TIMEOUT, INPUT_LIMIT)
    request = parse_input(args[0], raw)
    # 人工输入可能耗时，执行前再次核对当前发布、身份与在线服务，不猜测先前状态仍然有效。
    require(preflight(args) == release, 'CURRENT_CHANGED')
    result = invoke([str(NODE), str(CLI), str(DATA), '/dev/stdin'], json.dumps(request, ensure_ascii=True).encode())
    return safe_result(result, args[0], request)


def main(args: list[str]) -> int:
    def interrupted(_number, _frame):
        raise MarketAdminError('MARKET_COMMAND_INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    os.umask(0o077)
    try:
        print(json.dumps(run(args, sys.stdin.buffer), ensure_ascii=True))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, MarketAdminError) else 'MARKET_ADMIN_FAILED'
        print(json.dumps({'status': 'error', 'code': code}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
