#!/usr/bin/python3 -I
"""从已审核的仓库提交构建固定云恢复安装包。"""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tarfile


DIRECTORY = 'deploy/alicloud'
INSTALLER = 'install-cloud-recovery.py'
RECOVERER = 'olume_cloud_recover.py'
FILES = (
    RECOVERER,
    'olume_cloud_recovery_policy.py',
    'olume-cloud-recovery.service',
    'olume-cloud-recovery.timer',
)
SOURCE_NAMES = {'olume_cloud_recovery_policy.py': 'olume-cloud-recovery-policy.py'}


def sha(value):
    return hashlib.sha256(value).hexdigest()


def approved_baseline(release_id, release_dir, unit_file):
    manifest = approved_file(release_dir / 'release.json', 1024 * 1024)
    parsed = json.loads(manifest)
    version, source = parsed.get('version'), parsed.get('sourceCommit')
    if (parsed.get('name') != 'olume-cloud' or parsed.get('sourceDirty') is not False or
            parsed.get('nodeMajor') != 22 or not isinstance(version, str) or
            not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version) or not isinstance(source, str) or
            not re.fullmatch(r'[0-9a-f]{40}', source)):
        raise ValueError('无效的云服务发布清单')
    prefix = f'{version}-'
    suffix = release_id.removeprefix(prefix)
    if not release_id.startswith(prefix) or not re.fullmatch(r'[0-9a-f]{8,40}', suffix) or not source.startswith(suffix):
        raise ValueError('发布目录名与版本及源码不匹配')

    files = parsed.get('files')
    required = {'start.mjs', 'apps/account-service/src/cloud-server.mjs'}
    if not isinstance(files, dict) or not required <= set(files) or len(files) > 1024:
        raise ValueError('云发布清单缺少账户服务入口')
    for name, digest in files.items():
        relative = PurePosixPath(name)
        if (not relative.parts or relative.is_absolute() or '..' in relative.parts or
                relative.as_posix() != name or not isinstance(digest, str) or
                not re.fullmatch(r'[a-f0-9]{64}', digest)):
            raise ValueError('云发布清单的文件项无效')
        file = release_dir / relative
        if any((release_dir / parent).is_symlink() for parent in relative.parents):
            raise ValueError('云发布产物不得由符号链接重定向')
        if sha(approved_file(file, 64 * 1024 * 1024)) != digest:
            raise ValueError('发布产物与清单的摘要不匹配')

    unit = approved_file(unit_file, 65536)
    section = False
    settings = {}
    for raw in unit.decode('utf-8').splitlines():
        line = raw.strip()
        if line.startswith('['):
            section = line == '[Service]'
        elif section and '=' in line and not line.startswith(('#', ';')):
            key, value = (part.strip() for part in line.split('=', 1))
            settings.setdefault(key, []).append(value)
    required_settings = {'User': ['olume'], 'Group': ['olume'], 'Restart': ['no'],
                         'WorkingDirectory': ['/opt/olume-cloud/current']}
    if any(settings.get(key) != value for key, value in required_settings.items()):
        raise ValueError('账户 unit 不符合单写者恢复前提')
    return {'releaseId': release_id, 'version': version, 'sourceCommit': source,
            'manifestSha256': sha(manifest), 'accountUnitSha256': sha(unit)}


def approved_file(path, limit):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(descriptor, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise ValueError('固定发布材料不是预期大小的普通文件')
        contents = stream.read(limit + 1)
        if len(contents) != info.st_size or os.fstat(stream.fileno()).st_ctime_ns != info.st_ctime_ns:
            raise ValueError('固定发布材料读取期间发生变化')
    return contents


def pin_assignments(source, values):
    script = source.decode('utf-8')
    for name, value in values.items():
        script, count = re.subn(rf"^{name} = '[^'\n]+'$", f"{name} = '{value}'", script, flags=re.MULTILINE)
        if count != 1:
            raise ValueError(f'恢复包源码中缺少唯一的固定项 {name}')
    return script.encode('utf-8')


def prepare(output, baseline=None):
    repository = Path(__file__).resolve().parent.parent.parent

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repository, timeout=15)

    commit = git('rev-parse', 'HEAD').decode().strip()
    payload = {name: git('show', f'{commit}:{DIRECTORY}/{SOURCE_NAMES.get(name, name)}')
               for name in (INSTALLER, *FILES)}
    metadata = {'schemaVersion': 1, 'sourceCommit': commit}
    if baseline is not None:
        shared = {'MANIFEST_SHA': baseline['manifestSha256'], 'UNIT_SHA': baseline['accountUnitSha256']}
        payload[INSTALLER] = pin_assignments(payload[INSTALLER], {**shared, 'RELEASE': baseline['releaseId']})
        payload[RECOVERER] = pin_assignments(payload[RECOVERER], {
            **shared, 'EXPECTED_RELEASE': baseline['releaseId'], 'EXPECTED_SOURCE': baseline['sourceCommit'],
            'EXPECTED_VERSION': baseline['version'],
        })
        metadata['accountBaseline'] = baseline
    manifest = json.dumps({**metadata, 'files': {name: sha(payload[name]) for name in FILES}},
                          indent=2, sort_keys=True).encode() + b'\n'
    payload['manifest.json'] = manifest
    descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC, 0o600)
    with os.fdopen(descriptor, 'wb') as target, tarfile.open(fileobj=target, mode='w') as archive:
        for name, data in payload.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            entry.mode = 0o600
            archive.addfile(entry, io.BytesIO(data))
    return {'sourceCommit': commit, 'archiveSha256': sha(output.read_bytes()),
            'manifestSha256': sha(manifest), 'installerSha256': sha(payload[INSTALLER])}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--release-id')
    parser.add_argument('--release-dir', type=Path)
    parser.add_argument('--account-unit', type=Path)
    args = parser.parse_args()
    baseline_arguments = (args.release_id, args.release_dir, args.account_unit)
    if any(baseline_arguments) and not all(baseline_arguments):
        parser.error('固定新版本必须提供 --release-id、--release-dir 和 --account-unit')
    baseline = approved_baseline(*baseline_arguments) if all(baseline_arguments) else None
    print(json.dumps(prepare(args.output, baseline)))
