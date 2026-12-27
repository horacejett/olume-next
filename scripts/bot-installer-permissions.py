#!/usr/bin/python3 -I
"""仅在一次性 Linux 私有挂载和回环网络验证安装器、账户试恢复权限及失效锁。"""
from hashlib import sha256
import json
import os
from pathlib import Path
import pwd
import runpy
import shutil
import socket
import subprocess
import sys
from types import SimpleNamespace

HERE = Path(__file__).resolve().parents[1] / 'deploy/alicloud'
ROOT = Path('/root')
RUN = Path('/run')
READER = Path.cwd().stat().st_uid
NODE = '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node'


def require(condition, code):
    if not condition:
        raise ValueError(code)


def load(file):
    return SimpleNamespace(**runpy.run_path(str(file)))


def safety():
    require(sys.platform == 'linux' and sys.flags.isolated and os.geteuid() == os.getuid() == 0 and
            len(sys.argv) == 1 and socket.if_nameindex() == [(1, 'lo')], 'ISOLATION_REQUIRED')
    mounts = [line.split() for line in Path('/proc/self/mountinfo').read_text().splitlines()]
    for folder in (ROOT, RUN):
        require(any(row[4] == str(folder) and row[-3:-1] == ['tmpfs', 'olume-synthetic'] for row in mounts)
                and not any(folder.iterdir()), 'EMPTY_PRIVATE_MOUNTS_REQUIRED')
    require(Path.cwd().name.startswith('olume-cli.') and Path.cwd().parent == Path('/tmp'), 'PRIVATE_WORKSPACE_REQUIRED')
    require(READER > 0 and pwd.getpwuid(READER).pw_uid == READER, 'ORDINARY_TEST_USER_REQUIRED')
    try:
        pwd.getpwuid(60422)
    except KeyError:
        return
    raise ValueError('SYNTHETIC_UID_IN_USE')


def release(prefix, pin):
    path = Path.cwd() / ('release-' + prefix)
    require(sha256((path / 'release.json').read_bytes()).hexdigest() == pin, 'RELEASE_CHANGED')
    return path


def stage(account, old, new):
    prepare = load(HERE / 'prepare-bot-worker-install.py')
    site = load(HERE / 'bot-handoff-site.py')
    original = site.baseline().replace(site.INCLUDE, '')
    nginx = ROOT / 'start.conf'
    anchor = '    # OLUME BOT 协作入口'
    nginx.write_text(original[:original.index(anchor)] + original[original.index('    location / {\n'):])
    unit = ROOT / 'account.service'
    unit.write_text((HERE / 'olume-cloud.service').read_text().replace(
        '[Service]\n', '[Service]\nEnvironmentFile=/etc/olume-cloud/model-bridge.env\n'))
    split = ROOT / 'olume-bot-0.1.49-66dd629d'
    transition = ROOT / 'olume-bot-sqlite-0.1.49-f787524ba'
    prior = ROOT / 'olume-bot-release-0.1.49-66dd629d0'
    target = ROOT / 'olume-bot-release-0.1.55-4cbdccb18'
    prepare.build_candidate(old, '0.1.49-75d9fe63', account / 'release.json', nginx, unit, split,
                            release_id='0.1.49-66dd629d')
    anchor = release('f787524baf', '8dac7f511dc6911d6e32299151d47e6e182a4fef2e7067d7e59a97e37e3fdd6e')
    prepare.build_sqlite_transition(anchor, split, transition)
    installed = prepare.build_sqlite_release(old, transition, prior)
    # 固定历史发行模板。先重建台账中的真实脚本摘要，再用本次合成拆分清单生成前置材料。
    template = Path('legacy-switch.template').read_bytes()
    require(sha256(template).hexdigest() == 'd1240e297008a87730271b1d69d1e8bb9a4a9462e5a8ea03501b72d5bd80e153',
            'LEGACY_INSTALLER_CHANGED')
    template = template.replace(b'@RELEASE@', installed['release'].encode())
    original = template.replace(b'@ARTIFACT_SHA@', b'e5b7d225749bac1320ee77525b45d4fad2922576fdeeaefb454215e90f597a75')
    require(sha256(original).hexdigest() == '1bcf81c83f8033e80055519d10b1f5f5bf5c70fc3a029d63e7b74eda21036c04',
            'LEGACY_RECORD_CHANGED')
    (prior / 'switch-bot-sqlite-release.py').write_bytes(
        template.replace(b'@ARTIFACT_SHA@', installed['artifactSha256'].encode()))
    result = prepare.build_sqlite_release(new, prior, target)
    script = target / 'switch-bot-sqlite-release.py'
    require(sha256(script.read_bytes()).hexdigest() == result['installerSha256'], 'GENERATED_CLI_CHANGED')
    cli = load(script)
    plan, sqlite, ops, directory, baseline = cli.plan_and_operations()
    require(ops.verify(directory)['files']['nginx.bot.conf'] == site.SPLIT_HASH, 'WRONG_SITE')
    require(plan['previousType'] == 'release' and plan['sqliteBaseline']['release'] == '0.1.49-f787524ba',
            'SQLITE_ANCHOR_LOST')
    cli.verified_files(target, plan)
    cli.verified_files(prior, baseline)
    backup = cli.module('olume-split-backup.py')
    releases = RUN / 'releases'
    releases.mkdir()
    # 在私有 tmpfs 中调用生成器原来的落盘程序，验证两版最小 worker 的实际读取权限。
    for directory, metadata, digest in ((prior, baseline, plan['previousManifest']),
                                        (target, plan, result['artifactSha256'])):
        cli.stage_release.__globals__.update(STAGE=directory, RELEASES=releases, RELEASE=metadata['release'])
        cli.stage_release(metadata, ops)
        backup.verify_bot_manifest(releases / metadata['release'], metadata['release'], digest)
    lock = RUN / 'olume-admin.lock'
    lock.touch(mode=0o600)

    def refused(reason):
        process = subprocess.run(['/usr/bin/python3', '-IB', script, 'check-apply'], capture_output=True,
                                 env={'PATH': '/usr/bin:/bin'}, timeout=8)
        require(process.returncode == 1 and not process.stdout and
                json.loads(process.stderr)['reason'] == reason, 'EXPECTED_INSTALLER_REJECTION:' + reason)

    with cli.module('bot-release-guard.py').lifecycle_lock(lock, 0):
        refused('SAFE_BOT_SWITCH_FAILED')
    lock.chmod(0o640)
    refused('LIFECYCLE_LOCK_CHANGED')
    lock.chmod(0o600)
    prior.chmod(0o770)
    refused('PATH_UNTRUSTED')
    prior.chmod(0o700)
    (prior / 'artifact.json').write_text('{}')
    refused('PRIOR_ARTIFACT_CHANGED')
    return cli


def check_reader(cli, account, new):
    public = RUN / 'packages'
    public.mkdir()
    for release in (account, new):
        folder = shutil.copytree(release, public / release.name, symlinks=True)
        for file in [folder, *folder.rglob('*')]:
            require(not file.is_symlink(), 'UNTRUSTED_PUBLIC_INPUT')
            file.chmod(0o755 if file.is_dir() else 0o644)
    private = shutil.copytree('synthetic-proof', RUN / 'private', symlinks=True)
    for path in [private, *private.rglob('*')]:
        require(not path.is_symlink() and not path.stat().st_mode & 0o077, 'UNTRUSTED_SYNTHETIC_ARCHIVE')
        os.chown(path, READER, pwd.getpwuid(READER).pw_gid)
    archive, key = private / 'encrypted', private / 'synthetic.key'
    manifest = sha256((archive / 'manifest.enc').read_bytes()).hexdigest()
    handoff = cli.module('bot-guarded-switch.py')

    def proof(uid, restore):
        identity = pwd.getpwuid(uid) if uid == READER else SimpleNamespace(pw_uid=uid, pw_gid=uid)
        return handoff.read_backup(cli.BUNDLE['bot-release-guard.py'], identity, NODE,
                                   public / new.name / 'full-backup.mjs', public / account.name, archive, key,
                                   (RUN / 'releases/0.1.49-66dd629d0', RUN / 'releases/0.1.55-4cbdccb18'),
                                   manifest, restore)

    require(proof(READER, True) == proof(READER, False), 'RESTORE_NOT_REPEATABLE')
    require(set(private.iterdir()) == {archive, key}, 'RESTORED_DATA_LEFT_BEHIND')
    try:
        proof(60422, True)
    except ValueError as error:
        require(str(error) == 'BACKUP_PROOF_FAILED', 'UNEXPECTED_READER_FAILURE')
    else:
        raise ValueError('BOT_READ_COLD_KEY')


if __name__ == '__main__':
    safety()
    os.umask(0o022)
    account = release('75d9fe634d', '544022b09bffd6ede2e00285fcd31ca58218e455bc91ad32b4024b04fee5e91c')
    old = release('66dd629d0d', 'be319e1daf723539aa8f53395c6fec2f3da9042d9df699641ee2e162859aa42d')
    new = release('4cbdccb18a', '54897c35e791bdccb83f991e45e644f113c916d4c0f09d0ef99b5c1b3eb3d162')
    cli = stage(account, old, new)
    check_reader(cli, account, new)
    print(json.dumps(dict(generatedCli=True, oldManifestCompatible=True, fixedLock=True,
                          stagedWorkers=True, readerRestore=True, otherUidDenied=True)))
