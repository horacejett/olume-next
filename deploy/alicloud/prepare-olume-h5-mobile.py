#!/usr/bin/python3
"""从已实测的独立 H5 安装器生成固定的 m.olume.cn 0.1.12 发布材料。"""
from pathlib import Path
import sys


def render(source):
    changes = (
        ('olume-h5-011-stage.bLmQE0', 'olume-h5-m-012-stage.qPCpv3', 1),
        ('/opt/olume-h5/0.1.11-ffc65ba3', '/opt/olume-h5/0.1.12-9b2cf69f', 1),
        ('h5.olume.cn', 'm.olume.cn', 4),
        ('letsencrypt-olume-h5', 'letsencrypt-olume-h5-m', 3),
        ('/nginx/sites-available/olume-h5', '/nginx/sites-available/olume-h5-m', 1),
        ('/nginx/sites-enabled/olume-h5', '/nginx/sites-enabled/olume-h5-m', 1),
        ('olume-h5.service', 'olume-h5-m.service', 1),
        ('olume-h5-renew', 'olume-h5-m-renew', 2),
        ('olume-h5-deploy.lock', 'olume-h5-m-deploy.lock', 1),
        ('4180', '4181', 6),
        ('Environment=OLUME_H5_PORT=4181\n', 'Environment=OLUME_H5_PORT=4181\nEnvironment=OLUME_H5_TEXT_SEND=0\n', 1),
        ('17eb1bc5c501f754f0afbdeb4a55f04634e795163153a590a454fdc0376bf4d1',
         '82721226760307abf77bcc4bc6f6bb681dfc9f0e6a3f58aa41c1360e51fa0641', 1),
        ('b1c5ff18916ca114b7d5079a5e8efa01df9e378546b70406d11f02680344f309',
         '034631abf35c9e0129af6dd5c68ebf376ff2af4269ee6b70218f5617a228a4af', 1),
        ("    return template.replace(b'/etc/letsencrypt/live/'",
         "    template = template.replace(b'h5.olume.cn', b'm.olume.cn').replace(b'127.0.0.1:4180', b'127.0.0.1:4181')\n"
         "    return template.replace(b'/etc/letsencrypt/live/'", 1),
        ("    probe('c.olume.cn', '/healthz', 200)\n",
         "    probe('c.olume.cn', '/healthz', 200)\n"
         "    if not active('olume-h5.service'):\n"
         "        raise RuntimeError('The existing H5 service is inactive')\n"
         "    probe('h5.olume.cn', '/api/olume-pilot/session', 401)\n", 1),
    )
    for old, new, expected in changes:
        if source.count(old) != expected:
            raise RuntimeError(f'已验证的 H5 安装器发生变化，请重新审阅 {old!r}')
        source = source.replace(old, new)
    compile(source, 'install-olume-h5-m.py', 'exec')
    return source


if __name__ == '__main__':
    source = Path(__file__).with_name('install-olume-h5.py').read_text(encoding='utf-8')
    sys.stdout.write(render(source))
