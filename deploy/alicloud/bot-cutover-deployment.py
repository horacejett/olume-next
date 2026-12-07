#!/usr/bin/python3 -I
"""在停账户前验证旧签发排空，并让固定安装器始终保留临时登录转发。"""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import time


RUNTIME = Path('/run/olume-bot-cutover')
OBSERVATION = Path('/root/olume-cutover-auth-observer-20261207/observation')
ORIGINAL_WORKERS_RETIRED = OBSERVATION.with_name('original-workers-retired')
LOG = Path('/var/log/nginx/olume-cloud-cutover-auth.log')
PEER = Path('/usr/local/libexec/bot-cutover-peer.py')
PAUSE = RUNTIME / 'pause'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def identity(pid):
    try:
        fields = Path(f'/proc/{pid}/stat').read_text('ascii').rsplit(')', 1)[1].split()
        return int(fields[19])
    except (FileNotFoundError, ProcessLookupError):
        return None


def unit_identity(ops, name):
    service = ops.service(name)
    pid = int(service.get('MainPID', '0'))
    ticks = identity(pid) if pid > 1 else None
    ops.require(service.get('ActiveState') == 'active' and not service.get('DropInPaths') and ticks is not None,
                'CUTOVER_UNIT_UNAPPROVED:' + name)
    return pid, ticks


def workers(master):
    pid, _ = master
    raw = Path(f'/proc/{pid}/task/{pid}/children').read_text('ascii').split()
    return {int(child): identity(int(child)) for child in raw}


def wait_worker_departure(ops, master, old, timeout=360):
    deadline = time.monotonic() + timeout
    next_report = 0
    while (now := time.monotonic()) < deadline:
        ops.require(unit_identity(ops, 'nginx.service') == master, 'NGINX_MASTER_CHANGED')
        remaining = [pid for pid, ticks in old.items() if identity(pid) == ticks]
        if not remaining:
            ops.require(bool(workers(master)), 'NGINX_NEW_WORKERS_MISSING')
            return
        if now >= next_report:
            print(json.dumps({'status': 'waiting_for_nginx_workers', 'workers': len(remaining)}), flush=True)
            next_report = now + 15
        time.sleep(min(0.5, deadline - now))
    raise ValueError('NGINX_OLD_WORKERS_ACTIVE')


def check_quiet(stage, ops):
    ops.trusted(OBSERVATION)
    ops.trusted(ORIGINAL_WORKERS_RETIRED)
    raw = ops.regular(OBSERVATION, 96)
    retired_raw = ops.regular(ORIGINAL_WORKERS_RETIRED, 14)
    ops.require(re.fullmatch(rb'[1-9]\d{12} [1-9]\d{0,19}\n?', raw) is not None, 'CUTOVER_OBSERVATION_UNAPPROVED')
    ops.require(re.fullmatch(rb'[1-9]\d{12}\n', retired_raw) is not None, 'CUTOVER_RETIREMENT_UNAPPROVED')
    started, inode = map(int, raw.split())
    observer = load('olm_cutover_observation', stage / 'bot-cutover-auth-observation.py')
    retired = int(retired_raw)
    now = time.time_ns() // 1_000_000
    ops.require(started <= retired <= now - observer.WINDOW_MS, 'ORIGINAL_WORKERS_RETIREMENT_NOT_STABLE')
    result = observer.summarize(LOG, started, inode, now)
    ops.require(result['noCompletedIssuanceInWindow'], 'LEGACY_AUTH_NOT_QUIET')


def pin_account(ops):
    ops.account_health()
    pid, ticks = unit_identity(ops, 'olume-cloud.service')
    ops.require(ops.service('olume-cloud.service').get('User') == 'olume', 'CUTOVER_ACCOUNT_USER_CHANGED')
    ops.atomic(RUNTIME / 'account.json', json.dumps({'pid': pid, 'start_ticks': ticks}).encode(), 0o600)
    return pid, ticks


def set_site(ops, content):
    previous = ops.regular(ops.SITE)
    if previous == content:
        return
    ops.atomic(ops.SITE, content)
    try:
        ops.nginx_reload()
    except BaseException:
        ops.atomic(ops.SITE, previous)
        ops.nginx_reload()
        raise


def verify_gate(ops, plan):
    ops.trusted(RUNTIME)
    for directory, names in (
        (PEER.parent, ('bot-cutover-peer.py', 'bot-cutover-gate.py')),
        (ops.UNIT_DIR, ('olume-bot-cutover-peer.service', 'olume-bot-cutover-gate.service')),
    ):
        for name in names:
            path = directory / name
            ops.trusted(path)
            ops.require(ops.digest(ops.regular(path)) == plan['files'][name], 'CUTOVER_GATE_FILE_CHANGED')
    unit_identity(ops, 'olume-bot-cutover-gate.service')
    return unit_identity(ops, 'olume-bot-cutover-peer.service')


def prove_drained(stage, ops, peer):
    ops.require(unit_identity(ops, 'olume-bot-cutover-peer.service') == peer, 'CUTOVER_PEER_CHANGED')
    result = json.loads(ops.command(['/usr/bin/python3', '-I', str(PEER), 'assert-drained'], timeout=4))
    ops.require(result == {'paused': True, 'active': 0}, 'CUTOVER_GATE_NOT_DRAINED')
    check_quiet(stage, ops)
    ops.require(unit_identity(ops, 'olume-bot-cutover-peer.service') == peer, 'CUTOVER_PEER_CHANGED')


def restore_account_route(stage, ops, plan, original, candidate):
    current = ops.current_path()
    ops.require(current in (original, candidate), 'ACCOUNT_CURRENT_UNAPPROVED')
    ops.verify_release(current.name, plan['manifest'] if current == candidate else plan['oldManifest'])
    if current == candidate:
        ops.bot_health()
    pin_account(ops)
    PAUSE.unlink(missing_ok=True)
    chosen = 'bot' if current == candidate else 'original'
    set_site(ops, ops.regular(stage / f'nginx.direct-{chosen}.conf'))
    print(json.dumps({'status': 'account_route_restored', 'release': current.name}), flush=True)
    return chosen


def deploy(stage, ops, plan, action, drain=None):
    ops.trusted(ops.SITE)
    ops.require(ops.SITE_LINK.is_symlink() and ops.SITE_LINK.resolve(strict=True) == ops.SITE,
                'SITE_LINK_UNAPPROVED')
    before, after = ('original', 'bot') if action == 'install' else ('bot', 'original')
    origin = ops.regular(stage / f'nginx.direct-{before}.conf')
    gate_site = ops.regular(stage / f'nginx.{before}.conf')
    prepared = drain is not None and action == 'install'
    ops.require(ops.regular(ops.SITE) == (gate_site if prepared else origin) and not os.path.lexists(PAUSE),
                'CUTOVER_BASELINE_CHANGED')
    record = drain.before_install(stage, ops, sys.modules[__name__]) if prepared else None
    original = ops.verify_release(plan['oldRelease'], plan['oldManifest'])
    candidate = ops.verify_release(plan['release'], plan['manifest'])
    ops.require(ops.current_path() == (original if action == 'install' else candidate), 'ACCOUNT_CURRENT_CHANGED')
    snapshot = None
    if action == 'install' and 'bot-cutover-cold-snapshot.py' in plan['files']:
        snapshot = load('olm_first_snapshot', stage / 'bot-cutover-cold-snapshot.py')
        config = snapshot.prepare(stage, ops, plan)
    peer = verify_gate(ops, plan)
    if prepared:
        ops.require(peer == tuple(record['peer']) and unit_identity(ops, 'olume-cloud.service') == tuple(record['account']),
                    'CUTOVER_DRAIN_REVALIDATION_REQUIRED')
    check_quiet(stage, ops)
    pin_account(ops)
    phase_started = False
    phase_failed = False
    try:
        if not prepared:
            master = unit_identity(ops, 'nginx.service')
            prior = workers(master)
            ops.require(bool(prior) and all(ticks is not None for ticks in prior.values()), 'NGINX_OLD_WORKERS_UNAPPROVED')
            if drain is not None:
                drain.route(ops, True)
            set_site(ops, gate_site)
            wait_worker_departure(ops, master, prior)
        ops.atomic(PAUSE, b'', 0o600)
        prove_drained(stage, ops, peer)
        if prepared:
            drain.save(ops, {**record, 'phase': 'committing'})
        phase_started = True
        # 在创建持久安装目录前通过门禁。同一运维锁内，暂停及旧 worker 退场保持有效。
        if snapshot is not None:
            ops.install(stage, plan, capture_for_backup=lambda fixed: snapshot.capture(fixed, ops, config))
        else:
            {'install': ops.install, 'rollback': ops.rollback}[action](stage, plan)
    except BaseException:
        phase_failed = True
        raise
    finally:
        if not phase_started:
            PAUSE.unlink(missing_ok=True)
            if not prepared:
                set_site(ops, origin)
                if drain is not None:
                    drain.route(ops, False)
        else:
            try:
                chosen = restore_account_route(stage, ops, plan, original, candidate)
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as recovery_error:
                if not phase_failed:
                    raise
                print(json.dumps({'status': 'cutover_recovery_failed', 'reason': error_code(recovery_error)}), file=sys.stderr)
            else:
                if drain is not None:
                    drain.route(ops, False)
                if prepared:
                    drain.save(ops, {**record, 'phase': 'complete', 'result': chosen})
                    drain.stop_watch(ops)
                if not phase_failed:
                    ops.status('https://c.olume.cn/api/model-access/models', 401)
                if chosen != after and not phase_failed:
                    raise ValueError('CUTOVER_ROLLED_BACK')
    if snapshot is not None:
        snapshot.finalize(ops.STAGE, ops, plan, original)


def resume_backup(stage, ops, plan):
    ops.require('bot-cutover-cold-snapshot.py' in plan['files'], 'SNAPSHOT_MODE_UNAVAILABLE')
    snapshot = load('olm_first_snapshot', stage / 'bot-cutover-cold-snapshot.py')
    original = ops.verify_release(plan['oldRelease'], plan['oldManifest'])
    candidate = ops.verify_release(plan['release'], plan['manifest'])
    ops.require(ops.current_path() in (original, candidate) and not os.path.lexists(PAUSE), 'ACCOUNT_CURRENT_CHANGED')
    ops.account_health()
    snapshot.finalize(stage, ops, plan, original)


def main():
    allowed = ('install', 'rollback', 'resume-backup', 'prepare-drain', 'watch-drain', 'cancel-drain', 'drain-status')
    if sys.platform != 'linux' or not sys.flags.isolated or os.getuid() != 0 or os.geteuid() != 0 or len(sys.argv) != 2 or sys.argv[1] not in allowed:
        raise SystemExit('CUTOVER_USAGE_DISALLOWED')
    stage = Path(__file__).absolute().parent
    for path in (*reversed(stage.parents), stage, stage / 'install-bot-worker.py'):
        info = path.lstat()
        if info.st_uid != 0 or info.st_mode & 0o022 or stat.S_ISLNK(info.st_mode):
            raise PermissionError('CUTOVER_STAGE_UNAPPROVED')
    ops = load('olm_fixed_install', stage / 'install-bot-worker.py')
    action = sys.argv[1]
    ops.require(action not in ('rollback', 'resume-backup') or stage == ops.STAGE, 'INSTALLED_TOOL_REQUIRED')
    os.umask(0o022)
    lock_fd = os.open('/run/olume-admin.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    with os.fdopen(lock_fd, 'wb') as lock:
        info = os.fstat(lock.fileno())
        ops.require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1 and not info.st_mode & 0o077,
                    'LIFECYCLE_LOCK_UNTRUSTED')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if action == 'watch-drain':
                return
            raise
        watch_files = ('bot-cutover-drain.py', 'nginx.original.conf', 'nginx.direct-original.conf')
        plan = ops.verify(stage, watch_files) if action == 'watch-drain' else ops.verify(stage)
        drain = load('olm_edge_drain', stage / 'bot-cutover-drain.py') if 'bot-cutover-drain.py' in plan['files'] else None
        if action == 'resume-backup':
            resume_backup(stage, ops, plan)
        elif action in ('install', 'rollback'):
            deploy(stage, ops, plan, action, drain)
        else:
            ops.require(drain is not None, 'ASYNC_DRAIN_UNAVAILABLE')
            control = sys.modules[__name__]
            if action == 'prepare-drain':
                drain.prepare(stage, ops, plan, control)
            elif action == 'watch-drain':
                drain.watch(stage, ops, plan, control)
            else:
                record = drain.read(ops)
                if action == 'cancel-drain':
                    record = drain.owned(stage, ops, record)
                    drain.cancel(stage, ops, control, record, 'operator-cancelled')
                else:
                    ops.require(record is not None and record['binding'] == drain.binding(stage, ops),
                                'CUTOVER_DRAIN_PREPARATION_MISMATCH')
                    print(json.dumps({'status': record['phase'], 'workers': len(drain.remaining(record, control)),
                                      'withinDeadline': drain.is_live(record)}), flush=True)


def error_code(error):
    reason = error.args[0] if isinstance(error, (ValueError, RuntimeError)) and error.args else ''
    return reason if isinstance(reason, str) and re.fullmatch(r'[A-Z_:/a-z0-9.-]+', reason) else 'BOT_CUTOVER_FAILED'


if __name__ == '__main__':
    def interrupted(_number, _frame):
        raise InterruptedError

    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(json.dumps({'status': 'failed', 'reason': error_code(error)}), file=sys.stderr)
        sys.exit(1)
