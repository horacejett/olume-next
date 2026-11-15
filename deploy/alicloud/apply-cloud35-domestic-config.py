#!/usr/bin/python3 -I
"""切换已核验云35的国内账户、模型或 H5 回跳配置。由管理员控制台运行。"""
from __future__ import annotations

import fcntl
import grp
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import shutil
import subprocess
import sys
import tempfile
import time

CONFIG = Path('/etc/olume-cloud/cloud.env')
RUNTIME = Path('/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node')
RELEASE = Path('/opt/olume-cloud/releases/0.1.35-2c09bc44d')
CURRENT = RELEASE.parent.parent / 'current'
CHECKER = Path('/home/olume-admin/cloud35-h5-verify.6hYmZN/check-domestic-gateway-transition.mjs')
CHECKER_SHA = 'def679963ae51a5f81c7eebf15ee8cdaa80bddcaf1c990f0ba4b8df207f29246'
CATALOG = CONFIG.with_name('models-cn-cloud35.json')
BACKUP = '/usr/local/libexec/olume-cloud-backup'
SYSTEMCTL = '/usr/bin/systemctl'
RUNUSER = '/usr/sbin/runuser'
CLEAN_ENV = {'PATH': '/usr/sbin:/usr/bin:/bin', 'LANG': 'C'}
GATEWAY_MODE = 'OLUME_GATEWAY_MODE'
GATEWAY_URL = 'OLUME_GATEWAY_URL'
DEPLOYMENT = 'OLUME_GATEWAY_DEPLOYMENT_ID'
MODEL_FILE = 'OLUME_MODEL_CATALOG_FILE'
H5_CALLBACK = 'OLUME_ACCOUNT_WEB_CALLBACK_URL'
MODES = {
    'identity-on': {GATEWAY_MODE: 'identity-only', GATEWAY_URL: 'https://api.olume.cn',
                    DEPLOYMENT: 'olume-cn-next-20261115', MODEL_FILE: None},
    'models-on': {GATEWAY_MODE: 'new-api', MODEL_FILE: str(CATALOG)},
    'models-off': {GATEWAY_MODE: 'identity-only', MODEL_FILE: None},
    'h5-on': {H5_CALLBACK: 'https://h5.olume.cn/auth/callback'},
    'h5-off': {H5_CALLBACK: None},
}
CATALOG_BYTES = (json.dumps({
    'schemaVersion': 5, 'accountTier': 'not_applicable', 'models': [{
        'id': 'deepseek-v4-flash', 'name': 'DeepSeek V4 Flash', 'availability': 'available',
        'contextWindow': 4096, 'agents': ['pi'],
        'perAgent': {'pi': {'wireProtocol': 'openai-completions'}},
    }],
}, indent=2) + '\n').encode()


class RolloutError(Exception):
    pass


def require(condition, code: str) -> None:
    if not condition:
        raise RolloutError(code)


def set_fields(text: str, fields: dict[str, str | None]) -> str:
    """只编辑本次指定的赋值行，其余字节由原始预检二次对照。"""
    assignment = re.compile(r'^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=')
    seen: set[str] = set()
    result = []
    for line in text.splitlines(keepends=True):
        match = assignment.match(line)
        if match and match[1] in fields:
            key = match[1]
            require(key not in seen, 'AMBIGUOUS_ENV_ASSIGNMENT')
            seen.add(key)
            if fields[key] is not None:
                result.append(f'{key}={fields[key]}\n')
        else:
            result.append(line)
    for key, value in fields.items():
        if key not in seen and value is not None:
            if result and not result[-1].endswith('\n'):
                result.append('\n')
            result.append(f'{key}={value}\n')
    return ''.join(result)


def cmd(*args: str, timeout: int = 40) -> subprocess.CompletedProcess:
    return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, check=False,
                          timeout=timeout, env=CLEAN_ENV, cwd='/')


def systemctl(verb: str) -> None:
    require(cmd(SYSTEMCTL, verb, 'olume-cloud.service').returncode == 0, 'SYSTEMD_' + verb.upper())


def check_tls_and_health(h5: bool = False) -> None:
    if h5:
        result = cmd('/usr/bin/curl', '-fsS', '--max-time', '8',
                     '-H', 'Accept: text/html', 'https://h5.olume.cn/')
        require(result.returncode == 0 and b'OLUME' in result.stdout, 'H5_HTTPS_NOT_READY')
        return
    expected = {'status': 'ok', 'region': 'cn'}
    for address in ['http://127.0.0.1:8787/healthz', 'https://c.olume.cn/healthz']:
        for _ in range(8):
            result = cmd('/usr/bin/curl', '-fsS', '--max-time', '3', address)
            if result.returncode == 0:
                try:
                    if json.loads(result.stdout) == expected:
                        break
                except ValueError:
                    pass
            time.sleep(0.4)
        else:
            raise RolloutError('CLOUD_HEALTH_CHECK_FAILED')


def write_file(target: Path, data: bytes, group: int, mode: int = 0o640) -> None:
    with open(target, 'xb') as place:
        os.fchown(place.fileno(), 0, group)
        os.fchmod(place.fileno(), mode)
        place.write(data)
        place.flush()
        os.fsync(place.fileno())


def sync_parent() -> None:
    fd = os.open(CONFIG.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def apply(action: str, group: int, stage: Path) -> dict[str, object]:
    require(CURRENT.resolve(strict=True) == RELEASE, 'CLOUD35_NOT_CURRENT')
    require(cmd(SYSTEMCTL, 'is-active', 'olume-cloud.service').returncode == 0, 'CLOUD_NOT_ACTIVE')
    property_result = cmd(SYSTEMCTL, 'show', '-P', 'User', 'olume-cloud.service')
    require(property_result.returncode == 0 and property_result.stdout.strip() == b'olume', 'CLOUD_USER_MISMATCH')
    info = CONFIG.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_gid == group
            and stat.S_IMODE(info.st_mode) == 0o640 and info.st_nlink == 1
            and 0 < info.st_size <= 65536, 'UNAPPROVED_CLOUD_ENV')
    if action == 'h5-on':
        check_tls_and_health(h5=True)
    old = CONFIG.read_bytes()
    new = set_fields(old.decode(), MODES[action]).encode()
    require(old != new, 'NO_ENV_CHANGE')
    checker = CHECKER.read_bytes()
    require(hashlib.sha256(checker).hexdigest() == CHECKER_SHA, 'CHECKER_SHA_MISMATCH')
    write_file(stage / 'checker.mjs', checker, group)
    write_file(stage / 'before.env', old, group)
    write_file(stage / 'after.env', new, group)
    catalog_created = False
    installed = False
    stopped = False
    try:
        if action == 'models-on':
            if CATALOG.exists() or CATALOG.is_symlink():
                st = CATALOG.lstat()
                require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_gid == group
                        and stat.S_IMODE(st.st_mode) == 0o640 and st.st_nlink == 1
                        and CATALOG.read_bytes() == CATALOG_BYTES, 'CATALOG_CONFLICT')
            else:
                write_file(CATALOG, CATALOG_BYTES, group)
                catalog_created = True
        systemctl('stop')
        stopped = True
        checked = cmd(RUNUSER, '-u', 'olume', '--', str(RUNTIME), str(stage / 'checker.mjs'),
                      *(['--h5-callback'] if action.startswith('h5-') else []),
                      str(RELEASE), str(stage / 'before.env'), str(stage / 'after.env'), timeout=70)
        if checked.returncode:
            details = json.loads(checked.stdout) if checked.stdout else {}
            reason = details.get('reason')
            allowed = {'UNSUPPORTED_TRANSITION', 'BASELINE_CONFIGURATION_CHANGED',
                       'DOMESTIC_BASELINE_REQUIRED', 'DOMESTIC_GATEWAY_REQUIRED',
                       'GATEWAY_IDENTITY_CHANGED', 'MODEL_CATALOG_PHASE_MISMATCH',
                       'DOMESTIC_H5_CALLBACK_TRANSITION_REQUIRED', 'DOMESTIC_H5_STATE_COPY_REQUIRED'}
            raise RolloutError(reason if reason in allowed else 'CONFIG_PREFLIGHT_BLOCKED')
        details = json.loads(checked.stdout)
        require(details.get('status') == 'checked' and details.get('schemaVersion') == 5
                and details.get('release') == '0.1.35', 'CONFIG_PREFLIGHT_BLOCKED')
        receipt = cmd(RUNUSER, '-u', 'olume', '--', BACKUP, 'create', timeout=180)
        require(receipt.returncode == 0, 'COLD_BACKUP_FAILED')
        backup = json.loads(receipt.stdout)
        require(backup.get('status') == 'ok' and backup.get('verified') is True
                and isinstance(backup.get('backupId'), str), 'COLD_BACKUP_UNVERIFIED')
        require(CONFIG.read_bytes() == old, 'CLOUD_ENV_CHANGED')
        os.replace(stage / 'after.env', CONFIG)
        installed = True
        sync_parent()
        systemctl('start')
        check_tls_and_health()
    except BaseException:
        if installed:
            require(cmd(SYSTEMCTL, 'stop', 'olume-cloud.service').returncode == 0, 'ROLLBACK_STOP_FAILED')
            os.replace(stage / 'before.env', CONFIG)
            sync_parent()
        if catalog_created:
            CATALOG.unlink(missing_ok=True)
        if stopped:
            systemctl('start')
            check_tls_and_health()
        raise
    return {'status': 'applied', 'action': action, 'backupId': backup['backupId'],
            'preflight': details}


def main() -> None:
    os.umask(0o077)
    require(os.geteuid() == 0, 'OPERATOR_CONTROL_CONSOLE_REQUIRED')
    require(len(sys.argv) == 2 and sys.argv[1] in MODES, 'INVALID_ACTION')
    group = grp.getgrnam('olume').gr_gid
    parent = CONFIG.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and parent.st_gid == group
            and stat.S_IMODE(parent.st_mode) == 0o750, 'UNAPPROVED_CONFIG_DIRECTORY')
    flags = os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW
    fd = os.open(CONFIG.with_name('.cloud35-domestic.lock'), flags, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        stage = Path(tempfile.mkdtemp(prefix='.cloud35-domestic.', dir=CONFIG.parent))
        os.chown(stage, 0, group)
        stage.chmod(0o750)
        try:
            print(json.dumps(apply(sys.argv[1], group, stage), ensure_ascii=False))
        except BaseException:
            # 若恢复本身中断，私有目录仍保留原配置的可核验字节。
            before = stage / 'before.env'
            if before.exists() and CONFIG.read_bytes() != before.read_bytes():
                print(json.dumps({'recovery': 'PRIVATE_CONFIG_RETAINED', 'directory': str(stage)}))
                raise
            shutil.rmtree(stage)
            raise
        else:
            shutil.rmtree(stage)
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except (KeyboardInterrupt, Exception) as error:
        # 仅输出稳定错误码。禁止回显 env、子进程日志或密钥。
        print(json.dumps({'status': 'blocked', 'reason':
            str(error) if isinstance(error, RolloutError) else 'CLOUD35_CONFIG_FAILED'}))
        sys.exit(1)
