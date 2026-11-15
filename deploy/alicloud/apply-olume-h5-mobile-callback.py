#!/usr/bin/python3 -I
"""经固定云36在国内开启或撤销 m.olume.cn 的额外 Web 回跳。"""
import fcntl
import grp
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import urlopen
from uuid import uuid4

RELEASE = Path('/opt/olume-cloud/releases/0.1.36-30ffd3cf')
MANIFEST_SHA = 'e63f4d9b04068dcbed211fcb77aad1a87befe6ec4295156ab82c7c5efb11c160'
BASE_HELPER = 'deploy/alicloud/apply-cloud35-domestic-config.py'
BASE_HELPER_SHA = '9578a7e44c82d2cd9d03c8a784b5690c9bf0c003bf956e6853fd0974309a13fe'
KEY = 'OLUME_ACCOUNT_WEB_CALLBACK_SECONDARY_URL'
ORIGINAL = 'https://h5.olume.cn/auth/callback'
MOBILE = 'https://m.olume.cn/auth/callback'


def verified(path, digest):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 16 * 1024 * 1024:
            raise RuntimeError('INVALID_RELEASE_FILE')
        data = source.read(16 * 1024 * 1024 + 1)
    if hashlib.sha256(data).hexdigest() != digest:
        raise RuntimeError('FIXED_RELEASE_SHA_MISMATCH')
    return data


def request(uri):
    query = urlencode({'device_id': str(uuid4()), 'client_type': 'web', 'client_state': str(uuid4()),
                       'code_challenge': 'A' * 43, 'code_challenge_method': 'S256', 'redirect_uri': uri})
    try:
        with urlopen('https://c.olume.cn/api/auth/account/authorize?' + query, timeout=4) as response:
            csp = response.headers['Content-Security-Policy'] or ''
            return response.status, f"form-action 'self' {uri};" in csp and (
                MOBILE if uri == ORIGINAL else ORIGINAL) not in csp
    except HTTPError as error:
        return error.code, False


def check_public(enabled):
    expected = (200, True) if enabled else (400, False)
    for _ in range(5):
        try:
            if request(ORIGINAL) == (200, True) and request(MOBILE) == expected:
                return
        except (OSError, URLError):
            pass
        time.sleep(0.5)
    raise RuntimeError('PUBLIC_CALLBACK_TRANSITION_FAILED')


def check_mobile_home(base):
    result = base['cmd']('/usr/bin/curl', '-fsS', '--max-time', '8',
                         '-H', 'Accept: text/html', 'https://m.olume.cn/')
    base['require'](result.returncode == 0 and b'OLUME' in result.stdout,
                    'MOBILE_H5_HTTPS_NOT_READY')


def main():
    os.umask(0o077)
    if os.geteuid() != 0 or sys.argv[1:] not in (['enable'], ['disable']):
        raise RuntimeError('OPERATOR_CONSOLE_AND_ACTION_REQUIRED')
    enabled = sys.argv[1] == 'enable'
    if Path('/opt/olume-cloud/current').resolve(strict=True) != RELEASE:
        raise RuntimeError('CLOUD36_NOT_CURRENT')
    manifest = json.loads(verified(RELEASE / 'release.json', MANIFEST_SHA))
    for name in ('operations.mjs', 'apps/account-service/src/operations-cli.mjs'):
        verified(RELEASE / name, manifest['files'][name])
    base = {'__name__': 'olume_fixed_maintenance'}
    exec(compile(verified(RELEASE / BASE_HELPER, BASE_HELPER_SHA), BASE_HELPER, 'exec'), base)
    apply(base, enabled)


def apply(base, enabled):
    config = base['CONFIG']
    cmd, require = base['cmd'], base['require']
    group = grp.getgrnam('olume').gr_gid
    parent = config.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and parent.st_gid == group
            and stat.S_IMODE(parent.st_mode) == 0o750, 'UNAPPROVED_CONFIG_DIRECTORY')
    with os.fdopen(os.open(config.with_name('.cloud35-domestic.lock'), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), 'rb') as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        require((RELEASE.parent.parent / 'current').resolve(strict=True) == RELEASE, 'CLOUD36_NOT_CURRENT')
        user = cmd(base['SYSTEMCTL'], 'show', '-P', 'User', 'olume-cloud.service')
        require(user.returncode == 0 and user.stdout.strip() == b'olume', 'CLOUD_USER_MISMATCH')
        info = config.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_gid == group
                and stat.S_IMODE(info.st_mode) == 0o640 and info.st_nlink == 1
                and 0 < info.st_size <= 65536, 'UNAPPROVED_CLOUD_ENV')
        old = config.read_bytes()
        new = base['set_fields'](old.decode(), {KEY: MOBILE if enabled else None}).encode()
        base['check_tls_and_health'](h5=True)
        if enabled:
            check_mobile_home(base)
        check_public(enabled if old == new else not enabled)
        if old == new:
            print(json.dumps({'status': 'unchanged', 'mobileCallbackEnabled': enabled}))
            return
        change(base, group, config, old, new, enabled)


def change(base, group, config, old, new, enabled):
    cmd, require, systemctl = base['cmd'], base['require'], base['systemctl']
    stage = Path(tempfile.mkdtemp(prefix='.cloud36-mobile.', dir=config.parent))
    os.chown(stage, 0, group)
    stage.chmod(0o750)
    before, after = stage / 'before.env', stage / 'after.env'
    stopped = installed = False
    try:
        base['write_file'](before, old, group)
        base['write_file'](after, new, group)
        systemctl('stop')
        stopped = True
        for env in (before, after):
            result = cmd(base['RUNUSER'], '-u', 'olume', '--', str(base['RUNTIME']),
                         str(RELEASE / 'operations.mjs'), 'preflight', str(env))
            require(result.returncode == 0, 'CONFIG_PREFLIGHT_BLOCKED')
            report = json.loads(result.stdout)
            require(report.get('status') == 'checked' and report.get('stateCheck') == 'checked'
                    and report.get('region') == 'cn' and report.get('schemaVersion') == 5
                    and report.get('migrationRequired') is False, 'CONFIG_PREFLIGHT_BLOCKED')
        receipt = cmd(base['RUNUSER'], '-u', 'olume', '--', base['BACKUP'], 'create', timeout=180)
        require(receipt.returncode == 0, 'COLD_BACKUP_FAILED')
        backup = json.loads(receipt.stdout)
        require(backup.get('status') == 'ok' and backup.get('verified') is True
                and isinstance(backup.get('backupId'), str), 'COLD_BACKUP_UNVERIFIED')
        require(config.read_bytes() == old, 'CLOUD_ENV_CHANGED')
        os.replace(after, config)
        installed = True
        base['sync_parent']()
        systemctl('start')
        base['check_tls_and_health']()
        check_public(enabled)
    except BaseException:
        if installed:
            systemctl('stop')
            os.replace(before, config)
            base['sync_parent']()
        if stopped:
            systemctl('start')
            base['check_tls_and_health']()
        raise
    finally:
        if not installed or not before.exists() or config.read_bytes() == old or sys.exc_info()[0] is None:
            shutil.rmtree(stage)
        else:
            print(json.dumps({'recovery': 'PRIVATE_CONFIG_RETAINED', 'directory': str(stage)}))
    print(json.dumps({'status': 'applied', 'backupId': backup['backupId'], 'mobileCallbackEnabled': enabled}))


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt):
        # 配置、网关与账户信息不能进入日志。
        status = sys.exc_info()[1]
        safe_codes = {'OPERATOR_CONSOLE_AND_ACTION_REQUIRED', 'CLOUD36_NOT_CURRENT', 'FIXED_RELEASE_SHA_MISMATCH',
                      'INVALID_RELEASE_FILE', 'PUBLIC_CALLBACK_TRANSITION_FAILED', 'MOBILE_H5_HTTPS_NOT_READY',
                      'CONFIG_PREFLIGHT_BLOCKED', 'COLD_BACKUP_FAILED', 'COLD_BACKUP_UNVERIFIED', 'CLOUD_ENV_CHANGED',
                      'UNAPPROVED_CONFIG_DIRECTORY', 'UNAPPROVED_CLOUD_ENV', 'CLOUD_USER_MISMATCH', 'H5_HTTPS_NOT_READY'}
        print(json.dumps({'status': 'blocked', 'reason': str(status) if str(status) in safe_codes else 'MOBILE_CALLBACK_APPLY_FAILED'}))
        sys.exit(1)
