#!/usr/bin/python3 -I
"""只在标准输出生成离线交接候选，不读取或安装系统站点。"""
from hashlib import sha256
from pathlib import Path
import runpy
import sys


HERE = Path(__file__).resolve().parent
SPLIT_HASH = '340752fc3d6dbf750ff02bba5651d094c15f659a82f9bbc9adfe6f568defab49'
SITE_HASH = 'ab04070925f41a3b5a2e1beeb6744dd94ba668695883ec5e811827d3e1236b00'
DESKTOP_HASH = 'a787ca6a646eac88ce5082f292bb7f35cd120acf3ca9f265db614cf839b7817a'
DESKTOP_OSS_HASH = 'fb144a55ba29a8b55d5a058758ecb00342018ed4db2823ce65af35827c8fcb64'
INCLUDE = '    include /etc/nginx/snippets/olume-desktop-updates.conf;\n'
PROXY = '        proxy_pass http://127.0.0.1:8793;\n'
GATE = '/run/olume-bot-handoff'
# 关闭签发时，原票据仍可上传下载，已传完的消息仍可 complete。兜底门关闭后五条路径全停。
LANES = '''map $uri $olume_bot_lane {
    default /run/olume-bot-handoff/admit;
    /api/oss/presign-put /run/olume-bot-handoff/issue;
    ~^/v1/conversations/[^/]+/media(/[^/]+)?$ /run/olume-bot-handoff/issue;
}
'''
CHECK = '''        open_file_cache off;
        if (!-f /run/olume-bot-handoff/admit) { return 503; }
        if (!-f $olume_bot_lane) { return 503; }
'''


def require(condition, code):
    if not condition:
        raise ValueError(code)


def digest(content):
    return sha256(content.encode()).hexdigest()


def baseline():
    """用公开模板重建测试输入。12 月 7 日原件没有独立的插件投稿上传段。"""
    template = (HERE / 'nginx-skillhub-cloud.conf').read_text()
    begin = template.index('    # 个人投稿原包')
    end = template.index('    # 个人技能原包')
    model = runpy.run_path(str(HERE / 'prepare-model-worker-install.py'))
    original = model['nginx_candidate'](template[:begin] + template[end:])
    observer = runpy.run_path(str(HERE / 'bot-cutover-auth-observation.py'))
    bot = runpy.run_path(str(HERE / 'prepare-bot-worker-install.py'))
    split = bot['nginx_candidate'](observer['render'](original.encode()).decode())
    require(digest(split) == SPLIT_HASH, 'SPLIT_SITE_MISMATCH')
    return split.replace('    location / {\n', INCLUDE + '    location / {\n')


def render(site, desktop, catalog=None):
    # 只在内存中剥离固定目录段以核验原始基线。装入交接门的站点始终保留原目录。
    original = site
    if catalog is not None and catalog.ROUTE in site.encode():
        snippet = desktop.encode() if desktop is not None else None
        base = catalog.render(site.encode(), 'detach', snippet)
        require(catalog.render(base, 'attach', snippet) == site.encode(), 'CATALOG_ROUTE_MISMATCH')
        site = base.decode()
    binding = ''
    if desktop is None:
        require(digest(site) == SPLIT_HASH and INCLUDE not in site, 'SITE_MISMATCH')
    else:
        require(digest(site) == SITE_HASH and site.count(INCLUDE) == 1 and
                digest(site.replace(INCLUDE, '')) == SPLIT_HASH, 'SITE_MISMATCH')
        desktop_hash = digest(desktop)
        require(desktop_hash in (DESKTOP_HASH, DESKTOP_OSS_HASH), 'DESKTOP_SNIPPET_MISMATCH')
        # 原发布器在停机前和复原时比对整份交接模板。绑定 OSS 摘要，保留静态版旧模板逐字一致。
        if desktop_hash == DESKTOP_OSS_HASH:
            binding = f'# desktop-sha256 {desktop_hash}\n'
    require(original.count(PROXY) == 5, 'SITE_MISMATCH')
    return LANES + binding + original.replace(PROXY, CHECK + PROXY)


def fixture(candidate, desktop):
    """独立命名空间只跑本机 HTTP。证书、系统日志、域名解析和磁盘发布目录均不参与。"""
    https = candidate.split('\nserver {\n    listen 80;')[0]
    skip = ('ssl_', 'access_log ', 'error_log ')
    https = ''.join(line for line in https.splitlines(keepends=True)
                    if not line.strip().startswith(skip))
    https = https.replace('listen 443 ssl;', 'listen 127.0.0.1:18793;')
    if desktop is not None:
        https = https.replace(INCLUDE, desktop.replace('/srv/olume-desktop-updates/public/', 'desktop/') + '\n')
    https = https.replace(GATE + '/', 'gate/')
    return '''daemon off;
worker_processes 1;
pid nginx.pid;
error_log /dev/null;
events {}
http {
    access_log off;
    client_body_temp_path body;
    proxy_temp_path proxy;
    fastcgi_temp_path fastcgi;
    scgi_temp_path scgi;
    uwsgi_temp_path uwsgi;
''' + https + '\n}\n'


if __name__ == '__main__':
    require(sys.argv[1:] in (['candidate'], ['original-candidate'], ['fixture']), 'USAGE')
    original = sys.argv[1] == 'original-candidate'
    snippet = None if original else (HERE / 'nginx-desktop-updates.conf').read_text()
    site = render(baseline().replace(INCLUDE, '') if original else baseline(), snippet)
    sys.stdout.write(fixture(site, snippet) if sys.argv[1] == 'fixture' else site)
