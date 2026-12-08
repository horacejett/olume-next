#!/usr/bin/python3 -I
"""固定入口，先停写两卷合成一致快照，后以账户身份加密核验。"""

from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
from hashlib import sha256
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import time

SELF = Path('/usr/local/libexec/olume-split-backup')
NODE = '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node'
CLOUD = Path('/opt/olume-cloud')
BOT = Path('/opt/olume-bot')
BOT_STAGES = Path('/root')
TOOLS = CLOUD / 'split-backup-tools'
ACCOUNT_DATA = Path('/var/lib/olume-cloud/data')
BOT_DATA = Path('/var/lib/olume-bot/companions')
CONFIG = Path('/etc/olume-cloud/cloud.env')
KEY = Path('/etc/olume-cloud/cold-backup.key')
BACKUPS = Path('/var/backups/olume-cloud/encrypted')
STAGING = BACKUPS.parent / 'split-staging'
RECEIPT = STAGING / 'pending.json'
LOCK = Path('/run/olume-admin.lock')
UNITS = ('olume-cloud.service', 'olume-bot.service')
MIN_FREE_BYTES = 256 * 1024 * 1024
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
RELEASE_ID = re.compile(r'[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{8,40}')
DIGEST = re.compile(r'[0-9a-f]{64}')
BOT_STAGE_TYPES = {
    'transition': ('olume-bot-sqlite-', 'install-bot-sqlite.py'),
    'release': ('olume-bot-release-', 'switch-bot-sqlite-release.py'),
}
BOT_REQUIRED_FILES = {
    'worker/start-bot-worker.py', 'worker/bot-worker.mjs', 'worker/bot-storage.mjs',
    'worker/apps/account-service/src/bot-worker-server.mjs',
    'worker/apps/account-service/src/bot-storage-cli.mjs', 'worker/LICENSE', 'worker/NOTICE',
}
BOT_PLAN_FIELDS = {
    'schemaVersion', 'release', 'previous', 'previousManifest',
    'previousInstaller', 'releaseManifest', 'files',
}
SNAPSHOT_ID = re.compile(r'snapshot-[0-9a-f]{32}')
EPHEMERAL = re.compile(r'account-login-flow(?:\.retired-[a-f0-9-]{36})?')
TRANSIENT = {'service.lock', 'plugin-market/.writer.lock', 'plugin-market/review.sock',
             'skillhub/.writer.lock', 'skillhub/review.sock', 'companions/.writer.lock',
             'companions/objects/.writer.lock'}
STALE_BOT_JSON = {'companions/state.json', 'companions/objects/state.json'}


def require(condition, code):
    if not condition:
        raise ValueError(code)


def trusted(path, owners=(0,)):
    for entry in (*reversed(path.parents), path):
        info = entry.lstat()
        require(info.st_uid in owners and not info.st_mode & 0o7022 and
                not stat.S_ISLNK(info.st_mode), 'PATH_UNTRUSTED')


def regular(path, maximum=1024 * 1024, owners=(0,)):
    trusted(path, owners)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK), 'rb') as file:
        before = os.fstat(file.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_uid in owners and before.st_nlink == 1 and
                before.st_size <= maximum, 'FILE_UNAPPROVED')
        raw = file.read(maximum + 1)
        after = os.fstat(file.fileno())
        require(len(raw) == before.st_size and before.st_ctime_ns == after.st_ctime_ns, 'FILE_CHANGED')
        return raw


def private_file(filename, owner, group, modes):
    trusted(filename.parent)
    info = filename.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == owner and
            info.st_gid == group and stat.S_IMODE(info.st_mode) in modes, 'PRIVATE_FILE_UNAPPROVED')


def command(args, timeout=60):
    with subprocess.Popen(args, cwd='/', stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=ENV, start_new_session=True) as process:
        try:
            raw, _ = process.communicate(timeout=timeout)
        except BaseException:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)
            process.communicate(timeout=5)
            raise
        require(process.returncode == 0 and len(raw) <= 8192, 'COMMAND_FAILED:' + Path(args[0]).name)
        return raw


def systemctl(*args):
    return command(['/usr/bin/systemctl', *args])


def service(unit):
    props = 'User,MainPID,ControlPID,ActiveState,Job,FragmentPath,DropInPaths'
    rows = systemctl('show', '--all', '-p', props, unit).decode().splitlines()
    return dict(row.split('=', 1) for row in rows)


def assert_services(mode):
    for unit, name in zip(UNITS, ('olume', 'olume-bot')):
        state = service(unit)
        require(state.get('User') == name and state.get('FragmentPath') == '/etc/systemd/system/' + unit and
                state.get('DropInPaths') == '' and state.get('ControlPID') == '0' and
                state.get('Job') in ('', '0'), 'UNIT_UNAPPROVED:' + unit)
        pid = int(state['MainPID'])
        if mode == 'active':
            require(state.get('ActiveState') == 'active' and pid > 1, 'UNIT_NOT_ACTIVE:' + unit)
        else:
            require(state.get('ActiveState') in ('inactive', 'failed') and pid == 0, 'UNIT_STILL_WRITING:' + unit)
            check = subprocess.run(['/usr/bin/pgrep', '-u', name], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, env=ENV, timeout=5, check=False)
            require(check.returncode == 1, 'SERVICE_USER_STILL_ACTIVE:' + unit)


def probe(port, route, status):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=1)
    try:
        conn.request('GET', route)
        return conn.getresponse().status == status
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def ready():
    deadline = time.monotonic() + 20
    endpoints = ((8787, '/api/auth/providers', 200), (8793, '/readyz', 200),
                 (8789, '/internal/model-authorize', 401), (8790, '/healthz', 200))
    while not all(probe(*endpoint) for endpoint in endpoints):
        require(time.monotonic() < deadline, 'RESTORED_SERVICES_NOT_READY')
        time.sleep(0.25)
    assert_services('active')


def verify_pointer(root, name, publisher=0):
    trusted(root)
    result = root / 'releases' / name
    current = root / 'current'
    require(current.is_symlink() and current.lstat().st_uid == 0 and
            current.resolve(strict=True) == result and result.resolve(strict=True) == result, 'CURRENT_RELEASE_CHANGED')
    trusted(result, (0, publisher))
    return result


def verify_cloud_manifest(root, name, digest, files, owners=(0,)):
    raw = regular(root / 'release.json', owners=owners)
    require(sha256(raw).hexdigest() == digest, 'CLOUD_MANIFEST_CHANGED')
    manifest = json.loads(raw)
    version, commit = name.split('-', 1)
    require(manifest.get('name') == 'olume-cloud' and manifest.get('nodeMajor') == 22 and
            manifest.get('version') == version and str(manifest.get('sourceCommit')).startswith(commit) and
            manifest.get('sourceDirty') is False, 'CLOUD_MANIFEST_INVALID')
    for filename in files:
        require(sha256(regular(root / filename, 64 * 1024 * 1024, owners)).hexdigest() ==
                manifest['files'].get(filename), 'CLOUD_RELEASE_FILE_CHANGED')


def bot_stage(kind, release):
    require(kind in BOT_STAGE_TYPES and isinstance(release, str) and RELEASE_ID.fullmatch(release),
            'BOT_STAGE_INVALID')
    prefix, installer = BOT_STAGE_TYPES[kind]
    return BOT_STAGES / (prefix + release), installer


def bot_manifest(kind, release, digest, installer_digest=None):
    stage, installer = bot_stage(kind, release)
    raw = regular(stage / 'artifact.json')
    require(isinstance(digest, str) and DIGEST.fullmatch(digest) and sha256(raw).hexdigest() == digest,
            'BOT_MANIFEST_CHANGED')
    if installer_digest is not None:
        require(isinstance(installer_digest, str) and DIGEST.fullmatch(installer_digest) and
                sha256(regular(stage / installer)).hexdigest() == installer_digest, 'BOT_INSTALLER_CHANGED')
    plan = json.loads(raw)
    fields = BOT_PLAN_FIELDS if kind == 'transition' else BOT_PLAN_FIELDS | {'previousType', 'sqliteBaseline'}
    require(isinstance(plan, dict) and set(plan) == fields and type(plan['schemaVersion']) is int and
            plan['schemaVersion'] == 1 and
            plan['release'] == release and isinstance(plan['previous'], str) and
            RELEASE_ID.fullmatch(plan['previous']) and plan['previous'] != release and
            all(isinstance(plan[key], str) and DIGEST.fullmatch(plan[key])
                for key in ('previousManifest', 'previousInstaller', 'releaseManifest')) and
            isinstance(plan['files'], dict) and BOT_REQUIRED_FILES <= plan['files'].keys(), 'BOT_MANIFEST_INVALID')
    if kind == 'release':
        require(isinstance(plan['previousType'], str) and plan['previousType'] in BOT_STAGE_TYPES,
                'BOT_PREVIOUS_STAGE_INVALID')
    return plan


def verify_bot_anchor(plan):
    anchor = plan['sqliteBaseline']
    require(isinstance(anchor, dict) and set(anchor) == {'release', 'manifest', 'installer'},
            'BOT_SQLITE_ANCHOR_INVALID')
    kind = plan['previousType']
    bot_manifest('transition', anchor['release'], anchor['manifest'], anchor['installer'])
    if kind == 'transition':
        require(anchor == {'release': plan['previous'], 'manifest': plan['previousManifest'],
                           'installer': plan['previousInstaller']}, 'BOT_SQLITE_ANCHOR_MISMATCH')
    else:
        prior = bot_manifest(kind, plan['previous'], plan['previousManifest'], plan['previousInstaller'])
        require(prior['sqliteBaseline'] == anchor, 'BOT_SQLITE_ANCHOR_MISMATCH')


def verify_bot_manifest(bot, bot_id, bot_digest):
    kinds = [kind for kind in BOT_STAGE_TYPES if os.path.lexists(bot_stage(kind, bot_id)[0])]
    require(len(kinds) == 1, 'BOT_STAGE_MISSING_OR_AMBIGUOUS')
    kind = kinds[0]
    plan = bot_manifest(kind, bot_id, bot_digest)
    if kind == 'release':
        verify_bot_anchor(plan)
    paths = {}
    for name, digest in plan['files'].items():
        relative = Path(name)
        require((name in BOT_REQUIRED_FILES or name.startswith('worker/licenses/')) and
                relative.as_posix() == name and '..' not in relative.parts and
                isinstance(digest, str) and DIGEST.fullmatch(digest), 'BOT_RELEASE_PATH_INVALID')
        paths[Path(*relative.parts[1:])] = digest
    actual = {entry.relative_to(bot) for entry in bot.rglob('*')
              if entry.is_symlink() or not entry.is_dir()}
    require(actual == set(paths), 'BOT_RELEASE_LAYOUT_CHANGED')
    for name, digest in paths.items():
        require(sha256(regular(bot / name, 64 * 1024 * 1024)).hexdigest() == digest, 'BOT_RELEASE_FILE_CHANGED')


def verify_releases(account_id, account_digest, bot_id, bot_digest, tool_id, tool_digest):
    require(all(RELEASE_ID.fullmatch(name) for name in (account_id, bot_id, tool_id)) and
            all(DIGEST.fullmatch(digest) for digest in (account_digest, bot_digest, tool_digest)),
            'RELEASE_ID_OR_DIGEST_INVALID')
    publisher = pwd.getpwnam('olume-admin').pw_uid
    account = verify_pointer(CLOUD, account_id, publisher)
    verify_cloud_manifest(account, account_id, account_digest,
                          ('start.mjs', 'apps/account-service/src/cloud-server.mjs', 'operations.mjs', 'identity-keys.mjs'),
                          (0, publisher))
    tool = TOOLS / tool_id
    verify_cloud_manifest(tool, tool_id, tool_digest, ('full-backup.mjs',))
    bot = verify_pointer(BOT, bot_id)
    verify_bot_manifest(bot, bot_id, bot_digest)
    return account, tool / 'full-backup.mjs'


@contextmanager
def operation_lock():
    trusted(LOCK.parent)
    fd = os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC)
    with os.fdopen(fd, 'r') as lock:
        info = os.fstat(lock.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and
                stat.S_IMODE(info.st_mode) == 0o600, 'LIFECYCLE_LOCK_UNTRUSTED')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def sync_staging():
    fd = os.open(STAGING, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save_receipt(ids, name):
    temporary = RECEIPT.with_name('.pending-' + secrets.token_hex(16))
    try:
        with temporary.open('x', encoding='utf-8') as file:
            json.dump({'releases': ids, 'snapshot': name}, file)
            file.flush()
            os.fsync(file.fileno())
        os.rename(temporary, RECEIPT)
        sync_staging()
    finally:
        temporary.unlink(missing_ok=True)


def load_receipt(ids):
    receipt = json.loads(regular(RECEIPT, 2048))
    name = receipt.get('snapshot', '')
    require(receipt.get('releases') == ids and SNAPSHOT_ID.fullmatch(name), 'RECEIPT_MISMATCH')
    return STAGING / name


def clear_receipt(snapshot):
    if snapshot.exists():
        shutil.rmtree(snapshot)
    RECEIPT.unlink()
    sync_staging()


def capture_volume(source, destination, uid, target, deadline, *, companions=False):
    """只复制已停写的账户或 BOT 卷，按合并归档的规范放置。"""
    root = source.lstat()
    require(source.resolve(strict=True) == source and stat.S_ISDIR(root.st_mode) and
            root.st_uid == uid and not root.st_mode & 0o077,
            'SOURCE_DIRECTORY_UNAPPROVED')
    total = 0

    def exclude(directory, children):
        require(time.monotonic() < deadline, 'SNAPSHOT_DEADLINE')
        prefix = directory.relative_to(source)
        ignored = []
        for child in children:
            path = directory / child
            relative = prefix / child
            logical = Path('companions') / relative if companions else relative
            name = logical.as_posix()
            if (name in TRANSIENT or (companions and name in STALE_BOT_JSON)
                    or (not companions and prefix == Path('.') and EPHEMERAL.fullmatch(child))):
                ignored.append(child)
                continue
            info = path.lstat()
            require(info.st_dev == root.st_dev and info.st_uid in (0, uid) and
                    (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
                    and not info.st_mode & 0o7022, 'SOURCE_ENTRY_UNAPPROVED')
        return ignored

    def copy_regular(source_file, output_file):
        nonlocal total
        size = os.lstat(source_file).st_size
        require(shutil.disk_usage(Path(output_file).parent).free >= size + MIN_FREE_BYTES, 'BACKUP_FREE_SPACE_TOO_LOW')
        remaining = deadline - time.monotonic()
        require(remaining > 0, 'SNAPSHOT_DEADLINE')
        command(['/usr/bin/cp', '--reflink=auto', '--', source_file, output_file], timeout=remaining)
        os.chmod(output_file, 0o600)
        os.chown(output_file, target.pw_uid, target.pw_gid)
        total += size

    shutil.copytree(source, destination, symlinks=True, copy_function=copy_regular,
                    ignore=lambda path, children: exclude(Path(path), children))
    for directory, _, _ in os.walk(destination):
        os.chmod(directory, 0o700)
        os.chown(directory, target.pw_uid, target.pw_gid)
    return total


def snapshot_writers(snapshot, account, bot):
    # 先要求旧进程已干净退出，再读取任何卷文件。
    try:
        systemctl('stop', *reversed(UNITS))
        assert_services('stopped')
        require(not os.path.lexists(ACCOUNT_DATA / 'companions'), 'BOT_VOLUME_NOT_SPLIT')
        for base in (BOT_DATA, BOT_DATA / 'objects'):
            require(base.resolve(strict=True) == base, 'SQLITE_DIRECTORY_UNAPPROVED')
            info = (base / 'state.sqlite').lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_uid == bot.pw_uid and info.st_nlink == 1
                    and not info.st_mode & 0o077 and info.st_size > 0, 'SQLITE_REQUIRED')
            for suffix in ('-wal', '-shm', '-journal'):
                require(not os.path.lexists(base / ('state.sqlite' + suffix)), 'SQLITE_NOT_COLD')
        deadline = time.monotonic() + 45
        account_bytes = capture_volume(ACCOUNT_DATA, snapshot, account.pw_uid, account, deadline)
        bot_bytes = capture_volume(BOT_DATA, snapshot / 'companions', bot.pw_uid, account, deadline, companions=True)
        return account_bytes + bot_bytes
    finally:
        systemctl('start', *UNITS)
        ready()


def encrypt_snapshot(release, tool, snapshot):
    now = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ-')
    output = BACKUPS / ('split-cold-' + now + secrets.token_hex(16))
    worker = ['/usr/sbin/runuser', '-u', 'olume', '--', NODE, str(tool)]
    create = json.loads(command([*worker, 'create', '--release', str(release), '--config', str(CONFIG),
                                 '--key-file', str(KEY), '--output', str(output),
                                 '--snapshot-data', str(snapshot)], timeout=3600))
    verify = json.loads(command([*worker, 'verify', '--backup', str(output),
                                 '--key-file', str(KEY)], timeout=3600))
    counts = {field: create.get(field) for field in ('files', 'bytes')}
    require(create.get('status') == verify.get('status') == 'ok' and
            create.get('operation') == 'create' and verify.get('operation') == 'verify' and
            all(type(value) is int and value > 0 and value == verify.get(field)
                for field, value in counts.items()), 'BACKUP_VERIFICATION_FAILED')
    return {'status': 'ok', 'backupId': output.name, 'verified': True, **counts}


def main(args):
    require(sys.platform == 'linux' and sys.flags.isolated and os.getuid() == os.geteuid() == 0
            and Path(__file__).absolute() == SELF and len(args) == 7 and args[0] in ('create', 'resume'),
            'USAGE_DISALLOWED')
    trusted(SELF)
    trusted(Path(NODE))
    account = pwd.getpwnam('olume')
    bot = pwd.getpwnam('olume-bot')
    require(account.pw_uid > 0 and bot.pw_uid > 0 and account.pw_uid != bot.pw_uid, 'SERVICE_IDENTITIES_UNAPPROVED')
    os.umask(0o077)
    trusted(BACKUPS.parent)
    private_file(CONFIG, 0, account.pw_gid, (0o640,))
    private_file(KEY, account.pw_uid, account.pw_gid, (0o400, 0o600))
    try:
        STAGING.mkdir(mode=0o700)
        STAGING.chmod(0o711)
    except FileExistsError:
        pass
    trusted(STAGING)
    require(stat.S_IMODE(STAGING.lstat().st_mode) == 0o711, 'STAGING_UNAPPROVED')
    with operation_lock():
        release, tool = verify_releases(*args[1:])
        if args[0] == 'resume':
            snapshot = load_receipt(args[1:])
            systemctl('start', *UNITS)
            ready()
            clear_receipt(snapshot)
            return {'status': 'ok', 'operation': 'resume'}
        ready()
        backup = BACKUPS.lstat()
        require(stat.S_ISDIR(backup.st_mode) and backup.st_uid == account.pw_uid and backup.st_gid == account.pw_gid and
                stat.S_IMODE(backup.st_mode) == 0o700, 'BACKUP_DIRECTORY_UNAPPROVED')
        require(not os.path.lexists(RECEIPT), 'RESUME_PREVIOUS_BACKUP_FIRST')
        name = 'snapshot-' + secrets.token_hex(16)
        snapshot = STAGING / name
        save_receipt(args[1:], name)
        try:
            snapshot_bytes = snapshot_writers(snapshot, account, bot)
            # 加密对象多出文件头和清单，在线服务预留独立磁盘空间。
            padding = max(snapshot_bytes // 10, 32 * 1024 * 1024)
            require(shutil.disk_usage(BACKUPS).free >= snapshot_bytes + padding + MIN_FREE_BYTES,
                    'BACKUP_FREE_SPACE_TOO_LOW')
            return encrypt_snapshot(release, tool, snapshot)
        finally:
            # 启动失败保留恢复记录，明确地重新启动两端后清理半成品。
            ready()
            clear_receipt(snapshot)


if __name__ == '__main__':
    def interrupted(_signum, _frame):
        raise InterruptedError
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        print(json.dumps(main(sys.argv[1:])))
    except (LookupError, OSError, ValueError, subprocess.SubprocessError) as error:
        reason = str(error)
        print(json.dumps({'status': 'error', 'code': reason if re.fullmatch(r'[A-Z_:a-z0-9.-]+', reason)
                          else 'SPLIT_BACKUP_FAILED'}), file=sys.stderr)
        sys.exit(1)
