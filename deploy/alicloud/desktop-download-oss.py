#!/usr/bin/python3 -I
"""深圳桌面更新通道。将两份 nginx-desktop-updates*.conf 与本文件置于 root 管理的目录。"""
from contextlib import ExitStack
from hashlib import sha256
import fcntl
import http.client
import io
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT_UID = ROOT_GID = 0
SITE = Path('/etc/nginx/sites-available/olume-cloud')
LINK = Path('/etc/nginx/sites-enabled/olume-cloud')
SNIPPET = Path('/etc/nginx/snippets/olume-desktop-updates.conf')
MARKER = Path('/etc/olume-desktop-oss/enabled')
PUBLIC = Path('/srv/olume-desktop-updates/public')
SITE_HASH = 'ba8c9052064bd3e7349dc9cbeb058bb4ac18522dcbf9474f31931f34b25570b5'
STATIC = 'a787ca6a646eac88ce5082f292bb7f35cd120acf3ca9f265db614cf839b7817a'
OSS = 'fb144a55ba29a8b55d5a058758ecb00342018ed4db2823ce65af35827c8fcb64'
BUCKET = 'olume-update.oss-cn-shenzhen.aliyuncs.com'
PLATFORMS = ('darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64')
ADMIN_LOCK = Path('/run/olume-admin.lock')
STAGE = Path('/root/olume-desktop-updates-20261227')
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def read(path, mode=None):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and (info.st_uid, info.st_gid) == (ROOT_UID, ROOT_GID)
            and info.st_nlink == 1 and not info.st_mode & 0o022
            and (mode is None or stat.S_IMODE(info.st_mode) == mode), 'UNSAFE_FILE')
    return path.read_bytes()


def check_site():
    # 不改主站和 BOT 交接记录。交接模板、非当前槽位或目录分流缺失均不能替换片段。
    require(os.readlink(LINK) == str(SITE) and sha256(read(SITE, 0o644)).hexdigest() == SITE_HASH,
            'SITE_CHANGED')


def lock_all(stack):
    def lock(path, owner=ROOT_UID, directory=False):
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        if directory:
            flags |= os.O_DIRECTORY
        try:
            fd = os.open(path, flags)
        except FileNotFoundError:
            if owner == ROOT_UID:
                raise
            fd = os.open(path, flags | os.O_CREAT | os.O_EXCL, 0o600)
            stack.callback(os.close, fd)
            os.fchown(fd, owner, -1)
        else:
            stack.callback(os.close, fd)
        info = os.fstat(fd)
        require(info.st_uid == owner and (directory or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1)),
                'UNSAFE_LOCK')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(os.path.samestat(info, path.lstat()), 'LOCK_CHANGED')

    lock(ADMIN_LOCK)
    lock(STAGE, directory=True)  # 兼容 desktop-download-rate.sh
    account = pwd.getpwnam('olume-admin')
    for platform in PLATFORMS:
        lock(Path(account.pw_dir) / ('.desktop-publish-' + platform + '.lock'), account.pw_uid)


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.fchmod(tmp.fileno(), 0o644)
            os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def packages():
    # 逐一验证历史包。即使签发服务离线，静态回退也必须保留每份已发布原件。
    files = {}
    for item in sorted((PUBLIC / 'desktop').glob('*/*')):
        name = item.relative_to(PUBLIC).as_posix()
        match = re.fullmatch(r'desktop/([0-9]+\.[0-9]+\.[0-9]+-(darwin|win32)-(?:arm64|x64))/olume-next-\1\.(dmg|exe)', name)
        if not match or (match[2] == 'darwin') != (match[3] == 'dmg'):
            continue
        require(item.resolve(strict=True) == item and item.is_file(), 'UNSAFE_PACKAGE')
        files[name] = item.stat().st_size
    require(files, 'NO_STATIC_FALLBACK')
    for platform in PLATFORMS:
        manifest = PUBLIC / ('manifest-' + platform + '.json')
        if manifest.exists():
            package = json.loads(read(manifest))['app']['installer']
            require(files.get(package['file']) == package['size'] > 0, 'MISSING_STATIC_FALLBACK')
    return files


def request(path, *, direct=False, head=False):
    # 不跟随签名链接。响应头只进内存，禁止打印 Location 或落地临时日志。
    host = 'http://127.0.0.1:8797' if direct else 'https://c.olume.cn'
    # Ubuntu curl 8.5 对 HEAD 也会比较安装包的 Content-Length，只有 GET 才限制实际读取。
    options = ['-I'] if head else ['--max-filesize', '65536']
    if not head and not direct and path.startswith('/desktop-updates/desktop/'):
        options.extend(['-r', '0-0'])
    result = subprocess.run(['/usr/bin/curl', '-q', '--noproxy', '*', '-s', '--max-time', '5',
                             '--http1.1', '--resolve', 'c.olume.cn:443:127.0.0.1',
                             '-o', '/dev/null', '-D', '-', *options, host + path],
                            stdout=subprocess.PIPE, env=ENV, timeout=7)
    require(result.returncode == 0, 'PROBE_FAILED')
    stream = io.BytesIO(result.stdout)
    return int(stream.readline().split()[1]), http.client.parse_headers(stream)


def check_object(target, size, head):
    # 仅对已确认的目标域名直接核对 HEAD / 单字节 Range。签名不进入命令行或异常输出。
    conn = http.client.HTTPSConnection(BUCKET, timeout=6)
    try:
        conn.request('HEAD' if head else 'GET', target.path + '?' + target.query,
                     headers={} if head else {'Range': 'bytes=0-0'})
        response = conn.getresponse()
        if head:
            require(response.status == 200 and response.getheader('Content-Length') == str(size),
                    'OSS_HEAD_FAILED')
        else:
            require(response.status == 206 and response.getheader('Content-Range') == f'bytes 0-0/{size}'
                    and len(response.read(2)) == 1, 'OSS_RANGE_FAILED')
    except (OSError, ValueError, http.client.HTTPException):
        raise RuntimeError('OSS_OBJECT_PROBE_FAILED') from None
    finally:
        conn.close()


def probe(files, oss, direct=False):
    if not direct:
        require(request('/healthz')[0] == 200, 'HEALTH_PROBE_FAILED')
        for path in ('/desktop-updates/manifest-darwin-arm64.json',
                     '/desktop-updates/notice/darwin-arm64/index.json', '/desktop-updates/darwin-arm64.html'):
            status, headers = request(path, head=True)
            require(status == 200 and headers.get('Cache-Control') == 'no-store',
                    'METADATA_PROBE_FAILED')
    for name, size in files.items():
        for head in (True, False):
            status, headers = request('/desktop-updates/' + name, head=head, direct=direct)
            if oss:
                target = urlsplit(headers.get('Location', ''))
                require(status == 302 and target.scheme == 'https' and target.netloc == BUCKET
                        and target.path == '/olume-next/' + name and target.query and not target.fragment
                        and (direct or headers.get('Cache-Control') == 'no-store'), 'REDIRECT_PROBE_FAILED')
                check_object(target, size, head)
            elif head:
                require(status == 200 and headers.get('Content-Length') == str(size), 'STATIC_HEAD_FAILED')
            else:
                require(status == 206 and headers.get('Content-Range') == f'bytes 0-0/{size}', 'STATIC_RANGE_FAILED')


def run(*args):
    subprocess.run(args, check=True, timeout=15, env=ENV)


def activate(before, after, files):
    check_site()
    require(read(SNIPPET, 0o644) == before, 'SNIPPET_CHANGED')
    atomic(SNIPPET, after)
    run('/usr/sbin/nginx', '-t')
    run('/usr/bin/systemctl', 'reload', 'nginx.service')
    for attempt in range(10):
        try:
            probe(files, sha256(after).hexdigest() == OSS)
            break
        except RuntimeError:
            if attempt == 9:
                raise
            time.sleep(0.3)
    check_site()
    require(read(SNIPPET, 0o644) == after, 'SNIPPET_CHANGED')


def mark(enabled):
    if enabled:
        atomic(MARKER, b'enabled\n')
    else:
        MARKER.unlink(missing_ok=True)


def switch(action):
    check_site()
    directory = MARKER.parent.lstat()
    require(stat.S_ISDIR(directory.st_mode) and directory.st_uid == ROOT_UID and not directory.st_mode & 0o022,
            'UNSAFE_MARKER_DIR')
    marked = os.path.lexists(MARKER)
    if marked:
        require(read(MARKER, 0o644) == b'enabled\n', 'MARKER_CHANGED')
    static = read(HERE / 'nginx-desktop-updates.conf')
    oss = read(HERE / 'nginx-desktop-updates-oss.conf')
    require(sha256(static).hexdigest() == STATIC and sha256(oss).hexdigest() == OSS, 'SOURCE_CHANGED')
    current = read(SNIPPET, 0o644)
    require(current in (static, oss), 'SNIPPET_CHANGED')
    run('/usr/sbin/nginx', '-t')
    files = packages()
    if action == 'check':
        require(marked == (current == oss), 'MARKER_MISMATCH')
        probe(files, marked)
        return
    if action == 'apply':
        require(current == static and not marked, 'NOT_STATIC')
        probe(files, False)
        probe(files, True, direct=True)
        target = oss
    else:
        # 中途断电后允许强制恢复已知静态片段，不依赖签发器仍能响应。
        target = static
    try:
        activate(current, target, files)
        mark(target == oss)
    except BaseException:
        if read(SNIPPET, 0o644) == target:
            activate(target, current, files)
            mark(marked)
            print('DESKTOP_OSS_FAILED_RESTORED', file=sys.stderr)
        raise


if __name__ == '__main__':
    require(os.getuid() == 0 and len(sys.argv) == 2 and sys.argv[1] in ('apply', 'rollback', 'check'),
            'USAGE_ROOT_APPLY_ROLLBACK_CHECK')
    os.umask(0o077)
    with ExitStack() as stack:
        lock_all(stack)
        switch(sys.argv[1])
        print('DESKTOP_OSS_OK', sys.argv[1])
