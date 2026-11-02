#!/usr/bin/python3 -I
"""固定 olume 身份和已批准 CLI 的 SkillHub 审核入口；适配成熟市场管理边界，不提供任意执行。"""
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
import tempfile
import time
import uuid

WRAPPER = Path('/usr/local/libexec/olume-skillhub-admin')
CLI = Path('/usr/local/libexec/olume-skillhub-admin-cli.mjs')
APPROVAL = Path('/etc/olume-cloud/skillhub-admin-release.json')
ROOT = Path('/opt/olume-cloud')
NODE = Path('/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node')
SYSTEMCTL = Path('/usr/bin/systemctl')
DATA_ROOT = Path('/var/lib/olume-cloud')
DATA = DATA_ROOT / 'data' / 'skillhub'
ENTRY = 'skillhub-review.mjs'
BUNDLE = 'apps/account-service/src/skillhub-review-cli.mjs'
READ_COMMANDS = ('pending', 'inspect', 'pending-visibility', 'inspect-visibility')
WRITE_COMMANDS = ('review', 'review-visibility')
COMMANDS = (*READ_COMMANDS, *WRITE_COMMANDS)
CLEAN_ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
INPUT_LIMIT = 65536
OUTPUT_LIMIT = 4 * 1024 * 1024
TIMEOUT = 10
RELEASE_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}', re.ASCII)
SKILL_SLUG = re.compile(r'[a-z0-9][a-z0-9-]{0,127}', re.ASCII)
VERSION = re.compile(r'(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})', re.ASCII)
SHA256 = re.compile(r'[0-9a-f]{64}', re.ASCII)


class SkillHubAdminError(Exception):
    pass


def require(value: object, code: str) -> None:
    if not value:
        raise SkillHubAdminError(code)


def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = {}
    for key, value in pairs:
        require(key not in result, 'DUPLICATE_JSON_FIELD')
        result[key] = value
    return result


def decode_json(raw: bytes) -> object:
    def invalid_constant(_value: str) -> None:
        raise SkillHubAdminError('INVALID_JSON')
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object, parse_constant=invalid_constant)
    except (ValueError, UnicodeError, RecursionError):
        raise SkillHubAdminError('INVALID_JSON') from None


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


def integer(value: object, maximum: int = 2 ** 53 - 1) -> bool:
    return type(value) is int and 0 <= value <= maximum


def text_valid(value: object, maximum: int, nonempty: bool = False) -> bool:
    if not isinstance(value, str) or (nonempty and not value.strip()):
        return False
    try:
        return len(value.encode('utf-16-le')) // 2 <= maximum
    except UnicodeError:
        return False


def parse_input(command: str, raw: bytes) -> dict[str, object]:
    require(command in COMMANDS and len(raw) <= INPUT_LIMIT, 'INVALID_COMMAND')
    pending = command in ('pending', 'pending-visibility')
    value = decode_json(raw or (b'{}' if pending else b''))
    require(isinstance(value, dict), 'INVALID_SKILLHUB_INPUT')
    if pending:
        require(value.keys() <= {'after', 'limit'}, 'INVALID_SKILLHUB_INPUT')
        require('after' not in value or valid_uuid(value['after']), 'INVALID_SKILLHUB_INPUT')
        require('limit' not in value or (integer(value['limit'], 50) and value['limit'] > 0), 'INVALID_SKILLHUB_INPUT')
        return {'action': command, **value}
    identity = 'requestId' if command.endswith('-visibility') else 'releaseId'
    required = {identity}
    optional = {'fileOffset', 'fileLimit'} if command == 'inspect' else set()
    if command in WRITE_COMMANDS:
        required.update(('expectedRevision', 'decision', 'reason'))
    require(required <= value.keys() <= required | optional and valid_uuid(value[identity]), 'INVALID_SKILLHUB_INPUT')
    if command == 'inspect':
        require('fileOffset' not in value or integer(value['fileOffset']), 'INVALID_SKILLHUB_INPUT')
        require('fileLimit' not in value or (integer(value['fileLimit'], 100) and value['fileLimit'] > 0), 'INVALID_SKILLHUB_INPUT')
    if command in WRITE_COMMANDS:
        decisions = ('approved', 'rejected', 'revoked') if command == 'review' else ('approved', 'rejected')
        require(integer(value['expectedRevision']) and value['decision'] in decisions, 'INVALID_SKILLHUB_INPUT')
        require(text_valid(value['reason'], 4096, True), 'INVALID_REASON')
        return {'action': command, **value, 'actor': 'olume-admin'}
    return {'action': command, **value}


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
        require(remaining > 0, 'SKILLHUB_COMMAND_TIMEOUT')
        readable, _, _ = select.select([fd], [], [], remaining)
        require(readable, 'SKILLHUB_COMMAND_TIMEOUT')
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
            require(status == 0, 'SKILLHUB_COMMAND_FAILED')
            return raw
        except subprocess.TimeoutExpired:
            raise SkillHubAdminError('SKILLHUB_COMMAND_TIMEOUT') from None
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
    require(stat.S_IMODE(DATA.stat().st_mode) == 0o700, 'PRIVATE_SKILLHUB_DIRECTORY_REQUIRED')
    socket_info = (DATA / 'review.sock').lstat()
    require(stat.S_ISSOCK(socket_info.st_mode) and socket_info.st_uid == service.pw_uid and socket_info.st_gid == service_gid
            and stat.S_IMODE(socket_info.st_mode) == 0o600, 'REVIEW_SOCKET_NOT_APPROVED')
    release = approved_release(admin.pw_uid, service_gid)
    require_running(release, service.pw_uid, service_gid)
    return release


def fields(value: object, names: str) -> None:
    require(isinstance(value, dict) and value.keys() == set(names.split()), 'INVALID_SKILLHUB_RESULT')


def digest_valid(value: object) -> bool:
    return isinstance(value, str) and SHA256.fullmatch(value) is not None


def slug_valid(value: object) -> bool:
    return isinstance(value, str) and SKILL_SLUG.fullmatch(value) is not None


def version_valid(value: object) -> bool:
    return isinstance(value, str) and VERSION.fullmatch(value) is not None


def presentation(value: object) -> None:
    fields(value, 'displayName summary description')
    require(text_valid(value['displayName'], 256) and text_valid(value['summary'], 4096)
            and text_valid(value['description'], 65536), 'INVALID_SKILLHUB_RESULT')


def package_metadata(value: object, limit: int) -> None:
    fields(value, 'zipSha256 folderHash sizeBytes expandedBytes files')
    require(digest_valid(value['zipSha256']) and digest_valid(value['folderHash'])
            and integer(value['sizeBytes'], 200 * 1024 ** 2) and value['sizeBytes'] > 0
            and integer(value['expandedBytes'], 500 * 1024 ** 2) and value['expandedBytes'] > 0
            and isinstance(value['files'], list) and len(value['files']) <= limit, 'INVALID_SKILLHUB_RESULT')
    for item in value['files']:
        fields(item, 'path sizeBytes sha256')
        require(text_valid(item['path'], 1024, True) and integer(item['sizeBytes']) and digest_valid(item['sha256']), 'INVALID_SKILLHUB_RESULT')


def inspection(value: object, request: dict[str, object]) -> None:
    fields(value, 'revision publication release totalFiles nextFileOffset')
    require(integer(value['revision']) and integer(value['totalFiles'], 10000) and value['totalFiles'] > 0
            and (value['nextFileOffset'] is None or integer(value['nextFileOffset'], value['totalFiles'])), 'INVALID_SKILLHUB_RESULT')
    public = value['publication']
    fields(public, 'visibility requestedVisibility deletedAt unpublishedAt marketReleaseId')
    require(public['visibility'] in ('private', 'public') and public['requestedVisibility'] in (None, 'public')
            and all(public[name] is None or integer(public[name]) for name in ('deletedAt', 'unpublishedAt'))
            and (public['marketReleaseId'] is None or valid_uuid(public['marketReleaseId'])), 'INVALID_SKILLHUB_RESULT')
    release = value['release']
    fields(release, 'id uploadId slug ownerId membershipId version package status displayName presentation changelog createdAt decidedAt reason')
    require(release['id'] == request['releaseId'] and valid_uuid(release['uploadId']) and slug_valid(release['slug'])
            and all(text_valid(release[name], 256, True) for name in ('ownerId', 'membershipId'))
            and version_valid(release['version']) and release['status'] in ('pending', 'approved', 'rejected', 'revoked')
            and text_valid(release['displayName'], 100) and text_valid(release['changelog'], 16384)
            and integer(release['createdAt']) and (release['decidedAt'] is None or integer(release['decidedAt']))
            and (release['reason'] is None or text_valid(release['reason'], 4096)), 'INVALID_SKILLHUB_RESULT')
    presentation(release['presentation'])
    package_metadata(release['package'], request.get('fileLimit', 100))


def visibility_inspection(value: object, request: dict[str, object]) -> None:
    fields(value, 'revision request release')
    require(integer(value['revision']), 'INVALID_SKILLHUB_RESULT')
    item = value['request']
    fields(item, 'id slug releaseId ownerId membershipId presentation status createdAt decidedAt decisionActor reason')
    require(item['id'] == request['requestId'] and slug_valid(item['slug']) and valid_uuid(item['releaseId'])
            and all(text_valid(item[name], 256, True) for name in ('ownerId', 'membershipId'))
            and item['status'] in ('pending', 'approved', 'rejected', 'cancelled') and integer(item['createdAt'])
            and (item['decidedAt'] is None or integer(item['decidedAt']))
            and (item['decisionActor'] is None or text_valid(item['decisionActor'], 256))
            and (item['reason'] is None or text_valid(item['reason'], 4096)), 'INVALID_SKILLHUB_RESULT')
    presentation(item['presentation'])
    release = value['release']
    fields(release, 'id version status zipSha256 sizeBytes')
    require(release['id'] == item['releaseId'] and version_valid(release['version'])
            and release['status'] in ('pending', 'approved', 'rejected', 'revoked') and digest_valid(release['zipSha256'])
            and integer(release['sizeBytes'], 200 * 1024 ** 2) and release['sizeBytes'] > 0, 'INVALID_SKILLHUB_RESULT')


def safe_result(raw: bytes, command: str, request: dict[str, object]) -> object:
    result = decode_json(raw)
    if command in ('pending', 'pending-visibility'):
        fields(result, 'revision items nextCursor' + (' pendingVisibilityCount' if command == 'pending' else ''))
        require(integer(result['revision']) and isinstance(result['items'], list)
                and len(result['items']) <= request.get('limit', 20)
                and (result['nextCursor'] is None or valid_uuid(result['nextCursor'])), 'INVALID_SKILLHUB_RESULT')
        if command == 'pending':
            require(integer(result['pendingVisibilityCount']), 'INVALID_SKILLHUB_RESULT')
        for item in result['items']:
            if command == 'pending':
                fields(item, 'releaseId slug version membershipId displayName createdAt zipSha256 sizeBytes')
                require(version_valid(item['version']) and text_valid(item['membershipId'], 256, True)
                        and text_valid(item['displayName'], 256) and digest_valid(item['zipSha256'])
                        and integer(item['sizeBytes'], 200 * 1024 ** 2) and item['sizeBytes'] > 0, 'INVALID_SKILLHUB_RESULT')
            else:
                fields(item, 'requestId slug releaseId createdAt')
                require(valid_uuid(item['requestId']), 'INVALID_SKILLHUB_RESULT')
            require(valid_uuid(item['releaseId']) and slug_valid(item['slug']) and integer(item['createdAt']), 'INVALID_SKILLHUB_RESULT')
        return result
    if command == 'inspect':
        inspection(result, request)
        return result
    if command == 'inspect-visibility':
        visibility_inspection(result, request)
        return result
    require(isinstance(result, dict) and slug_valid(result.get('slug')), 'INVALID_SKILLHUB_RESULT')
    identity = 'releaseId' if command == 'review' else 'requestId'
    if command == 'review':
        require(result.get('releaseId') == request['releaseId'] and version_valid(result.get('version'))
                and result.get('status') == request['decision'], 'INVALID_SKILLHUB_RESULT')
    else:
        require(result.get('reviewStatus') == request['decision']
                and result.get('visibility') in ('private', 'public'), 'INVALID_SKILLHUB_RESULT')
    # 写入仅输出已核验摘要，丢弃任何意外额外字段；不自动重复审核。
    return {'command': command, 'status': 'ok', identity: request[identity], 'slug': result['slug'], 'decision': request['decision']}


def run(args: list[str], stdin) -> object:
    release = preflight(args)
    if args[0] in ('pending', 'pending-visibility') and stdin.isatty():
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
        raise SkillHubAdminError('SKILLHUB_COMMAND_INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    os.umask(0o077)
    try:
        print(json.dumps(run(args, sys.stdin.buffer), ensure_ascii=True))
        return 0
    except Exception as error:
        code = str(error) if isinstance(error, SkillHubAdminError) else 'SKILLHUB_ADMIN_FAILED'
        print(json.dumps({'status': 'error', 'code': code}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
