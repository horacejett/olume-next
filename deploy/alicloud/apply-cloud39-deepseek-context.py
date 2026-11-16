#!/usr/bin/python3
"""修正国内 DeepSeek 官方通道的上下文窗口，保留原有输出预算。"""

import grp
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import time


CATALOG = Path('/etc/olume-cloud/models-cn-cloud35.json')
CLOUD = 'olume-cloud.service'
CURRENT = Path('/opt/olume-cloud/current')
RELEASE = CURRENT.parent / 'releases/0.1.39-d857e8c0'
MODEL = {
    'id': 'deepseek-v4-flash', 'name': 'DeepSeek V4 Flash', 'availability': 'available',
    'contextWindow': 4096, 'agents': ['pi'],
    'perAgent': {'pi': {'wireProtocol': 'openai-completions'}},
}
OLD = {'schemaVersion': 5, 'accountTier': 'not_applicable', 'models': [MODEL]}
NEW = {**OLD, 'models': [{**MODEL, 'contextWindow': 32768, 'maxOutputTokens': 4096}]}


def replace_catalog(raw, gid):
    with tempfile.NamedTemporaryFile(dir=CATALOG.parent, prefix='.model-catalog-', delete=False) as output:
        try:
            os.fchown(output.fileno(), 0, gid)
            os.fchmod(output.fileno(), 0o640)
            output.write(raw)
            output.flush()
            os.fsync(output.fileno())
            os.replace(output.name, CATALOG)
        finally:
            Path(output.name).unlink(missing_ok=True)


def restart():
    subprocess.run(['/usr/bin/systemctl', 'restart', CLOUD], check=True, timeout=40)
    for _ in range(12):
        result = subprocess.run([
            '/usr/bin/curl', '--noproxy', '*', '--silent', '--fail', '--max-time', '2',
            '--resolve', 'c.olume.cn:443:127.0.0.1', 'https://c.olume.cn/healthz',
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode == 0:
            return
        time.sleep(0.5)
    raise RuntimeError('健康检查超时')


def main():
    if os.geteuid() != 0 or CURRENT.resolve(strict=True) != RELEASE:
        raise RuntimeError('当前发布与预期不符')
    gid = grp.getgrnam('olume').gr_gid
    status = CATALOG.lstat()
    if (not stat.S_ISREG(status.st_mode) or status.st_uid != 0 or status.st_gid != gid
            or stat.S_IMODE(status.st_mode) != 0o640 or status.st_size > 4096):
        raise RuntimeError('模型目录文件属性与预期不符')
    previous = CATALOG.read_bytes()
    existing = json.loads(previous)
    if existing == NEW:
        print('DEEPSEEK_CONTEXT_ALREADY_SET')
        return
    if existing != OLD:
        raise RuntimeError('模型目录与预期基线不符')
    with tempfile.NamedTemporaryFile(dir='/root', prefix='olume-cloud39-catalog-', delete=False) as backup:
        backup.write(previous)
        backup.flush()
        os.fsync(backup.fileno())
    replace_catalog((json.dumps(NEW, indent=2) + '\n').encode(), gid)
    try:
        restart()
    except (RuntimeError, subprocess.SubprocessError):
        replace_catalog(previous, gid)
        restart()
        raise
    print('DEEPSEEK_CONTEXT_32768_OUTPUT_4096_ACTIVE')


if __name__ == '__main__':
    main()
