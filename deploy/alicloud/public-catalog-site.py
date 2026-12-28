#!/usr/bin/python3 -I
"""离线增删匿名模型目录路由，站点从 stdin 读入，候选写 stdout。

发布者持 /run/olume-admin.lock，核对无未完成交接后才能替换站点。
旧版 BOT 交接和回退前须 detach，完成后再 attach。包含本模块的新版交接器原位保留目录。
模型换槽从 forward 到 retire 期间保持原状态，不改站点摘要。
"""
from hashlib import sha256
from pathlib import Path
import sys

# 与 bot-handoff-site.py 两个精确基线对应。另验证相同基线的模型备用槽。
BASES = {
    'ab04070925f41a3b5a2e1beeb6744dd94ba668695883ec5e811827d3e1236b00',
    '340752fc3d6dbf750ff02bba5651d094c15f659a82f9bbc9adfe6f568defab49',
    'a795bbac3e9d8117ef4db5c1138541893c3f0f1a2487cd0a7b01354aa176c21b',
    '2f7e27c7e98802b473655b580104d867d4398e489ce9e04e71ea8e671a27af71',
}
DESKTOP_HASH = 'a787ca6a646eac88ce5082f292bb7f35cd120acf3ca9f265db614cf839b7817a'
DESKTOP_OSS_HASH = 'fb144a55ba29a8b55d5a058758ecb00342018ed4db2823ce65af35827c8fcb64'
INCLUDE = b'    include /etc/nginx/snippets/olume-desktop-updates.conf;\n'
ANCHOR = b'    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n'
# 只允许公开目录的条件请求头。保留原始查询参数和目录进程的 405 / Allow 语义。
ROUTE = b'''    location = /api/model-catalog/catalog {
        proxy_pass_request_headers off;
        proxy_pass_request_body off;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_set_header Content-Length "";
        proxy_set_header Transfer-Encoding "";
        proxy_set_header If-None-Match $http_if_none_match;
        proxy_pass http://127.0.0.1:8796;
    }
'''


def render(site, action, desktop):
    if action not in ('attach', 'detach'):
        raise ValueError('ACTION_INVALID')
    base = site.replace(ROUTE + ANCHOR, ANCHOR) if action == 'detach' else site
    if sha256(base).hexdigest() not in BASES or base.count(ANCHOR) != 1:
        raise ValueError('SITE_MISMATCH')
    if INCLUDE in base:
        if desktop is None or sha256(desktop).hexdigest() not in (DESKTOP_HASH, DESKTOP_OSS_HASH):
            raise ValueError('DESKTOP_SNIPPET_MISMATCH')
    elif desktop is not None:
        raise ValueError('UNEXPECTED_DESKTOP_SNIPPET')
    attached = base.replace(ANCHOR, ROUTE + ANCHOR)
    if action == 'attach':
        return attached
    if attached != site:
        raise ValueError('CATALOG_ROUTE_MISMATCH')
    return base


if __name__ == '__main__':
    if len(sys.argv) not in (2, 3):
        raise SystemExit('用法 public-catalog-site.py attach|detach [desktop.conf] < old.conf > new.conf')
    desktop = Path(sys.argv[2]).read_bytes() if len(sys.argv) == 3 else None
    sys.stdout.buffer.write(render(sys.stdin.buffer.read(), sys.argv[1], desktop))
