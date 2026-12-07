#!/usr/bin/python3 -I
"""首切只在停写时保存一致快照，账户健康恢复后再在线加密、核验。"""
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import stat
import time


BACKUPS = Path('/var/backups/olume-cloud/encrypted')
STAGING = BACKUPS.parent / 'first-cutover-staging'
NODE = '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node'
CAPTURE_SECONDS = 7
PENDING = 'first-cold-pending.json'
COMPLETE = 'latest-backup-receipt.json'
CONFIG_STAMP = '''
const fs = require('node:fs');
const {parseEnv} = require('node:util');
const {createHash} = require('node:crypto');
const names = ['OLUME_MODEL_CATALOG_FILE', 'OLUME_INTERNATIONAL_MODEL_CATALOG_FILE', 'OLUME_TURN_CONFIG_FILE',
  'OLUME_PUSH_CONFIG_FILE', 'OLUME_OAUTH_BROKER_CONFIG_FILE', 'OLUME_SPEECH_CONFIG_FILE'];
const limited = (file, max) => {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > max) throw Error('configuration file');
    return createHash('sha256').update(fs.readFileSync(fd)).digest('hex');
  } finally { fs.closeSync(fd); }
};
const config = process.argv[1];
const digest = limited(config, 65536);
const env = parseEnv(fs.readFileSync(config, 'utf8'));
if (digest !== limited(config, 65536)) throw Error('configuration changed');
console.log(JSON.stringify([digest, ...names.map((name) => env[name] ? limited(env[name], 64 * 1024 * 1024) : null)]));
'''


def config_stamp(ops):
    result = json.loads(ops.command(['/usr/sbin/runuser', '-u', 'olume', '--', NODE, '-e', CONFIG_STAMP,
                                     str(ops.ACCOUNT_CONFIG / 'cloud.env')], timeout=3))
    ops.require(len(result) == 7 and all(value is None or re.fullmatch(r'[a-f0-9]{64}', value) for value in result),
                'ACCOUNT_SNAPSHOT_CONFIG_UNAPPROVED')
    return result


def prepare(stage, ops, plan):
    ops.trusted(BACKUPS.parent)
    try:
        STAGING.mkdir(mode=0o711)
    except FileExistsError:
        pass
    ops.trusted(STAGING)
    ops.require(stat.S_IMODE(STAGING.stat().st_mode) == 0o711 and
                STAGING.stat().st_dev == ops.EMBEDDED.parent.stat().st_dev, 'ACCOUNT_SNAPSHOT_VOLUME_UNAPPROVED')
    free = shutil.disk_usage(STAGING).free
    bytes_used = int(ops.command(['/usr/bin/du', '-sb', '--', str(ops.EMBEDDED.parent)], timeout=4).split()[0])
    ops.require(free >= 2 * bytes_used + 256 * 1024 * 1024, 'ACCOUNT_SNAPSHOT_DISK_BUDGET')
    tool = STAGING / ('tool-' + plan['files']['snapshot-backup.mjs'] + '.mjs')
    if not tool.exists():
        ops.atomic(tool, ops.regular(stage / 'snapshot-backup.mjs'))
    ops.trusted(tool)
    ops.require(ops.digest(ops.regular(tool)) == plan['files']['snapshot-backup.mjs'], 'ACCOUNT_SNAPSHOT_TOOL_UNAPPROVED')
    return config_stamp(ops)


def capture(stage, ops, config):
    ops.stopped(ops.CLOUD_UNIT, 'olume')
    ops.no_writer('olume')
    ops.require(not os.path.lexists(stage / PENDING), 'ACCOUNT_SNAPSHOT_EXISTS')
    snapshot = STAGING / ('snapshot-' + secrets.token_hex(16))
    spec = importlib.util.spec_from_file_location('approved_capture_volume', stage / 'capture-volume.py')
    copier = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(copier)
    account = pwd.getpwnam('olume')
    deadline = time.monotonic() + CAPTURE_SECONDS
    try:
        total = copier.capture_volume(ops.EMBEDDED.parent, snapshot, account.pw_uid, account, deadline)
        remaining = deadline - time.monotonic()
        ops.require(total > 0 and remaining > 0, 'ACCOUNT_SNAPSHOT_DEADLINE')
        ops.command(['/usr/bin/sync', '--file-system', str(snapshot)], timeout=remaining)
        ops.require(time.monotonic() <= deadline, 'ACCOUNT_SNAPSHOT_DEADLINE')
        ops.atomic(stage / PENDING, json.dumps({'snapshot': snapshot.name, 'config': config, 'bytes': total}).encode(), 0o600)
        print(json.dumps({'status': 'cold_snapshot_captured', 'bytes': total,
                          'seconds': round(CAPTURE_SECONDS - (deadline - time.monotonic()), 3)}), flush=True)
    except BaseException:
        # 失败的临时卷从不可遍历的隔离目录回收，原活动数据不作为删除目标。
        if snapshot.exists() and not (stage / PENDING).exists():
            shutil.rmtree(snapshot)
        raise


def finalize(stage, ops, plan, original):
    pending = stage / PENDING
    ops.trusted(pending)
    receipt = json.loads(ops.regular(pending, 4096))
    snapshot_name = receipt['snapshot']
    ops.require(re.fullmatch(r'snapshot-[a-f0-9]{32}', snapshot_name) is not None, 'ACCOUNT_SNAPSHOT_RECEIPT_UNAPPROVED')
    snapshot = STAGING / snapshot_name
    if (stage / COMPLETE).exists():
        verified = json.loads(ops.regular(stage / COMPLETE, 4096))
        ops.require(verified.get('verified') is True and verified.get('sourceSnapshot') == snapshot_name,
                    'ACCOUNT_SNAPSHOT_RECEIPT_UNAPPROVED')
    else:
        ops.require(receipt['config'] == config_stamp(ops), 'ACCOUNT_SNAPSHOT_CONFIG_CHANGED')
        tool = STAGING / ('tool-' + plan['files']['snapshot-backup.mjs'] + '.mjs')
        ops.trusted(tool)
        ops.require(ops.digest(ops.regular(tool)) == plan['files']['snapshot-backup.mjs'], 'ACCOUNT_SNAPSHOT_TOOL_UNAPPROVED')
        output = BACKUPS / ('cutover-cold-' + time.strftime('%Y%m%dT%H%M%SZ-', time.gmtime()) + secrets.token_hex(16))
        key = ops.ACCOUNT_CONFIG / 'cold-backup.key'
        worker = ['/usr/bin/nice', '-n', '10', '/usr/bin/ionice', '-c', '2', '-n', '7',
                  '/usr/sbin/runuser', '-u', 'olume', '--', NODE, '--max-old-space-size=128', str(tool)]
        created = json.loads(ops.command([*worker, 'create', '--key-file', str(key), '--release', str(original),
                                          '--config', str(ops.ACCOUNT_CONFIG / 'cloud.env'), '--output', str(output),
                                          '--snapshot-data', str(snapshot)], timeout=3600))
        verified = json.loads(ops.command([*worker, 'verify', '--key-file', str(key), '--backup', str(output)], timeout=3600))
        counts = {name: verified.get(name) for name in ('files', 'bytes')}
        ops.require(created.get('status') == verified.get('status') == 'ok' and created.get('operation') == 'create' and
                    verified.get('operation') == 'verify' and all(type(value) is int and value > 0 and
                    value == created.get(name) for name, value in counts.items()), 'ACCOUNT_SNAPSHOT_VERIFY_FAILED')
        ops.require(receipt['config'] == config_stamp(ops), 'ACCOUNT_SNAPSHOT_CONFIG_CHANGED')
        verified = {'status': 'ok', 'operation': 'create', 'backupId': output.name, 'verified': True,
                    'sourceSnapshot': snapshot_name, **counts}
        ops.atomic(stage / COMPLETE, (json.dumps(verified) + '\n').encode(), 0o600)
    if snapshot.exists():
        shutil.rmtree(snapshot)
    pending.unlink()
    ops.fsync_directory(stage)
    print(json.dumps({'status': 'cold_snapshot_verified', 'files': verified['files'], 'bytes': verified['bytes']}), flush=True)
