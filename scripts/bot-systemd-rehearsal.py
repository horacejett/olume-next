#!/usr/bin/python3 -I
"""仅由真实发布包的 Linux 回环脚本调用。不接收服务名、管理路径或备份参数。"""
from contextlib import ExitStack, redirect_stdout
from hashlib import sha256
from dataclasses import replace
import http.client
import json
import os
from pathlib import Path
import pwd
import runpy
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
from types import SimpleNamespace


HERE = Path(__file__).resolve().parents[1] / 'deploy/alicloud'
ROOT = Path.cwd()
UID = os.getuid()
NAME = 'olume-synthetic-' + secrets.token_hex(10)
NAMESPACE = f'/proc/{os.getpid()}/ns/net'
DATA = ROOT / 'bot'
CURRENT = ROOT / 'current'
ARCHIVE = ROOT / 'encrypted'
KEY = ROOT / 'synthetic.key'
GATE = ROOT / 'gate'


def load(name):
    return SimpleNamespace(**runpy.run_path(str(HERE / name)))


site = load('bot-handoff-site.py')
backup = load('olume-split-backup.py')
cutover = load('bot-cutover-deployment.py')
prepare = load('prepare-bot-worker-install.py')
installer = prepare.guarded_installer('0.1.55-4cbdccb18', '0' * 64)
namespace = {'__name__': '_fixed_smoke', '__file__': 'switch-bot-sqlite-release.py'}
exec(compile(installer, namespace['__file__'], 'exec'), namespace)
version = SimpleNamespace(**namespace)
handoff = version.module('bot-guarded-switch.py')
guard = version.module('bot-release-guard.py')
migration = load('install-bot-sqlite.py.template')
ops = load('install-bot-worker.py.template')
require = guard.require
command = ops.command


def reject(callback, reason):
    try:
        callback()
    except (ValueError, OSError, subprocess.SubprocessError):
        return
    raise ValueError(reason)


def validate_inputs():
    require(sys.platform == 'linux' and UID == os.geteuid() and UID > 0 and sys.flags.isolated and
            socket.if_nameindex() == [(1, 'lo')], 'NOT_PRIVATE_NAMESPACE')
    require(ROOT.name.startswith('olume-bot-release-smoke-') and ROOT.stat().st_uid == UID and
            ROOT.stat().st_mode & 0o077 == 0 and os.environ.get('TMPDIR') == str(ROOT), 'NOT_WORKSPACE')
    require(MODE in ('--systemd-preflight', '--systemd-original', '--systemd-desktop',
                     '--systemd-cli-apply', '--systemd-cli-rollback') and
            Path(NODE).is_absolute() and CURRENT.resolve(strict=True) == OLD, 'NOT_SYNTHETIC_RELEASE')
    pins = ('544022b09bffd6ede2e00285fcd31ca58218e455bc91ad32b4024b04fee5e91c',
            'be319e1daf723539aa8f53395c6fec2f3da9042d9df699641ee2e162859aa42d',
            '54897c35e791bdccb83f991e45e644f113c916d4c0f09d0ef99b5c1b3eb3d162')
    for directory, pin in zip((ACCOUNT, OLD, NEW), pins):
        require(sha256((directory / 'release.json').read_bytes()).hexdigest() == pin, 'UNVERIFIED_RELEASE')
    os.umask(0o077)


def cold_snapshot():
    owner = pwd.getpwuid(UID)
    duration = time.monotonic() + 45
    copy = ROOT / 'cold-copy'
    require(not os.path.lexists(ROOT / 'account/companions'), 'ALREADY_EMBEDDED')
    migration.check_layout(DATA, True, owner)
    backup.capture_volume(ROOT / 'account', copy, UID, owner, duration)
    backup.capture_volume(DATA, copy / 'companions', UID, owner, duration, companions=True)
    require(any((copy / 'companions/objects/bytes').iterdir()), 'NO_SYNTHETIC_MEDIA')
    KEY.write_text(secrets.token_hex(32))
    tool = NEW / 'full-backup.mjs'
    result = json.loads(command([NODE, tool, 'create', '--release', ACCOUNT, '--config', ROOT / 'account.env',
                                 '--key-file', KEY, '--output', ARCHIVE, '--snapshot-data', copy], timeout=90))
    require(result['status'] == 'ok', 'BACKUP_FAILED')

    def readable(release=ACCOUNT, archive=ARCHIVE):
        return guard.prove_readable(command, NODE, tool, release, archive, KEY, ROOT, [OLD, NEW])

    rejected = ROOT / 'damaged-copy'
    shutil.copytree(ARCHIVE, rejected)
    file = next((rejected / 'files').iterdir())
    file.write_bytes(b'invalid')
    reject(lambda: readable(archive=rejected), 'DAMAGED_BACKUP_ACCEPTED')
    reject(lambda: readable(release=NEW), 'CROSS_VERSION_RESTORE_ACCEPTED')
    return readable(), result['files']


def unit(role):
    require(role in ('account', 'bot', 'model', 'nginx'), 'UNEXPECTED_ROLE')
    return NAME + '-' + role + '.service'


def state(role):
    keys = 'MainPID,FragmentPath,User,NetworkNamespacePath,ControlGroup,DropInPaths,ActiveState,Job,ControlPID,SubState,InvocationID'
    raw = command(['/usr/bin/systemctl', 'show', '--all', '-p', keys, unit(role)])
    result = dict(row.split('=', 1) for row in raw.decode().splitlines())
    require(result.get('NetworkNamespacePath') == NAMESPACE, 'NAMESPACE_CHANGED')
    return result


def generation(role):
    name = unit(role)
    return guard.running(state(role), str(UID), '/run/systemd/transient/' + name, UID)


def stop(role):
    command(['/usr/bin/sudo', '-n', '/usr/bin/systemctl', 'stop', unit(role)], timeout=25)


def start(role, argv, env=None):
    args = ['/usr/bin/sudo', '-n', '/usr/bin/systemd-run', '--quiet', '--collect',
            '--unit=' + unit(role), '--uid=' + str(UID), '--working-directory=' + str(CURRENT if role == 'bot' else ROOT),
            '--property=NetworkNamespacePath=' + NAMESPACE, '--property=RuntimeMaxSec=580',
            '--property=NoNewPrivileges=yes', '--property=UMask=0077', '--property=StandardOutput=null',
            '--property=StandardError=null', '--property=TimeoutStopSec=20', '--property=Type=exec']
    if role == 'bot':
        args += ['--property=Restart=on-failure', '--property=RestartSec=5', '--property=StartLimitBurst=3',
                 '--property=StartLimitIntervalSec=60', '--property=RuntimeDirectory=' + NAME,
                 '--property=RuntimeDirectoryMode=0700']
    if env:
        args.append('--property=EnvironmentFile=' + str(env))
    command([*args, *argv])
    cleanup.callback(stop_if_running, role)
    return generation(role)


def stop_if_running(role):
    status = command(['/usr/bin/systemctl', 'show', '-p', 'LoadState', '--value', unit(role)])
    if status.strip() != b'not-found':
        stop(role)


def probe(port, route, expected, timeout=1):
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    try:
        connection.request('GET', route, headers={'Connection': 'close'})
        response = connection.getresponse()
        require(response.status == expected, 'PROBE_FAILED')
        response.read(4096)
    finally:
        connection.close()


def ready(port, route, code=200):
    end = time.monotonic() + 7
    while True:
        try:
            return probe(port, route, code)
        except (ValueError, OSError):
            if time.monotonic() > end:
                raise
            time.sleep(0.05)


def start_bot():
    launcher = ROOT / 'start-bot-worker.py'
    if not launcher.exists():
        # 只替换合成身份及隔离路径。排他锁、死亡写锁复核和 execv 均走原启动器。
        original = (HERE / 'start-bot-worker.py').read_text()
        original = original.replace("pwd.getpwnam('olume-bot').pw_uid", str(UID))
        original = original.replace('/var/lib/olume-bot/companions', str(DATA))
        original = original.replace('/run/olume-bot', '/run/' + NAME)
        original = original.replace('/opt/olume-bot/current', str(CURRENT))
        launcher.write_text(original)
    identity = start('bot', ['/usr/bin/python3', '-IB', launcher], ROOT / 'bot.env')
    ready(8793, '/readyz')
    return identity


def start_services():
    (ROOT / 'bot.env').write_text(
        'OLUME_BOT_REGION=cn\nOLUME_BOT_PUBLIC_URL=https://c.olume.cn\nOLUME_BOT_STORAGE=sqlite\n'
        f'OLUME_BOT_DATA_DIR={DATA}\nOLUME_BOT_AUTH_BRIDGE_KEY_FILE={ROOT}/bridge.key\n')
    start('account', [NODE, ACCOUNT / 'start.mjs'], ROOT / 'account.env')
    ready(8787, '/healthz')
    start('model', [NODE, '-e', 'require("node:http").createServer((q,r)=>{r.writeHead(401);r.end()}).listen(8790,"127.0.0.1")'])
    ready(8790, '/api/model-access/models', 401)
    start_bot()


def atomic(path, data, mode=0o600):
    pending = path.with_name('.' + secrets.token_hex(10))
    try:
        with pending.open('xb') as output:
            os.fchmod(output.fileno(), mode)
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.replace(pending, path)
        ops.fsync_directory(path.parent)
    finally:
        pending.unlink(missing_ok=True)


def signal_unit(role, sig):
    identity = generation(role)
    fd = os.pidfd_open(identity[1])
    try:
        require(generation(role) == identity, 'UNIT_GENERATION_CHANGED')
        signal.pidfd_send_signal(fd, sig)
    finally:
        os.close(fd)


class Edge:
    def __init__(self):
        self.file = ROOT / 'nginx.conf'
        self.master = None
        self.args = ['/usr/sbin/nginx', '-e', 'stderr', '-p', str(ROOT) + '/', '-c', 'nginx.conf']
        self.ops = SimpleNamespace(require=require, service=lambda _: state('nginx'))
        original = site.baseline()
        snippet = (HERE / 'nginx-desktop-updates.conf').read_text()
        if MODE in ('--systemd-original', '--systemd-cli-rollback'):
            original = original.replace(site.INCLUDE, '')
            snippet = None

        def fixture(source):
            config = site.fixture(source, snippet).replace('worker_processes 1;', 'worker_processes 2;')
            return config.replace('gate/', str(GATE) + '/').encode()

        self.original = fixture(original)
        self.candidate = fixture(site.render(original, snippet))
        GATE.mkdir(mode=0o700)
        (GATE / 'admit').touch()
        (GATE / 'issue').touch()
        self.write(self.original)
        self.master = start('nginx', self.args)[1:]
        ready(18793, '/v1/me', 401)
        self.workers()

    def write(self, config):
        atomic(self.file, config)
        command([*self.args, '-t'])

    def workers(self):
        require(generation('nginx')[1:] == self.master, 'MASTER_CHANGED')
        return guard.workers(self.master, cutover.workers, 2)

    def reload(self, config, timeout=8):
        old = dict(self.workers())
        self.write(config)
        signal_unit('nginx', signal.SIGHUP)
        cutover.wait_worker_departure(self.ops, self.master, old, timeout)
        require(not set(old).intersection(dict(self.workers())), 'WORKER_NOT_REPLACED')

    def test_departure(self):
        # 使用本机合成握手保持一个进程有连接。未发送身份帧，不登录真实服务。
        initial = dict(self.workers())
        with socket.create_connection(('127.0.0.1', 18793), timeout=2) as sock:
            sock.sendall(b'GET /v1/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\n'
                         b'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n'
                         b'Sec-WebSocket-Key: MTIzNDU2Nzg5MGFiY2RlZg==\r\n\r\n')
            require(sock.recv(512).startswith(b'HTTP/1.1 101 '), 'WS_NOT_HELD')
            try:
                self.reload(self.candidate, 0.25)
            except ValueError as error:
                require(str(error) == 'NGINX_OLD_WORKERS_ACTIVE' and
                        any(cutover.identity(pid) == ticks for pid, ticks in initial.items()), 'UNEXPECTED_RELOAD_FAILURE')
            else:
                raise ValueError('ACTIVE_WS_IGNORED')
        cutover.wait_worker_departure(self.ops, self.master, initial, 8)
        self.reload(self.original)
        require(self.file.read_bytes() == self.original, 'SITE_ROLLBACK_FAILED')
        self.reload(self.candidate)
        self.pinned = self.workers()

    def hold(self):
        (GATE / 'issue').unlink()
        probe(18793, '/api/oss/presign-put', 503)
        probe(18793, '/v1/me', 401)
        self.quiet_since = time.monotonic(), time.time()

    def block(self):
        start, wall = self.quiet_since
        require(time.monotonic() - start >= 306 and time.time() - wall >= 306, 'TICKETS_STILL_VALID')
        (GATE / 'admit').unlink()
        self.check()

    def check(self):
        require(not os.path.lexists(GATE / 'admit') and not os.path.lexists(GATE / 'issue') and
                self.file.read_bytes() == self.candidate and self.workers() == self.pinned, 'ADMISSION_CHANGED')
        probe(18793, '/v1/me', 503)
        probe(18793, '/api/oss/presign-put', 503)

    def restore(self):
        require(self.file.read_bytes() == self.candidate and self.workers() == self.pinned, 'ADMISSION_CHANGED')
        probe(8793, '/readyz', 200)
        (GATE / 'admit').touch()
        (GATE / 'issue').touch()
        self.reload(self.original)
        require(self.file.read_bytes() == self.original, 'SITE_NOT_RESTORED')
        probe(18793, '/v1/me', 401)


def test_restart():
    old = generation('bot')
    stores = databases()
    handoff.writer(DATA, UID, old[1])
    signal_unit('bot', signal.SIGKILL)
    until = time.monotonic() + 12
    while True:
        try:
            current = generation('bot')
            if current != old:
                break
        except (ValueError, OSError):
            pass
        require(time.monotonic() < until, 'BOT_NOT_RESTARTED')
        time.sleep(0.1)
    ready(8793, '/readyz')
    handoff.writer(DATA, UID, current[1])
    require(old[0] != current[0] and old[1] != current[1] and databases() == stores,
            'BOT_RESTART_IDENTITY_UNCHANGED')
    count = command(['/usr/bin/systemctl', 'show', '-p', 'NRestarts', '--value', unit('bot')])
    require(count.strip() == b'1', 'BOT_RESTART_COUNT_INVALID')
    observed = iter((old, current))
    reject(lambda: guard.ready_generation(lambda: next(observed), active), 'STALE_RESTART_ACCEPTED')


def test_hung():
    _, pid, _ = generation('bot')
    fd = os.pidfd_open(pid)
    try:
        signal.pidfd_send_signal(fd, signal.SIGSTOP)
        time.sleep(0.05)
        require(state('bot')['ActiveState'] == 'active', 'HUNG_SCENARIO_INVALID')
        reject(lambda: generation('bot'), 'STOPPED_BOT_ACCEPTED')
        reject(lambda: probe(8793, '/readyz', 200, 0.25), 'HUNG_HEALTH_PROBE_ACCEPTED')
    finally:
        signal.pidfd_send_signal(fd, signal.SIGCONT)
        os.close(fd)
    ready(8793, '/readyz')
    require(generation('bot')[1] == pid, 'HUNG_SOURCE_RESTARTED')


def active():
    probe(8787, '/healthz', 200)
    probe(8790, '/api/model-access/models', 401)
    probe(8793, '/readyz', 200)


def snapshot():
    return tuple(generation(role) for role in ('account', 'model', 'bot'))


def databases():
    return handoff.databases(DATA, UID)


def idle():
    migration.check_layout(DATA, True, pwd.getpwuid(UID))
    handoff.writer(DATA, UID, generation('bot')[1])
    observed = json.loads(command([NODE, NEW / 'bot-storage.mjs', 'work-counts', DATA], timeout=2))
    handoff.quiet(DATA, observed)


class Manager:
    """将原发布器的服务操作映射到本轮随机 systemd 单元和普通用户，拒绝其他命令。"""
    atomic = staticmethod(atomic)
    fsync_directory = staticmethod(ops.fsync_directory)
    bot_health = staticmethod(active)
    identities = staticmethod(lambda: (None, pwd.getpwuid(UID)))

    @staticmethod
    def service(name):
        require(name == version.BOT, 'UNEXPECTED_UNIT')
        return state('bot')

    @staticmethod
    def stop(name, user):
        require((name, user) == (version.BOT, str(UID)), 'UNEXPECTED_UNIT')
        stop_if_running('bot')
        require(command(['/usr/bin/systemctl', 'show', '-p', 'LoadState', '--value', unit('bot')]).strip()
                == b'not-found', 'WRITER_STILL_ACTIVE')

    @staticmethod
    def command(argv, timeout):
        require(argv[:4] == ['/usr/sbin/runuser', '-u', 'olume-bot', '--'] and argv[4] == NODE and
                Path(argv[5]) in (OLD / 'bot-storage.mjs', NEW / 'bot-storage.mjs') and
                argv[6:] == ['check', str(DATA)], 'UNEXPECTED_STORAGE_COMMAND')
        return command(argv[4:], timeout=timeout)


def rehearsal(edge, proof, check_lock):
    record = ROOT / 'switch-state.json'
    namespace = version.switch.__globals__
    # 只重定位本轮测试目录。生产的入口及固定安装材料不在临时单元中执行。
    namespace.update(CURRENT=CURRENT, RECORD=record, read_current=lambda: CURRENT.resolve(strict=True),
                     root_file=lambda path, size: path.read_bytes() if path == record else None)
    original = guard.ready_generation(snapshot, active)
    stores = databases()
    wrong = ROOT / 'wrong.env'
    wrong_key = ROOT / 'wrong.key'
    wrong_key.write_text(secrets.token_urlsafe(32))
    wrong.write_text((ROOT / 'bot.env').read_text().replace(str(ROOT / 'bridge.key'), str(wrong_key)))

    def attempt(action, fail=False, reject_after_record=False):
        source, target = (OLD, NEW) if action == 'apply' else (NEW, OLD)
        observed = snapshot()
        require(observed[:2] == original[:2] and databases() == stores, 'STALE_DEPENDENCIES')

        def check_gate():
            edge.check()
            require(CURRENT.resolve(strict=True) == source and databases() == stores, 'SOURCE_GENERATION_CHANGED')

        frozen = guard.frozen_check(check_lock, observed, snapshot, check_gate, active, idle, ARCHIVE, proof)
        invoked = 0

        def before_stop():
            nonlocal invoked
            frozen()
            invoked += 1
            if reject_after_record and invoked == 2:
                raise ValueError('SYNTHETIC_LATE_CHANGE')

        def launch(_):
            if fail and CURRENT.resolve() == target:
                start('bot', [NODE, CURRENT / 'bot-worker.mjs'], wrong)
                ready(8793, '/healthz')
                probe(8793, '/readyz', 503)
                raise ValueError('SYNTHETIC_ACTIVATION_FAILURE')
            start_bot()

        storage = SimpleNamespace(DATA=DATA, check_layout=migration.check_layout, start=launch)
        version.switch(action, source, target, Manager, storage, before_stop=before_stop, service_user=str(UID))
        require(invoked > 0 and databases() == stores and CURRENT.resolve() == target, 'SWITCH_INCOMPLETE')
        require(json.loads(record.read_bytes()) == {'phase': 'done', 'action': action}, 'NO_SWITCH_RECEIPT')
        require(guard.ready_generation(snapshot, active)[:2] == original[:2], 'DEPENDENCY_RESTARTED')
        return frozen

    try:
        attempt('apply', reject_after_record=True)
    except ValueError as error:
        require(str(error) == 'SYNTHETIC_LATE_CHANGE' and snapshot() == original and
                json.loads(record.read_bytes())['phase'] == 'pending', 'LATE_CHANGE_STOPPED_SOURCE')
    else:
        raise ValueError('LATE_CHANGE_IGNORED')
    try:
        attempt('apply', fail=True)
    except ValueError as error:
        require(str(error) == 'SYNTHETIC_ACTIVATION_FAILURE' and CURRENT.resolve() == OLD and
                json.loads(record.read_bytes())['phase'] == 'recovered', 'RECOVERY_FAILED')
        active()
    else:
        raise ValueError('FAILED_CANDIDATE_NOT_RECOVERED')
    stale = attempt('apply')
    reject(stale, 'PREVIOUS_GENERATION_ACCEPTED')
    attempt('rollback')
    reject(stale, 'STALE_PROOF_AFTER_ROLLBACK')
    require(CURRENT.resolve() == OLD and guard.archive_pin(ARCHIVE) == proof, 'ROLLBACK_OR_BACKUP_CHANGED')


class LocalRuntime(handoff.Runtime):
    """完整执行生成器内嵌的交接事务。仅将系统资源映射至本轮临时目录和单元。"""
    gate_owner = UID
    snapshot = staticmethod(lambda: tuple(generation(role) for role in ('account', 'model', 'nginx', 'bot')))
    dependencies = staticmethod(lambda: tuple(generation(role) for role in ('account', 'model', 'nginx')))
    active = staticmethod(active)
    idle = staticmethod(idle)
    route = staticmethod(lambda path, code, timeout=1: probe(18793, path, code, timeout))

    def __init__(self, edge, proof, check_lock):
        self.guard, self.cutover = guard, cutover
        self.edge, self.check_lock = edge, check_lock
        self.ops = SimpleNamespace(SITE=edge.file, atomic=atomic, fsync_directory=ops.fsync_directory,
                                   nginx_reload=self.reload_site, service=edge.ops.service, require=require)
        self.sqlite = SimpleNamespace(DATA=DATA, check_layout=migration.check_layout, start=lambda _: start_bot())
        self.bot = pwd.getpwuid(UID)
        self.old, self.new = OLD, NEW
        self.gate = GATE
        self.journal = ROOT / 'handoff.json'
        self.backup = SimpleNamespace(BACKUPS=ROOT)
        self.proof = proof
        self.archive_name = 'split-cold-20261227T000000Z-' + secrets.token_hex(16)
        self.cli = SimpleNamespace(module=version.module, STAGE=ROOT, RECORD=ROOT / 'switch-state.json', BOT=version.BOT,
                                   read_current=CURRENT.resolve, root_file=lambda path, *args: path.read_bytes(),
                                   switch=self.switch, read_record=version.read_record)
        version.switch.__globals__.update(CURRENT=CURRENT, RECORD=self.cli.RECORD, read_current=CURRENT.resolve,
                                          root_file=self.cli.root_file)
        self.workers = edge.workers
        self.rehearsed = False

    def test_interruption(self):
        # 仅演练在指针写入后启动前失去管理进程的状态，所有单元与文件仍属本轮合成环境。
        self.edge.reload(self.edge.candidate)
        GATE.chmod(0o711)
        for name in ('admit', 'issue'):
            (GATE / name).unlink()
        self.route('/v1/me', 503)
        receipt = dict(action='apply', source=OLD.name, target=NEW.name, workers=2,
                       original=self.edge.original.decode(), stores=databases())
        atomic(self.journal, json.dumps(receipt).encode())
        atomic(self.cli.RECORD, b'{"phase":"pending","action":"apply"}')
        Manager.stop(version.BOT, str(UID))
        version.select(NEW, Manager)

        def stopped(user):
            require(user == 'olume-bot' and state_without_namespace() == b'not-found', 'BOT_NOT_STOPPED')

        def state_without_namespace():
            return command(['/usr/bin/systemctl', 'show', '-p', 'LoadState', '--value', unit('bot')]).strip()

        self.ops.no_writer = stopped
        self.ops.stopped = lambda name, user: stopped(user)
        self.ops.service = lambda name: (dict(ActiveState='inactive') if name == version.BOT and
                                        state_without_namespace() == b'not-found' else state('nginx'))
        self.cli.select = version.select
        self.cli.check_storage = lambda _, source, data: version.check_storage(Manager, source, data)
        atomic(self.journal, json.dumps({**receipt, 'stores': []}).encode())
        reject(lambda: self.run('recover'), 'STALE_STORAGE_ACCEPTED')
        stopped('olume-bot')
        self.route('/v1/me', 503)
        atomic(self.journal, json.dumps(receipt).encode())
        self.run('recover')
        require(CURRENT.resolve() == OLD and self.cli.read_record() == dict(action='apply', phase='recovered') and
                not self.journal.exists() and not GATE.exists(), 'INTERRUPTED_SWITCH_NOT_RECOVERED')
        active()
        self.route('/v1/me', 401)

    def site_pair(self, original):
        require(original == self.edge.original, 'LOCAL_SITE_CHANGED')
        return original, self.edge.candidate

    def reload_site(self):
        command([*self.edge.args, '-t'])
        signal_unit('nginx', signal.SIGHUP)

    def recheck(self):
        self.check_lock()
        require(self.cli.read_current() == self.source and self.approval['backupId'] == self.archive_name,
                'SOURCE_CHANGED')
        return ACCOUNT, NEW / 'full-backup.mjs'

    def backup_proof(self, archive, restore=False):
        require(archive.name == self.archive_name and guard.archive_pin(ARCHIVE) == self.proof, 'BACKUP_CHANGED')
        return self.proof

    def switch(self, action, source, target, manager, sqlite, before_stop):
        self.edge.pinned = self.pinned
        if MODE.startswith('--systemd-cli-'):
            version.switch(action, source, target, Manager, sqlite, before_stop=before_stop, service_user=str(UID))
            self.rehearsed = True
            return
        before_stop()
        rehearsal(self.edge, self.proof, self.check_lock)
        self.rehearsed = True
        raise ValueError('SYNTHETIC_INTERRUPTION_AFTER_ROLLBACK')


def full_run(edge, pin, check_lock):
    edge.restore()
    for name in ('admit', 'issue'):
        (GATE / name).unlink()
    GATE.rmdir()
    runtime = LocalRuntime(edge, pin, check_lock)
    action = 'rollback' if MODE == '--systemd-cli-rollback' else 'apply'
    source, target = (NEW, OLD) if action == 'rollback' else (OLD, NEW)
    if action == 'rollback':
        Manager.stop(version.BOT, str(UID))
        version.select(NEW, Manager)
        start_bot()
    approval = dict(action=action, source=source.name, target=target.name, accountRelease=ACCOUNT.name,
                    accountManifest='a' * 64, toolRelease=NEW.name, toolManifest='b' * 64,
                    backupId=runtime.archive_name, backupManifest='c' * 64, validUntil=int(time.time()) + 1200)
    atomic(ROOT / ('approved-' + action + '.json'), json.dumps(approval).encode())
    runtime.run('check-' + action)
    require(not runtime.journal.exists() and not GATE.exists(), 'CHECK_MUTATED_INGRESS')
    try:
        runtime.run(action)
    except ValueError as error:
        if MODE.startswith('--systemd-cli-') or str(error) != 'SYNTHETIC_INTERRUPTION_AFTER_ROLLBACK':
            raise
    else:
        require(MODE.startswith('--systemd-cli-') and CURRENT.resolve() == target and
                runtime.cli.read_record() == dict(action=action, phase='done'), 'CLI_SWITCH_NOT_COMMITTED')
    require(runtime.rehearsed and not runtime.journal.exists() and not GATE.exists() and
            edge.file.read_bytes() == edge.original, 'ROUTE_OR_RECEIPT_NOT_RESTORED')


def held_peer(edge, old_workers, recovery):
    try:
        edge.reload(edge.candidate, 0.6)
    except ValueError as error:
        require(str(error) == 'NGINX_OLD_WORKERS_ACTIVE', 'UNEXPECTED_RELOAD')
    else:
        raise ValueError('HELD_CONNECTION_MISSING')
    current = set(cutover.workers(edge.master))
    retired = set(old_workers).intersection(current)
    require(len(retired) == 1, 'RETIRED_COUNT')
    return recovery.Binding(sha256(edge.original).hexdigest(), sha256(edge.candidate).hexdigest(),
                            edge.master[0], generation('bot')[1], next(iter(retired)), frozenset(current - retired), 18793)


def test_unfinished_http(edge):
    """普通 HTTP 请求也可能使旧 worker 只剩一对 TCP 连接。这不能证明已升级。"""
    recovery = load('bot-pre-admit-recovery.py')
    old_workers = dict(edge.workers())
    with socket.create_connection(('127.0.0.1', 18793), timeout=2) as sock:
        sock.sendall(b'POST /api/auth/token HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n'
                     b'Content-Length: 2\r\nConnection: close\r\n\r\n{')
        time.sleep(0.2)
        binding = held_peer(edge, old_workers, recovery)
        recovery.verify_draining_peer(binding, generation('account')[1])
        sock.sendall(b'}')
        response = sock.recv(256)
        require(response.startswith(b'HTTP/1.1 4'), 'NOT_NORMAL_HTTP')
    cutover.wait_worker_departure(edge.ops, edge.master, old_workers, 8)
    edge.reload(edge.original)


def test_held_account(edge, pin, check_lock):
    """只在临时网络中复现账户 WebSocket 让旧 Nginx 进程继续退场的情形。"""
    recovery = load('bot-pre-admit-recovery.py')
    runtime = LocalRuntime(edge, pin, check_lock)
    before = runtime.snapshot()
    old_workers = dict(edge.workers())
    GATE.chmod(0o711)
    (GATE / 'issue').unlink()
    (GATE / 'admit').chmod(0o600)
    record = dict(action='apply', source=OLD.name, target=NEW.name, workers=2,
                  original=edge.original.decode(), stores=databases())
    atomic(runtime.journal, json.dumps(record).encode())

    # 测试进程在本轮合成账户启动完成后，经匿名管道交接一次临时身份。只用于本机回环握手。
    token = sys.stdin.buffer.read(16384)
    require(token and b'\n' not in token and b'\r' not in token, 'SYNTHETIC_IDENTITY_REQUIRED')
    with socket.create_connection(('127.0.0.1', 18793), timeout=2) as sock:
        sock.sendall(b'GET /api/device-link/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\n'
                     b'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: MTIzNDU2Nzg5MGFiY2RlZg==\r\n'
                     b'Authorization: Bearer ' + token + b'\r\n\r\n')
        response = sock.makefile('rb')
        with response:
            require(response.readline(128).startswith(b'HTTP/1.1 101 '), 'WS_NOT_UPGRADED')
            headers = http.client.parse_headers(response)
            require(headers.get('Upgrade', '').lower() == 'websocket' and
                    headers.get('Sec-WebSocket-Accept') == 'SKslZF78GCkIO8xvldi3U6oimZ4=', 'WS_HANDSHAKE_INVALID')

            def ping():
                mask = secrets.token_bytes(4)
                challenge = secrets.token_bytes(4)
                sock.sendall(b'\x89\x84' + mask + bytes(a ^ b for a, b in zip(challenge, mask)))
                require(response.read(6) == b'\x8a\x04' + challenge, 'WS_INTERRUPTED')

            ping()
            binding = held_peer(edge, old_workers, recovery)
            probe(18793, '/api/oss/presign-put', 503)
            try:
                runtime.run('recover')
            except ValueError as error:
                require(str(error) == 'NGINX_GENERATION_UNSTABLE', 'UNEXPECTED_RECOVERY_FAILURE')
            else:
                raise ValueError('OLD_CLI_DID_NOT_REJECT')
            ping()

            def reject_restore(reason, proof=binding):
                reject(lambda: recovery.restore_site(runtime, handoff, UID, proof, execute=True), reason)
                require(edge.file.read_bytes() == edge.candidate and runtime.snapshot() == before,
                        'NEGATIVE_MUTATED_ROUTE_OR_SERVICE')

            atomic(runtime.cli.RECORD, b'{"phase":"pending","action":"apply"}')
            reject_restore('PENDING_ACCEPTED')
            runtime.cli.RECORD.unlink()
            atomic(runtime.journal, json.dumps({**record, 'original': record['original'] + ' '}).encode())
            reject_restore('SITE_DRIFT_ACCEPTED')
            atomic(runtime.journal, json.dumps({**record, 'stores': []}).encode())
            reject_restore('DB_DRIFT_ACCEPTED')
            atomic(runtime.journal, json.dumps(record).encode())
            (GATE / 'admit').unlink()
            reject_restore('CLOSED_GATE_ACCEPTED')
            atomic(GATE / 'admit', b'')
            reject_restore('CHANGED_WORKER_ACCEPTED', replace(binding, serving=frozenset({1, 2})))
            reject_restore('UNVERIFIED_CLIENT_ACCEPTED', replace(binding, front_port=1))
            recovery.restore_site(runtime, handoff, UID, binding)
            ping()
            recovery.restore_site(runtime, handoff, UID, binding, execute=True)
            ping()
            require(runtime.journal.exists() and (GATE / 'admit').read_bytes() == b'', 'MARKERS_CHANGED')
            require(runtime.snapshot() == before and CURRENT.resolve() == OLD, 'CHANGED_GENERATION')
    cutover.wait_worker_departure(edge.ops, edge.master, old_workers, 8)
    runtime.run('recover')
    require(edge.file.read_bytes() == edge.original and not GATE.exists() and not runtime.journal.exists(),
            'HANDOFF_CLEANUP_FAILED')
    probe(18793, '/api/oss/presign-put', 401)
    GATE.mkdir(mode=0o700)
    (GATE / 'admit').touch()
    (GATE / 'issue').touch()


def run():
    validate_inputs()
    lock = ROOT / 'synthetic-admin.lock'
    lock.touch(mode=0o600)
    with guard.lifecycle_lock(lock, UID) as check_lock:
        with ExitStack() as other:
            reject(lambda: other.enter_context(guard.lifecycle_lock(lock, UID)), 'DUPLICATE_LOCK_ACCEPTED')
        pin, files = cold_snapshot()
        start_services()
        test_restart()
        edge = Edge()
        if MODE == '--systemd-preflight':
            test_unfinished_http(edge)
            test_held_account(edge, pin, check_lock)
        edge.test_departure()
        edge.hold()
        reject(edge.block, 'EARLY_BLOCK_ACCEPTED')
        test_hung()
        idle()
        if MODE != '--systemd-preflight':
            full_run(edge, pin, check_lock)
        else:
            edge.restore()
            LocalRuntime(edge, pin, check_lock).test_interruption()
    return {'status': 'ok', 'files': files, 'workers': 2, 'hungRejected': True, 'automaticRestart': True,
            'recoveredInterruptedSwitch': MODE == '--systemd-preflight',
            'restoredWithAccountWebSocket': MODE == '--systemd-preflight',
            'profile': MODE, 'switchedAndRestored': MODE in ('--systemd-original', '--systemd-desktop'),
            'guardedSwitch': MODE.startswith('--systemd-cli-')}


if __name__ == '__main__':
    try:
        _, MODE, NODE, account, old, new = sys.argv
        ACCOUNT, OLD, NEW = map(Path, (account, old, new))
        with ExitStack() as cleanup, redirect_stdout(sys.stderr):
            result = run()
        print(json.dumps(result))
    except Exception as error:
        import traceback
        print('隔离演练失败', type(error).__name__,
              str(error) if isinstance(error, ValueError) and str(error).replace('_', '').isalnum() else '',
              [(frame.name, frame.lineno) for frame in traceback.extract_tb(error.__traceback__)], file=sys.stderr)
        sys.exit(1)
