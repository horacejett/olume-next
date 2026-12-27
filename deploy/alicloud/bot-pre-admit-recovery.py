"""只恢复停接前的原站点。受信宿主提供固定材料和持锁 Runtime，没有独立管理入口。"""
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import time


@dataclass(frozen=True)
class Binding:
    original: str
    candidate: str
    master: int
    bot: int
    retired: int
    serving: frozenset[int]
    front_port: int = 443


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def sockets(pid):
    result = set()
    for fd in Path(f'/proc/{pid}/fd').iterdir():
        dest = os.readlink(fd)
        if dest.startswith('socket:['):
            result.add(dest[8:-1])
    return result


def verify_draining_peer(binding, account_pid):
    """核对已退监听的旧代及其账户连接。TCP 归属不能证明 101 升级或允许切换版本。"""
    raw = Path(f'/proc/{binding.retired}/cmdline').read_bytes().rstrip(b'\0 ')
    require(raw == b'nginx: worker process is shutting down', 'NOT_DRAINING')
    own, account = sockets(binding.retired), sockets(account_pid)
    rows = [line.split() for name in ('tcp', 'tcp6')
            for line in Path('/proc/net', name).read_text().splitlines()[1:]]
    held = [row for row in rows if row[9] in own]
    peer = '0100007F:2253'  # 127.0.0.1:8787
    upstreams = [row for row in held if row[2] == peer]
    clients = [row for row in held if row[1].endswith(f':{binding.front_port:04X}')]
    accepted = {row[2] for row in rows if row[9] in account and row[1] == peer and row[3] == '01'}
    require(len(clients) == len(upstreams) > 0 and len(held) == 2 * len(upstreams)
            and all(row[3] == '01' for row in held)
            and all(row[1] in accepted for row in upstreams), 'UNKNOWN_DRAINING_PEER')


def worker_set(runtime, uid):
    require(runtime.guard.live_pid(runtime.master[0]) == runtime.master, 'MASTER_CHANGED')
    entries = runtime.cutover.workers(runtime.master)
    require(all(ticks and runtime.guard.live_pid(pid) == (pid, ticks)
                and Path(f'/proc/{pid}').stat().st_uid == uid
                for pid, ticks in entries.items()), 'WORKERS_CHANGED')
    return entries


def check_before(runtime, uid, binding):
    before = worker_set(runtime, uid)
    require(binding.serving and binding.retired not in binding.serving and
            set(before) == binding.serving | {binding.retired}, 'WORKERS_CHANGED')
    verify_draining_peer(binding, runtime.observed[0][1])
    require(worker_set(runtime, uid) == before, 'WORKERS_CHANGED')
    return before


def wait_original(runtime, uid, binding, before):
    # 交接代必须全部退出。如有其他新长连接，保留门禁和未结束记录。
    end = time.monotonic() + 15
    while time.monotonic() < end:
        runtime.check_lock()
        entries = worker_set(runtime, uid)
        live = set(entries)
        if not live.intersection(binding.serving) and len(live - {binding.retired}) == len(binding.serving):
            if binding.retired in live:
                require(entries[binding.retired] == before[binding.retired], 'RETIRED_WORKER_CHANGED')
                verify_draining_peer(binding, runtime.observed[0][1])
            return entries
        time.sleep(0.15)
    raise ValueError('WAITING_FOR_HANDOFF_WORKERS')


def restore_site(runtime, handoff, uid, binding, *, execute=False):
    """只处理首次 apply 尚未停接且没有切换记录的状态。完成后仍须使用原恢复流程收尾。"""
    cli, ops = runtime.cli, runtime.ops
    proof = cli.root_file(runtime.journal)
    record = json.loads(proof)
    require(record == dict(action='apply', source=runtime.old.name, target=runtime.new.name,
                           workers=len(binding.serving), original=record['original'], stores=record['stores']),
            'HANDOFF_PAIR_CHANGED')
    original, candidate = runtime.site_pair(record['original'].encode())
    require(sha256(original).hexdigest() == binding.original and sha256(candidate).hexdigest() == binding.candidate,
            'SITE_PIN_CHANGED')
    runtime.stores = record['stores']
    runtime.observed = runtime.guard.ready_generation(runtime.snapshot, runtime.active)
    runtime.master = runtime.observed[-2][1:]
    require(runtime.master[0] == binding.master and runtime.observed[-1][1] == binding.bot, 'SOURCE_PID_CHANGED')
    marker = runtime.gate_state()
    require(marker[-1], 'ADMISSION_CLOSED')

    def verify(site):
        runtime.check_lock()
        require(runtime.snapshot() == runtime.observed and cli.read_record() is None and
                cli.root_file(runtime.journal) == proof, 'HANDOFF_CHANGED')
        runtime.identity(runtime.old)
        require(runtime.gate_state() == marker and cli.root_file(ops.SITE) == site and
                runtime.site_pair(original) == (original, candidate), 'SITE_OR_GATE_CHANGED')
        events.check()

    with handoff.GateEvents(runtime.gate) as events:
        verify(candidate)
        runtime.route('/v1/me', 401, timeout=3)
        runtime.route('/api/oss/presign-put', 503)
        before = check_before(runtime, uid, binding)
        verify(candidate)
        if not execute:
            return
        ops.atomic(ops.SITE, original)
        ops.nginx_reload()
        active = wait_original(runtime, uid, binding, before)
        verify(original)
        require(runtime.guard.ready_generation(runtime.snapshot, runtime.active) == runtime.observed,
                'SERVICES_CHANGED')
        for route, status in [('/v1/me', 401), ('/chat-invite/join', 200), ('/api/oss/presign-put', 401)]:
            runtime.route(route, status, timeout=3)
        verify(original)
        require(worker_set(runtime, uid) == active, 'WORKERS_CHANGED')
