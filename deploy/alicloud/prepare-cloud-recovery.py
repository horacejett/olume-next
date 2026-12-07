#!/usr/bin/python3 -I
"""从已审核的仓库提交构建固定云恢复安装包。"""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile


DIRECTORY = 'deploy/alicloud'
INSTALLER = 'install-cloud-recovery.py'
FILES = (
    'olume_cloud_recover.py',
    'olume_cloud_recovery_policy.py',
    'olume-cloud-recovery.service',
    'olume-cloud-recovery.timer',
)
SOURCE_NAMES = {'olume_cloud_recovery_policy.py': 'olume-cloud-recovery-policy.py'}


def sha(value):
    return hashlib.sha256(value).hexdigest()


def prepare(output):
    repository = Path(__file__).resolve().parent.parent.parent

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repository, timeout=15)

    commit = git('rev-parse', 'HEAD').decode().strip()
    payload = {name: git('show', f'{commit}:{DIRECTORY}/{SOURCE_NAMES.get(name, name)}')
               for name in (INSTALLER, *FILES)}
    manifest = json.dumps({'schemaVersion': 1, 'sourceCommit': commit,
                           'files': {name: sha(payload[name]) for name in FILES}},
                          indent=2, sort_keys=True).encode() + b'\n'
    payload['manifest.json'] = manifest
    os.umask(0o077)
    with output.open('xb') as target, tarfile.open(fileobj=target, mode='w') as archive:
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
    print(json.dumps(prepare(parser.parse_args().output)))
