#!/usr/bin/python3 -I
"""保持旧账户运行，跨运维会话等待固定的 Nginx worker 代次自然退出。"""
import json
import os
from pathlib import Path
import subprocess
import time


RECORD = Path('/root/olume-bot-cutover-drain.json')
ROUTE = Path('/run/olume-bot-cutover/route-live')
WATCH = 'olume-bot-cutover-drain-watch'
MAX_PREPARE_SECONDS = 6 * 60 * 60


def boot():
    return Path('/proc/sys/kernel/random/boot_id').read_text('ascii').strip()


def binding(stage, ops):
    return {'source': str(stage), 'artifactSha256': ops.digest(ops.regular(stage / 'artifact.json'))}


def read(ops):
    try:
        ops.trusted(RECORD)
        return json.loads(ops.regular(RECORD, 64 * 1024))
    except FileNotFoundError:
        return None


def save(ops, record):
    ops.atomic(RECORD, (json.dumps(record, sort_keys=True) + '\n').encode(), 0o600)


def timer_active(ops):
    return ops.service(WATCH + '.timer').get('ActiveState') == 'active'


def stop_watch(ops):
    if timer_active(ops):
        ops.ctl('stop', WATCH + '.timer')


def route(ops, enabled):
    if enabled:
        ops.atomic(ROUTE, b'', 0o644)
    else:
        ROUTE.unlink(missing_ok=True)


def remaining(record, control):
    return [pid for pid, start in record['workers'] if control.identity(pid) == start]


def is_live(record):
    return record['boot'] == boot() and time.monotonic_ns() < record['deadline']


def owned(stage, ops, record):
    ops.require(record is not None and record['phase'] == 'prepared' and
                record['binding'] == binding(stage, ops), 'CUTOVER_DRAIN_PREPARATION_MISMATCH')
    return record


def cancel(stage, ops, control, record, reason):
    gate_site = ops.regular(stage / 'nginx.original.conf')
    direct_site = ops.regular(stage / 'nginx.direct-original.conf')
    ops.trusted(ops.SITE)
    ops.require(ops.SITE_LINK.is_symlink() and ops.SITE_LINK.resolve(strict=True) == ops.SITE and
                not os.path.lexists(control.PAUSE) and ops.regular(ops.SITE) in (gate_site, direct_site),
                'CUTOVER_DRAIN_CANCEL_UNSAFE')
    route(ops, False)
    control.set_site(ops, direct_site)
    save(ops, {**record, 'phase': 'cancelled', 'reason': reason})
    stop_watch(ops)
    print(json.dumps({'status': 'cutover_drain_cancelled', 'reason': reason}), flush=True)


def prepare(stage, ops, plan, control):
    record = read(ops)
    ops.require(record is None or record['phase'] in ('cancelled', 'complete'), 'CUTOVER_DRAIN_ALREADY_PENDING')
    ops.require(not timer_active(ops) and not os.path.lexists(ROUTE) and not os.path.lexists(control.PAUSE),
                'CUTOVER_DRAIN_ALREADY_PENDING')
    ops.trusted(ops.SITE)
    ops.require(ops.SITE_LINK.is_symlink() and ops.SITE_LINK.resolve(strict=True) == ops.SITE and
                ops.regular(ops.SITE) == ops.regular(stage / 'nginx.direct-original.conf'), 'CUTOVER_BASELINE_CHANGED')
    original = ops.verify_release(plan['oldRelease'], plan['oldManifest'])
    ops.require(ops.current_path() == original, 'ACCOUNT_CURRENT_CHANGED')
    peer = control.verify_gate(ops, plan)
    account = control.pin_account(ops)
    master = control.unit_identity(ops, 'nginx.service')
    workers = control.workers(master)
    ops.require(workers and all(start is not None for start in workers.values()), 'NGINX_OLD_WORKERS_UNAPPROVED')
    record = {'phase': 'prepared', 'binding': binding(stage, ops), 'boot': boot(),
              'deadline': time.monotonic_ns() + MAX_PREPARE_SECONDS * 10**9, 'master': master,
              'account': account, 'peer': peer, 'workers': list(workers.items())}
    save(ops, record)
    try:
        ops.command(['/usr/bin/systemd-run', '--unit=' + WATCH, '--on-active=1s', '--on-unit-active=4s',
                     '--timer-property=AccuracySec=1s', '--property=TimeoutStartSec=45s',
                     '/usr/bin/python3', '-I', str(stage / 'bot-cutover-deployment.py'), 'watch-drain'], timeout=7)
        ops.require(timer_active(ops), 'CUTOVER_DRAIN_WATCH_UNAVAILABLE')
        control.set_site(ops, ops.regular(stage / 'nginx.original.conf'))
        route(ops, True)
    except BaseException:
        cancel(stage, ops, control, record, 'prepare-failed')
        raise
    print(json.dumps({'status': 'cutover_drain_prepared', 'workers': len(workers),
                      'maximumSeconds': MAX_PREPARE_SECONDS}), flush=True)


def watch(stage, ops, plan, control):
    record = read(ops)
    if record is None or record['phase'] != 'prepared':
        return
    owned(stage, ops, record)
    if not is_live(record):
        cancel(stage, ops, control, record, 'expired-or-rebooted')
        return
    try:
        ops.require(ops.regular(ops.SITE) == ops.regular(stage / 'nginx.original.conf') and
                    not os.path.lexists(control.PAUSE), 'CUTOVER_DRAIN_EDGE_CHANGED')
        ops.require(control.unit_identity(ops, 'nginx.service') == tuple(record['master']), 'NGINX_MASTER_CHANGED')
        ops.require(ops.current_path().name == plan['oldRelease'], 'ACCOUNT_CURRENT_CHANGED')
        current = control.unit_identity(ops, 'olume-cloud.service')
        peer = control.verify_gate(ops, plan)
        if (current != tuple(record['account']) or peer != tuple(record['peer']) or not os.path.lexists(ROUTE)):
            route(ops, False)
            ops.require(ops.verify_release(plan['oldRelease'], plan['oldManifest']) == ops.current_path(),
                        'ACCOUNT_CURRENT_CHANGED')
            account = control.pin_account(ops)
            save(ops, {**record, 'account': account, 'peer': peer})
            route(ops, True)
            print(json.dumps({'status': 'cutover_drain_revalidated'}), flush=True)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        route(ops, False)
        cancel(stage, ops, control, record, 'approved-services-unavailable')
        raise


def before_install(stage, ops, control):
    record = owned(stage, ops, read(ops))
    ops.require(is_live(record) and timer_active(ops) and os.path.lexists(ROUTE), 'CUTOVER_DRAIN_EXPIRED')
    ops.require(control.unit_identity(ops, 'nginx.service') == tuple(record['master']), 'NGINX_MASTER_CHANGED')
    ops.require(not remaining(record, control), 'CUTOVER_DRAIN_WORKERS_STILL_ACTIVE')
    return record
