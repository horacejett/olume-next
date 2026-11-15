#!/usr/bin/python3
"""安装固定 H5 候选。只管理 H5 的独立 vhost、服务、证书和续期。"""
import fcntl
import hashlib
import io
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import time

DOMAIN = 'h5.olume.cn'
ACME = '/var/www/olume-acme'
ACME_SERVER = 'https://acme-v02.api.letsencrypt.org/directory'
ACME_ACCOUNTS = Path('accounts/acme-v02.api.letsencrypt.org/directory')
EXISTING_CERT_CONFIG = Path('/etc/letsencrypt')
CERT_CONFIG = '/etc/letsencrypt-olume-h5'
CERT_WORK = '/var/lib/letsencrypt-olume-h5'
CERT_LOGS = '/var/log/letsencrypt-olume-h5'
NODE = '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node'
STAGE = Path('/home/olume-admin/olume-h5-011-stage.bLmQE0')
CANDIDATE = Path('/home/olume-admin/cloud35-h5-verify.yHiwBd/nginx-h5-cloud.conf')
RELEASE = Path('/opt/olume-h5/0.1.11-ffc65ba3')
SITE = Path('/etc/nginx/sites-available/olume-h5')
LINK = Path('/etc/nginx/sites-enabled/olume-h5')
UNIT_DIR = Path('/etc/systemd/system')
H5_UNIT = 'olume-h5.service'
TIMER = 'olume-h5-renew.timer'
CERT_OPTS = ['--config-dir', CERT_CONFIG, '--work-dir', CERT_WORK, '--logs-dir', CERT_LOGS]
CERT = '/usr/bin/certbot'
SYSTEMCTL = '/usr/bin/systemctl'
SERVICES = ('nginx.service', 'olume-cloud.service', 'olume-turnserver.service')
BOOTSTRAP = f"""server {{
    listen 80;
    server_name {DOMAIN};
    access_log off;
    error_log /dev/null;
    location ^~ /.well-known/acme-challenge/ {{
        root {ACME};
        default_type text/plain;
    }}
    location / {{ return 503; }}
}}
""".encode()
UNITS = {
    H5_UNIT: f"""[Unit]
Description=OLUME H5 read-only service

[Service]
DynamicUser=yes
WorkingDirectory={RELEASE}
Environment=OLUME_H5_ORIGIN=https://{DOMAIN}
Environment=OLUME_H5_AUTH_ORIGIN=https://c.olume.cn
Environment=OLUME_H5_AUTH_LOOPBACK_URL=http://127.0.0.1:8787
Environment=OLUME_H5_WEB_ROOT={RELEASE}/web-h5
Environment=OLUME_H5_PORT=4180
ExecStart={NODE} {RELEASE}/runtime/serve.mjs
Restart=on-failure
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
IPAddressDeny=any
IPAddressAllow=localhost
MemoryMax=256M
TasksMax=40

[Install]
WantedBy=multi-user.target
""".encode(),
    'olume-h5-renew.service': f"""[Unit]
Description=Renew the OLUME H5 certificate

[Service]
Type=oneshot
ExecStart={CERT} renew --quiet --non-interactive {' '.join(CERT_OPTS)} --cert-name {DOMAIN} --deploy-hook "{SYSTEMCTL} reload nginx.service"
""".encode(),
    TIMER: b"""[Unit]
Description=Check OLUME H5 certificate renewal

[Timer]
OnCalendar=*-*-* 03,15:31:00
RandomizedDelaySec=30min
Persistent=yes

[Install]
WantedBy=timers.target
""",
}
ARCHIVES = {
    'runtime': ('17eb1bc5c501f754f0afbdeb4a55f04634e795163153a590a454fdc0376bf4d1', 5),
    'web-h5': ('b1c5ff18916ca114b7d5079a5e8efa01df9e378546b70406d11f02680344f309', 125),
}


def run(*args, checked=True):
    env = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'HOME': '/root', 'LANG': 'C'}
    return subprocess.run(args, check=checked, timeout=180, env=env,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def verified(path, digest, maximum):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise RuntimeError(f'Invalid staged file {path.name}')
        data = source.read(maximum + 1)
    if len(data) > maximum or hashlib.sha256(data).hexdigest() != digest:
        raise RuntimeError(f'Bad digest for {path.name}')
    return data


def fixed_site():
    template = verified(CANDIDATE, 'b0c36e9d1a20b3e05cf5be292f3bb58af91e289d4b5656dda505857ebe604ce2', 2048)
    return template.replace(b'/etc/letsencrypt/live/', (CERT_CONFIG + '/live/').encode())


def read_release():
    records = {}
    for name, (digest, count) in ARCHIVES.items():
        content = verified(STAGE / (name + '.tar.gz'), digest, 16 * 1024 * 1024)
        with tarfile.open(fileobj=io.BytesIO(content), mode='r:gz') as archive:
            members = archive.getmembers()
            if len(members) != count or sum(member.size for member in members) > 64 * 1024 * 1024:
                raise RuntimeError(f'Unexpected archive size for {name}')
            for member in members:
                path = PurePosixPath(member.name)
                target = (Path(name) / path)
                if not member.isfile() or path.is_absolute() or '..' in path.parts or not path.parts or target in records:
                    raise RuntimeError(f'Invalid archive member in {name}')
                with archive.extractfile(member) as source:
                    records[target] = source.read()
    if Path('runtime/serve.mjs') not in records or Path('web-h5/index.html') not in records:
        raise RuntimeError('Missing runtime or web entry')
    return records


def managed(path, expected):
    if not path.exists() and not path.is_symlink():
        return None
    meta = path.lstat()
    if not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022:
        raise RuntimeError(f'Unmanaged file {path}')
    data = path.read_bytes()
    if data not in expected:
        raise RuntimeError(f'Different managed file {path}')
    return data


def write(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.olume-h5-', delete=False) as handle:
        name = Path(handle.name)
        try:
            handle.write(content)
            handle.flush()
            os.fchmod(handle.fileno(), 0o644)
            name.replace(path)
        finally:
            name.unlink(missing_ok=True)


def publish_files(records):
    RELEASE.parent.mkdir(mode=0o755, exist_ok=True)
    parent = RELEASE.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != 0 or parent.st_mode & 0o022:
        raise RuntimeError('H5 release parent has unexpected ownership or permissions')
    if RELEASE.exists() or RELEASE.is_symlink():
        for base in (RELEASE, *RELEASE.rglob('*')):
            meta = base.lstat()
            if not (stat.S_ISDIR(meta.st_mode) or stat.S_ISREG(meta.st_mode)) or meta.st_uid != 0 or meta.st_mode & 0o022:
                raise RuntimeError('Existing H5 release has unexpected ownership or permissions')
        files = {path.relative_to(RELEASE) for path in RELEASE.rglob('*') if path.is_file()}
        if files != records.keys() or any((RELEASE / rel).read_bytes() != data for rel, data in records.items()):
            raise RuntimeError('Existing H5 release differs from the fixed artifacts')
        return
    with tempfile.TemporaryDirectory(dir=RELEASE.parent, prefix='.h5-release-') as scratch:
        tree = Path(scratch) / 'publish'
        tree.mkdir(mode=0o755)
        for relative, data in records.items():
            target = tree / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            target.chmod(0o644)
        for root, dirs, _ in os.walk(tree):
            for name in dirs:
                (Path(root) / name).chmod(0o755)
        tree.rename(RELEASE)


def nginx_reload():
    result = run('/usr/sbin/nginx', '-t')
    if b'conflicting server name "h5.olume.cn"' in result.stderr:
        raise RuntimeError('An existing nginx vhost already claims h5.olume.cn')
    run(SYSTEMCTL, 'reload', 'nginx.service')


def probe(host, path, status, *, port=443, headers=()):
    scheme = 'https' if port == 443 else 'http'
    args = [f'{scheme}://{host}:{port}{path}', '--noproxy', '*', '--silent', '--show-error',
            '--max-time', '6', '--output', '/dev/null', '--write-out', '%{http_code}']
    if host != '127.0.0.1':
        args += ['--resolve', f'{host}:{port}:127.0.0.1']
    for header in headers:
        args += ['--header', header]
    code = run('/usr/bin/curl', *args).stdout.decode('ascii')
    if code != str(status):
        raise RuntimeError(f'Unexpected HTTP {code} for {host}{path}')


def wait_ready(check, timeout=12):
    # reload 只发送信号，旧 worker 可能短暂按默认 vhost 返回 301。
    deadline = time.monotonic() + timeout
    while True:
        try:
            check()
            return
        except (RuntimeError, subprocess.CalledProcessError):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise
            time.sleep(min(0.25, remaining))


def baseline():
    for unit in SERVICES:
        if not active(unit):
            raise RuntimeError(f'{unit} is inactive')
    probe('c.olume.cn', '/healthz', 200)


def active(unit):
    return run(SYSTEMCTL, 'is-active', '--quiet', unit, checked=False).returncode == 0


def enabled(unit):
    return run(SYSTEMCTL, 'is-enabled', '--quiet', unit, checked=False).returncode == 0


def check_h5_listener():
    main = run(SYSTEMCTL, 'show', '--property=MainPID', '--value', H5_UNIT).stdout.decode().strip()
    if not main.isdecimal() or int(main) < 2:
        raise RuntimeError('H5 process is not running')
    status = Path(f'/proc/{main}/status').read_text()
    uid = re.search(r'^Uid:\s+\d+\s+(\d+)', status, re.M)
    sockets = run('/usr/bin/ss', '-Hlnpt', 'sport = :4180').stdout.decode().splitlines()
    if not uid or uid[1] == '0' or len(sockets) != 1 or (
        sockets[0].split()[3] != '127.0.0.1:4180' or f'pid={main},' not in sockets[0]
    ):
        raise RuntimeError('H5 listener must be the unprivileged systemd service on 127.0.0.1:4180')


def snapshot(tls):
    config = managed(SITE, (BOOTSTRAP, tls))
    linked = LINK.is_symlink() and os.readlink(LINK) == str(SITE)
    if (LINK.exists() or LINK.is_symlink()) and (not linked or config is None):
        raise RuntimeError('H5 nginx link is not controlled by this installer')
    unit_files = {name: managed(UNIT_DIR / name, (value,)) for name, value in UNITS.items()}
    statuses = {name: (active(name), enabled(name)) for name in (H5_UNIT, TIMER)}
    if any((running or on_boot) and unit_files[name] is None for name, (running, on_boot) in statuses.items()):
        raise RuntimeError('Existing H5 systemd unit collides with the installer')
    return config, linked, unit_files, statuses


def restore_site(config, linked):
    if config is None:
        SITE.unlink(missing_ok=True)
    else:
        write(SITE, config)
    if linked:
        if not LINK.is_symlink():
            LINK.symlink_to(SITE)
    else:
        LINK.unlink(missing_ok=True)
    nginx_reload()


def restore_units(files, statuses):
    for name, (running, on_boot) in statuses.items():
        if not running and active(name):
            run(SYSTEMCTL, 'stop', name)
        if not on_boot and enabled(name):
            run(SYSTEMCTL, 'disable', name)
    for name, content in files.items():
        if content is None:
            (UNIT_DIR / name).unlink(missing_ok=True)
        else:
            write(UNIT_DIR / name, content)
    run(SYSTEMCTL, 'daemon-reload')
    for name, (running, on_boot) in statuses.items():
        if on_boot and not enabled(name):
            run(SYSTEMCTL, 'enable', name)
        if running and not active(name):
            run(SYSTEMCTL, 'start', name)


def root_directory(path, mode=0o700, create=False):
    if create:
        path.mkdir(mode=mode, exist_ok=True)
    meta = path.lstat()
    if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022:
        raise RuntimeError('Unexpected ACME directory ownership or permissions')


def account_file(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
        meta = os.fstat(source.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022 or meta.st_size > 65_536:
            raise RuntimeError('Unexpected ACME account file')
        return source.read()


def reuse_acme_account():
    renewal = account_file(EXISTING_CERT_CONFIG / 'renewal/c.olume.cn.conf').decode('utf-8')
    settings = renewal.partition('[renewalparams]')[2].partition('[[')[0]
    account = re.findall(r'^account\s*=\s*([a-f0-9]{32})\s*$', settings, re.M)
    servers = re.findall(r'^server[ \t]*=[ \t]*([^\r\n]+)', settings, re.M)
    if len(account) != 1 or (servers and servers != [ACME_SERVER]):
        raise RuntimeError('The existing production ACME account is unavailable')
    account_id = account[0]
    names = ('meta.json', 'regr.json', 'private_key.json')
    origin = EXISTING_CERT_CONFIG / ACME_ACCOUNTS / account_id
    for parent in (*reversed(tuple(origin.parents)[:4]), origin):
        root_directory(parent)
    files = {name: account_file(origin / name) for name in names}

    target = Path(CERT_CONFIG)
    root_directory(target, create=True)
    for part in ACME_ACCOUNTS.parts:
        target /= part
        root_directory(target, create=True)
    existing = target / account_id
    if existing.exists() or existing.is_symlink():
        root_directory(existing)
        if any(not account_file(existing / name) for name in names) or (
            account_file(existing / 'private_key.json') != files['private_key.json']
        ):
            raise RuntimeError('The isolated ACME account differs from the existing account')
    else:
        with tempfile.TemporaryDirectory(dir=target, prefix='.import-account-') as scratch:
            copy = Path(scratch) / account_id
            copy.mkdir(mode=0o700)
            for name, data in files.items():
                file = copy / name
                file.touch(mode=0o600, exist_ok=False)
                file.write_bytes(data)
            copy.rename(existing)
    return account_id


def issue(account):
    cert = Path(CERT_CONFIG) / 'live' / DOMAIN / 'fullchain.pem'
    if cert.is_file() and run('/usr/bin/openssl', 'x509', '-in', str(cert), '-checkend', '86400',
                              '-noout', checked=False).returncode == 0:
        return False
    # 独立 Certbot 目录不会触发既有 TURN 证书 hook，显式绑定已有 ACME 账户。
    run(CERT, 'certonly', '--non-interactive', '--webroot', '-w', ACME, *CERT_OPTS,
        '--server', ACME_SERVER, '--account', account, '--cert-name', DOMAIN, '-d', DOMAIN)
    return True


def check_loopback():
    headers = ('Host: h5.olume.cn', 'X-Forwarded-Proto: https')
    probe('127.0.0.1', '/', 200, port=4180, headers=(*headers, 'Accept: text/html'))
    probe('127.0.0.1', '/api/olume-pilot/session', 401, port=4180, headers=headers)
    check_h5_listener()


def check_tls_site():
    probe(DOMAIN, '/', 308, port=80)
    probe(DOMAIN, '/api/olume-pilot/session', 401)
    probe(DOMAIN, '/auth/start', 303)


def install(tls):
    previous = snapshot(tls)
    account = reuse_acme_account()
    publish_files(read_release())
    try:
        if previous[:2] != (tls, True):
            restore_site(BOOTSTRAP, True)
            wait_ready(lambda: probe(DOMAIN, '/', 503, port=80))
        renewed = issue(account)
        for name, content in UNITS.items():
            if previous[2][name] != content:
                write(UNIT_DIR / name, content)
        run(SYSTEMCTL, 'daemon-reload')
        run(SYSTEMCTL, 'start', H5_UNIT)
        wait_ready(check_loopback)
        if previous[:2] != (tls, True) or renewed:
            restore_site(tls, True)
        wait_ready(check_tls_site)
        baseline()
        run(SYSTEMCTL, 'enable', H5_UNIT)
        run(SYSTEMCTL, 'enable', '--now', TIMER)
    except Exception:
        try:
            restore_site(*previous[:2])
        finally:
            restore_units(*previous[2:])
        raise


def rollback(tls):
    previous = snapshot(tls)
    try:
        if previous[0] is not None:
            restore_site(None, False)
        restore_units(dict.fromkeys(UNITS), {name: (False, False) for name in (H5_UNIT, TIMER)})
        baseline()
    except Exception:
        restore_units(*previous[2:])
        restore_site(*previous[:2])
        raise


def main():
    command = sys.argv[1:]
    tls = fixed_site()
    if command == ['verify-artifacts']:
        read_release()
        return 'H5_ARTIFACTS_VERIFIED'
    if command not in (['install'], ['rollback']):
        raise RuntimeError('Use install or rollback')
    if os.geteuid() != 0:
        raise RuntimeError('A system administrator must run installation or rollback')
    os.umask(0o022)
    with open('/run/lock/olume-h5-deploy.lock', 'w') as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        baseline()
        if command[0] == 'install':
            install(tls)
            return 'H5_INSTALL_VERIFIED'
        rollback(tls)
        return 'H5_ROLLBACK_VERIFIED'


if __name__ == '__main__':
    try:
        print(main())
    except subprocess.CalledProcessError as exc:
        sys.exit(f'H5 deployment command failed: {Path(exc.cmd[0]).name} exit {exc.returncode}')
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
        sys.exit(f'H5 deployment stopped: {exc}')
