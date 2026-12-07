#!/usr/bin/python3 -I
"""深圳模型双槽位管理。Linux 管理员通过固定发行材料运行。"""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time

RELEASE = '0.1.49-7a3687519b'
PRIMARY_RELEASE = '0.1.46-c15965f7'
MANIFEST_SHA = '077d0581b7e32bea7714785092d82d8bb3597f164be5cefe37cce0f1acadc4e3'
UNIT_SHA = 'ebb1da00c151857cb0825140c6557e2134efd09bf9b8bd1d988f6bf31685f5ab'
RENDERER_SHA = '72bb55fa7330c8e9982b9990bef21c3c400f4794d52df4ce4dccfb5dfda4e4a8'
HOST = 'iZwz9gf2yiw5gjt5cgmqm6Z'
HOSTNAME = 'c.olume.cn'
MODEL = Path('/opt/olume-model')
STAGE = Path('/root') / ('olume-model-standby-' + RELEASE)
STATE = STAGE / 'cutover-state'
SITE = Path('/etc/nginx/sites-available/olume-cloud')
SITE_LINK = Path('/etc/nginx/sites-enabled/olume-cloud')
STANDBY_UNIT = Path('/etc/systemd/system/olume-model-standby.service')
LOCK = Path('/run/olume-admin.lock')
SLOTS = {'primary': ('olume-model.service', 8790), 'standby': ('olume-model-standby.service', 8795)}
MIB = 1024 * 1024
MODEL_BUDGET = 768 * MIB
BOT_BUDGET = 768 * MIB
SYSTEM_RESERVE = 256 * MIB
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def trusted(path):
    info = path.lstat()
    require(path.resolve(strict=True) == path and info.st_uid == 0 and not info.st_mode & 0o7022
            and (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) and info.st_nlink == 1),
            'PATH_UNTRUSTED')
    return info


def read(path, expected=None):
    info = trusted(path)
    require(stat.S_ISREG(info.st_mode) and info.st_size <= 32 * MIB, 'FILE_UNAPPROVED')
    raw = path.read_bytes()
    require(expected is None or digest(raw) == expected, 'CONTENT_SHA_MISMATCH')
    return raw


def replace(path, raw, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.olume-model-', delete=False) as handle:
        temporary = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), mode)
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
            temporary.replace(path)
            parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
        finally:
            temporary.unlink(missing_ok=True)


def execute(*args, timeout=10):
    process = subprocess.run(args, check=False, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             stdin=subprocess.DEVNULL, cwd='/', env=ENV, timeout=timeout)
    require(process.returncode == 0, 'COMMAND_FAILED:' + Path(args[0]).name)
    return process.stdout.decode()


def ctl(*args, timeout=10):
    return execute('/usr/bin/systemctl', *args, timeout=timeout)


def properties(unit):
    names = 'MainPID,ActiveState,MemoryCurrent,MemoryMax,FragmentPath,DropInPaths'
    return dict(line.split('=', 1) for line in ctl('show', '--all', '-p', names, unit).splitlines())


def require_headroom(extra_model):
    available = next(int(line.split()[1]) * 1024 for line in Path('/proc/meminfo').read_text().splitlines()
                     if line.startswith('MemAvailable:'))
    pressure = Path('/proc/pressure/memory').read_text()
    require(re.search(r'^full avg10=0\.00(?: |$)', pressure, re.MULTILINE), 'MEMORY_PRESSURE_ACTIVE')
    required = SYSTEM_RESERVE + extra_model
    budgets = {'olume-cloud.service': None, 'olume-bot.service': BOT_BUDGET, **{unit: None for unit, _ in SLOTS.values()}}
    for unit, inactive_reserve in budgets.items():
        state = properties(unit)
        if state.get('ActiveState') == 'active':
            cap, current = state.get('MemoryMax', ''), state.get('MemoryCurrent', '')
            require(cap.isdecimal() and current.isdecimal(), 'MEMORY_CAP_UNVERIFIED')
            required += max(0, int(cap) - int(current))
        elif inactive_reserve is not None:
            required += inactive_reserve
    report = {'availableMiB': available // MIB, 'requiredMiB': (required + MIB - 1) // MIB}
    require(available >= required, f"MEMORY_HEADROOM_LOW:{report['availableMiB']}/{report['requiredMiB']}")
    return report


def inspect_staged():
    for root in (MODEL, MODEL / 'releases', STAGE):
        trusted(root)
    release = MODEL / 'releases' / RELEASE
    trusted(release)
    manifest = json.loads(read(release / 'source-release.json', MANIFEST_SHA))
    entries = manifest['files']
    model_files = ['model-gateway.mjs', 'apps/account-service/src/model-gateway-server.mjs', 'LICENSE', 'NOTICE']
    model_files.extend(name for name in entries if name.startswith('licenses/'))
    for name in model_files:
        read(release / name, entries[name])
    read(STAGE / STANDBY_UNIT.name, UNIT_SHA)
    renderer = STAGE / 'prepare-model-worker-install.py'
    namespace = {'__file__': str(renderer), '__name__': '_verified_model_slot_renderer'}
    exec(compile(read(renderer, RENDERER_SHA), str(renderer), 'exec'), namespace)
    return release, namespace['nginx_slot_candidate']


def slot_link(slot, root):
    link = MODEL / ('current' if slot == 'primary' else 'standby')
    require(link.is_symlink() and link.lstat().st_uid == 0 and link.resolve(strict=True) == root, 'MODEL_POINTER_CHANGED')


def probe(port, path, expected, tls=False):
    args = ['/usr/bin/curl', '--noproxy', '*', '--silent', '--max-time', '2', '--output', '/dev/null',
            '--write-out', '%{http_code}']
    if tls:
        args += ['--resolve', HOSTNAME + ':443:127.0.0.1', 'https://' + HOSTNAME + path]
    else:
        args += [f'http://127.0.0.1:{port}' + path]
    try:
        return execute(*args, timeout=3) == str(expected)
    except (ValueError, subprocess.SubprocessError):
        return False


def wait(predicate, message, seconds=12):
    end = time.monotonic() + seconds
    while not predicate():
        require(time.monotonic() < end, message)
        time.sleep(0.2)


def slot_health(slot):
    unit, port = SLOTS[slot]
    state = properties(unit)
    if state['ActiveState'] != 'active' or int(state['MainPID']) <= 1 or state['DropInPaths'] != '':
        return False
    listeners = execute('/usr/bin/ss', '-Hlnpt', f'sport = :{port}').splitlines()
    return (len(listeners) == 1 and listeners[0].split()[3] == f'127.0.0.1:{port}'
            and 'pid=' + state['MainPID'] + ',' in listeners[0]
            and probe(port, '/healthz', 200) and probe(port, '/api/model-access/models?schemaVersion=5', 401))


def open_standby(release):
    site = read(SITE).decode()
    require(site.count('proxy_pass http://127.0.0.1:8790;') == 11
            and 'proxy_pass http://127.0.0.1:8795;' not in site, 'STANDBY_ALREADY_ROUTED')
    slot_link('primary', MODEL / 'releases' / PRIMARY_RELEASE)
    require(slot_health('primary'), 'PRIMARY_NOT_READY')
    already_running = slot_health('standby')
    report = require_headroom(0 if already_running else MODEL_BUDGET)
    if os.path.lexists(STANDBY_UNIT):
        read(STANDBY_UNIT, UNIT_SHA)
    else:
        require(not Path(str(STANDBY_UNIT) + '.d').exists(), 'STANDBY_OVERRIDE_PRESENT')
        replace(STANDBY_UNIT, read(STAGE / STANDBY_UNIT.name, UNIT_SHA), 0o644)
    if not os.path.lexists(MODEL / 'standby'):
        (MODEL / 'standby').symlink_to(release)
    slot_link('standby', release)
    ctl('daemon-reload')
    try:
        ctl('start', SLOTS['standby'][0], timeout=30)
        wait(lambda: slot_health('standby') and probe(8789, '/internal/model-authorize', 401), 'STANDBY_NOT_READY')
    except BaseException:
        if not already_running:
            ctl('stop', SLOTS['standby'][0], timeout=30)
        raise
    return report


def proc_identity(pid):
    try:
        text = Path(f'/proc/{pid}/stat').read_text()
        return [pid, text.rsplit(')', 1)[1].split()[19]]
    except FileNotFoundError:
        return None


def nginx_group():
    pid = int(ctl('show', '-p', 'MainPID', '--value', 'nginx.service'))
    require(pid > 1, 'NGINX_MASTER_UNAVAILABLE')
    master = proc_identity(pid)
    workers = []
    for child in Path(f'/proc/{pid}/task/{pid}/children').read_text().split():
        try:
            command = Path(f'/proc/{child}/cmdline').read_bytes()
        except FileNotFoundError:
            continue
        if command.startswith(b'nginx: worker process'):
            identity = proc_identity(int(child))
            if identity:
                workers.append(identity)
    require(master and workers, 'NGINX_WORKERS_UNAVAILABLE')
    return master, sorted(workers)


def https_listeners():
    line = execute('/usr/bin/ss', '-Hlnpt', 'sport = :443')
    return set(map(int, re.findall(r'pid=(\d+),', line)))


def new_listeners(master, old):
    current, workers = nginx_group()
    require(current == master, 'NGINX_MASTER_CHANGED')
    listening = https_listeners()
    return (any(worker not in old and worker[0] in listening for worker in workers)
            and not any(worker[0] in listening and proc_identity(worker[0]) == worker for worker in old))


def public_edge():
    checks = (('/healthz', 200), ('/api/auth/providers', 200), ('/v1/me', 401),
              ('/api/model-access/models?schemaVersion=5', 401))
    return all(probe(443, path, status, tls=True) for path, status in checks)


def publish(raw, mode):
    replace(SITE, raw, mode)
    execute('/usr/sbin/nginx', '-t')
    ctl('reload', 'nginx.service')


def receipt(target, sha, master, old_workers, state):
    content = {'activeSlot': target, 'nginxSha256': sha, 'master': master,
               'oldWorkers': old_workers, 'state': state}
    replace(STATE / 'transition.json', (json.dumps(content, sort_keys=True) + '\n').encode(), 0o600)


def switch(source, target, renderer):
    require(SITE_LINK.is_symlink() and SITE_LINK.resolve(strict=True) == SITE, 'NGINX_SITE_LINK_UNEXPECTED')
    mode = stat.S_IMODE(trusted(SITE).st_mode)
    old = read(SITE)
    new = renderer(old.decode(), source, target).encode()
    both_running = slot_health(source) and slot_health(target)
    if not both_running and source == 'standby' and slot_health('standby'):
        require_headroom(MODEL_BUDGET)
        ctl('start', SLOTS['primary'][0], timeout=30)
        wait(lambda: slot_health('primary'), 'ROLLBACK_PRIMARY_NOT_READY')
    else:
        require(both_running, 'MODEL_SLOT_NOT_READY')
    if source == 'primary':
        require_headroom(0)
        require(probe(8793, '/readyz', 200), 'BOT_SPLIT_NOT_READY')
    require(probe(8789, '/internal/model-authorize', 401), 'MODEL_BRIDGE_NOT_READY')
    effective = execute('/usr/sbin/nginx', '-T')
    require(not re.search(r'^\s*worker_shutdown_timeout\s+[1-9]', effective, re.MULTILINE),
            'NGINX_FORCED_WORKER_SHUTDOWN')
    master, prior = nginx_group()
    replace(STATE / ('site-' + digest(old) + '.conf'), old, 0o600)
    receipt(target, digest(new), master, prior, 'pending')
    ctl('enable', SLOTS[target][0])
    try:
        publish(new, mode)
        wait(lambda: new_listeners(master, prior) and public_edge(), 'NEW_NGINX_GENERATION_NOT_READY')
        receipt(target, digest(new), master, prior, 'verified')
    except BaseException:
        rollback_master, rollback_prior = nginx_group()
        publish(old, mode)
        wait(lambda: new_listeners(rollback_master, rollback_prior) and public_edge(), 'RESTORED_NGINX_GENERATION_NOT_READY')
        receipt(source, digest(old), rollback_master, rollback_prior, 'verified')
        raise
    return {'activeSlot': target, 'oldWorkers': len(prior), 'retirementPending': True}


def retire(slot, renderer):
    evidence = json.loads(read(STATE / 'transition.json'))
    target = 'standby' if slot == 'primary' else 'primary'
    require(evidence['state'] == 'verified' and evidence['activeSlot'] == target
            and digest(read(SITE)) == evidence['nginxSha256'], 'NGINX_HANDOFF_NOT_VERIFIED')
    renderer(read(SITE).decode(), target, slot)
    master, _ = nginx_group()
    require(master == evidence['master'] and all(proc_identity(pid) != [pid, start] for pid, start in evidence['oldWorkers']),
            'OLD_NGINX_GENERATION_DRAIN_PENDING')
    unit, port = SLOTS[slot]
    require(not execute('/usr/bin/ss', '-Htn', 'state', 'established', f'sport = :{port}').strip(),
            'OLD_MODEL_CONNECTIONS_DRAIN_PENDING')
    require(slot_health(target) and public_edge(), 'ACTIVE_SLOT_NOT_READY')
    ctl('stop', unit, timeout=30)
    ctl('disable', unit)
    return {'retired': slot, 'activeSlot': target}


def main(action):
    require(os.geteuid() == 0 and sys.flags.isolated and os.uname().nodename == HOST, 'HOST_NOT_APPROVED')
    require(action in ('start-standby', 'forward', 'rollback', 'retire-primary', 'retire-standby'), 'ARGUMENTS_UNAPPROVED')
    os.umask(0o077)
    trusted(LOCK.parent)
    with os.fdopen(os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC), 'r') as lock:
        require(stat.S_IMODE(os.fstat(lock.fileno()).st_mode) == 0o600, 'LIFECYCLE_LOCK_UNTRUSTED')
        trusted(LOCK)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        release, renderer = inspect_staged()
        if action == 'start-standby':
            return open_standby(release)
        slot_link('primary', MODEL / 'releases' / PRIMARY_RELEASE)
        slot_link('standby', release)
        STATE.mkdir(mode=0o700, exist_ok=True)
        trusted(STATE)
        if action == 'forward':
            return switch('primary', 'standby', renderer)
        if action == 'rollback':
            return switch('standby', 'primary', renderer)
        return retire(action.removeprefix('retire-'), renderer)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2, 'ARGUMENTS_UNAPPROVED')
        print(json.dumps({'status': 'ok', **main(sys.argv[1])}))
    except (KeyError, ValueError, OSError, subprocess.SubprocessError) as error:
        code = str(error)
        print(json.dumps({'status': 'failed', 'code': code if re.fullmatch(r'[A-Z0-9_:/-]+', code)
                          else 'HANDOFF_BLOCKED'}), file=sys.stderr)
        sys.exit(1)
