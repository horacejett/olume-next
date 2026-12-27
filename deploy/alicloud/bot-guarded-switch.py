"""由固定 SQLite 发布器内嵌。没有独立的命令、环境变量或路径覆盖入口。"""
import ctypes
import json
import os
from pathlib import Path
import pwd
import re
import stat
import struct
import subprocess
import time


DESKTOP = Path('/etc/nginx/snippets/olume-desktop-updates.conf')
NGINX = 'nginx.service'
# 与首次安装器 account_health 和 bot_health 的七项检查逐项一致，测试核对原清单。
HEALTH_PROBES = (
    ('http://127.0.0.1:8787/healthz', 200),
    ('http://127.0.0.1:8787/api/auth/providers', 200),
    ('http://127.0.0.1:8790/healthz', 200),
    ('http://127.0.0.1:8793/healthz', 200),
    ('http://127.0.0.1:8793/readyz', 200),
    ('http://127.0.0.1:8793/v1/me', 401),
    ('http://127.0.0.1:8793/chat-invite/join', 200),
)
FIELDS = ('queued', 'running', 'stopping', 'expired', 'expiredStopping', 'deferred', 'due')
APPROVAL = {'action', 'source', 'target', 'accountRelease', 'accountManifest', 'toolRelease', 'toolManifest',
            'backupId', 'backupManifest', 'validUntil'}


def require(condition, code):
    if not condition:
        raise ValueError(code)


def approved(data, action, source, target):
    require(isinstance(data, dict) and set(data) == APPROVAL and data['action'] == action and
            data['source'] == source.name and data['target'] == target.name and
            type(data['validUntil']) is int and data['validUntil'] > time.time() and
            all(isinstance(data[key], str) for key in APPROVAL - {'validUntil'}) and
            re.fullmatch(r'split-cold-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}', data['backupId']) and
            re.fullmatch(r'[0-9a-f]{64}', data['backupManifest']), 'BACKUP_APPROVAL_INVALID')
    return data


def databases(data, uid):
    identities = []
    for base in (data, data / 'objects'):
        parent = base.lstat()
        require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == uid and not parent.st_mode & 0o077 and
                base.resolve(strict=True) == base, 'BOT_DIRECTORY_INVALID')
        db = (base / 'state.sqlite').lstat()
        require(stat.S_ISREG(db.st_mode) and db.st_uid == uid and db.st_nlink == 1 and db.st_size > 0 and
                not db.st_mode & 0o077, 'BOT_DATABASE_INVALID')
        identities.append([db.st_dev, db.st_ino])
    return identities


def writer(data, uid, pid):
    for base in (data, data / 'objects'):
        path = base / '.writer.lock'
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as handle:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_nlink == 1 and
                    not info.st_mode & 0o077 and handle.read(16) == f'{pid}\n'.encode() and
                    os.path.samestat(info, path.lstat()), 'BOT_LOCK_CHANGED')


def database_marks(data):
    files = [(base / 'state.sqlite').lstat() for base in (data, data / 'objects')]
    return [(f.st_dev, f.st_ino, f.st_size, f.st_mtime_ns, f.st_ctime_ns) for f in files]


class PendingConnections(ValueError):
    def __init__(self, peers):
        super().__init__('BOT_CONNECTION_REMAINS')
        self.peers = peers


def quiet(data, result):
    require(result == dict.fromkeys(FIELDS, 0) and all(type(value) is int for value in result.values()),
            'BOT_WORK_REMAINS')
    for base in (data, data / 'objects'):
        require(not any(os.path.lexists(base / ('state.sqlite' + ext)) for ext in ('-journal', '-wal', '-shm')),
                'SQLITE_STILL_OPEN')
    rows = Path('/proc/net/tcp').read_text().splitlines()[1:]
    bound = [row.split() for row in rows if row.split()[1] == f'0100007F:{8793:04X}' and row.split()[3] != '06']
    listeners = [row for row in bound if row[3] == '0A']
    require(len(listeners) == 1 and listeners[0][4] == '00000000:00000000', 'BOT_CONNECTION_REMAINS')
    pending = [row for row in bound if row[3] != '0A']
    if pending:
        # 只给已接收的本机请求排空机会，不能放行新握手、待读入数据或缺失监听。
        require(all(row[2].startswith('0100007F:') and row[3] in ('01', '04', '05', '08', '09', '0B')
                    and row[4].endswith(':00000000') for row in pending), 'BOT_CONNECTION_REMAINS')
        raise PendingConnections({row[2] for row in pending})


# 子进程在 exec 前已降为账户用户。只传受信任固定源码和路径，密钥内容不离开读取者。
READER = '''
import subprocess, sys
def command(args, timeout):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=timeout, check=True).stdout
mode, node, tool, release, archive, key, first, second, expected = sys.argv[1:]
archive = Path(archive)
os.umask(0o077)
require(archive.resolve(strict=True) == archive and archive.is_dir(), 'BACKUP_PATH_INVALID')
initial = archive_pin(archive)
manifest = archive / 'manifest.enc'
require(0 < manifest.lstat().st_size <= 16 * 1024 * 1024 + 28 and
        sha256(manifest.read_bytes()).hexdigest() == expected, 'MANIFEST_CHANGED')
if mode == 'restore':
    require(prove_readable(command, node, tool, release, archive, key, archive.parent,
                           [Path(first), Path(second)]) == initial, 'BACKUP_CHANGED')
require(archive_pin(archive) == initial, 'BACKUP_CHANGED')
print(initial)
'''


def read_backup(code, user, node, tool, release, archive, key, workers, manifest, restore):
    require(user.pw_uid > 0 and user.pw_gid > 0, 'BACKUP_USER_INVALID')
    args = ['/usr/bin/python3', '-IB', '-', 'restore' if restore else 'pin', node, tool,
            release, archive, key, *workers, manifest]
    result = subprocess.run(args, input=(code + '\n' + READER).encode(), env={'PATH': '/usr/bin:/bin'},
                            cwd='/', stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            user=user.pw_uid, group=user.pw_gid, extra_groups=[], timeout=7500 if restore else 45)
    require(result.returncode == 0 and re.fullmatch(rb'[0-9a-f]{64}\n', result.stdout), 'BACKUP_PROOF_FAILED')
    return result.stdout.strip()


class GateEvents:
    """ctime 可能在同一个文件系统时钟刻度不变。停签至提交间只允许一次移除 admit。"""
    DELETE = 0x200
    WATCH = 0x02 | 0x04 | 0x08 | 0x40 | 0x80 | 0x100 | DELETE | 0x400 | 0x800
    DIRECTORY_NOFOLLOW = 0x01000000 | 0x02000000

    def __init__(self, path):
        self.path = path

    def __enter__(self):
        libc = ctypes.CDLL(None)
        self.fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
        require(self.fd >= 0, 'GATE_WATCH_UNAVAILABLE')
        self.index = libc.inotify_add_watch(self.fd, os.fsencode(self.path), self.WATCH | self.DIRECTORY_NOFOLLOW)
        if self.index < 0:
            os.close(self.fd)
            raise ValueError('GATE_WATCH_UNAVAILABLE')
        return self

    def check(self, *, removed=False):
        try:
            events = os.read(self.fd, 65536)
        except BlockingIOError:
            require(not removed, 'HANDOFF_GATE_EVENT_MISSING')
            return
        watch, mask, _, size = struct.unpack_from('iIII', events)
        require(removed and watch == self.index and mask == self.DELETE and len(events) == 16 + size and
                events[16:].rstrip(b'\0') == b'admit', 'HANDOFF_GATE_EVENT_UNEXPECTED')

    def __exit__(self, *_):
        os.close(self.fd)


class Runtime:
    gate_owner = 0

    def __init__(self, cli, guard, backup, site, cutover, ops, sqlite, plan, split, expected_site, check_lock):
        self.cli, self.guard, self.backup, self.site, self.cutover = cli, guard, backup, site, cutover
        self.ops, self.sqlite, self.plan, self.check_lock = ops, sqlite, plan, check_lock
        self.split = split
        self.old = cli.RELEASES / plan['previous']
        self.new = cli.RELEASES / cli.RELEASE
        self.journal = cli.STAGE / 'handoff.json'
        self.gate = Path(site.GATE)
        self.account, self.bot = ops.identities()
        require(expected_site == site.SPLIT_HASH, 'SPLIT_SITE_CHANGED')
        require(not os.path.lexists(backup.RECEIPT), 'BACKUP_RECOVERY_PENDING')
        ops.trusted(sqlite.DATA.parent)
        ops.trusted(Path(cli.NODE))
        ops.trusted(ops.SITE_LINK.parent)
        require(ops.SITE_LINK.is_symlink() and ops.SITE_LINK.lstat().st_uid == 0 and
                ops.SITE_LINK.resolve(strict=True) == ops.SITE, 'SITE_LINK_UNAPPROVED')

    def generation(self, name, user, uid):
        fields = ('MainPID,FragmentPath,User,ControlGroup,DropInPaths,ActiveState,Job,ControlPID,SubState,'
                  'InvocationID,NeedDaemonReload,Restart')
        raw = self.ops.ctl('show', '--all', '-p', fields, name)
        state = dict(row.split('=', 1) for row in raw.decode().splitlines())
        require(state.get('NeedDaemonReload') == 'no', 'SYSTEMD_RELOAD_PENDING')
        fragment = self.ops.UNIT_DIR / name
        if name == NGINX:
            fragment = Path(state['FragmentPath'])
            require(fragment in (Path('/lib/systemd/system/nginx.service'),
                                 Path('/usr/lib/systemd/system/nginx.service')), 'NGINX_UNIT_INVALID')
        if name == self.cli.BOT:
            require(state.get('Restart') == 'on-failure', 'BOT_RESTART_POLICY_CHANGED')
        return self.guard.running(state, user, fragment, uid)

    def dependencies(self):
        model = pwd.getpwnam('olume-model').pw_uid
        require(model > 0 and model not in (self.account.pw_uid, self.bot.pw_uid), 'MODEL_UID_INVALID')
        return (self.generation(self.ops.CLOUD_UNIT, 'olume', self.account.pw_uid),
                self.generation(self.cli.MODEL, 'olume-model', model), self.generation(NGINX, '', 0))

    def snapshot(self):
        return (*self.dependencies(), self.generation(self.cli.BOT, 'olume-bot', self.bot.pw_uid))

    def active(self):
        # 七项共用三秒，外层 ready_generation 仍核验整轮耗时和前后代次。
        # 并发完成顺序不固定。必须逐地址核验状态及传输结果，不能只看末项退出码。
        args = ['/usr/bin/curl', '--disable', '--noproxy', '*', '--silent', '--max-time', '3',
                '--parallel', '--parallel-immediate', '--parallel-max', str(len(HEALTH_PROBES)),
                '--write-out', '%{url_effective} %{http_code} %{exitcode}\n']
        for url, _ in HEALTH_PROBES:
            args.extend(['--output', '/dev/null', url])
        try:
            results = self.ops.command(args, timeout=3)
        except subprocess.TimeoutExpired as error:
            raise ValueError('SERVICE_PROBE_LATE') from error
        expected = [f'{url} {status} 0'.encode() for url, status in HEALTH_PROBES]
        require(sorted(results.splitlines()) == sorted(expected), 'HEALTH_CHECK_FAILED')

    def workers(self):
        master = self.generation(NGINX, '', 0)[1:]
        require(master == self.master, 'NGINX_MASTER_CHANGED')
        entries = self.guard.workers(master, self.cutover.workers, self.count)
        uid = pwd.getpwnam('www-data').pw_uid
        require(uid > 0 and all(Path(f'/proc/{pid}').stat().st_uid == uid for pid, _ in entries),
                'NGINX_WORKER_UNAPPROVED')
        return entries

    def route(self, endpoint, expected, timeout=1):
        code = self.ops.command(['/usr/bin/curl', '--disable', '--noproxy', '*', '--silent', '--max-time', str(timeout),
                                 '--resolve', 'c.olume.cn:443:127.0.0.1', '--output', '/dev/null',
                                 '--write-out', '%{http_code}', 'https://c.olume.cn' + endpoint], timeout=timeout + 1)
        require(code == str(expected).encode(), 'HANDOFF_ROUTE_UNEXPECTED')

    def backup_proof(self, archive, restore=False):
        backup, account = self.backup, self.account
        backup.trusted(backup.BACKUPS.parent)
        backup.private_file(backup.KEY, account.pw_uid, account.pw_gid, (0o400, 0o600))
        directory = backup.BACKUPS.lstat()
        require(stat.S_ISDIR(directory.st_mode) and directory.st_uid == account.pw_uid and
                directory.st_gid == account.pw_gid and stat.S_IMODE(directory.st_mode) == 0o700,
                'BACKUP_DIRECTORY_UNAPPROVED')
        return read_backup(self.cli.BUNDLE['bot-release-guard.py'], account, self.cli.NODE, self.tool, self.cloud,
                           archive, backup.KEY, (self.old, self.new), self.approval['backupManifest'], restore)

    def recheck(self):
        self.check_lock()
        require(self.cli.verify_installation(self.ops, self.sqlite, self.split) == self.site.SPLIT_HASH,
                'SPLIT_SITE_CHANGED')
        require(self.cli.read_current() == self.source and not os.path.lexists(self.backup.RECEIPT),
                'SOURCE_CHANGED')
        require(approved(json.loads(self.cli.root_file(self.receipt, 4096)), self.action, self.source, self.target)
                == self.approval, 'APPROVAL_CHANGED')
        args = self.approval
        pair = self.backup.verify_releases(args['accountRelease'], args['accountManifest'], self.source.name,
                                           self.plan['previousManifest'] if self.source == self.old else self.cli.ARTIFACT_SHA,
                                           args['toolRelease'], args['toolManifest'])
        self.backup.verify_bot_manifest(self.target, self.target.name,
                                        self.plan['previousManifest'] if self.target == self.old else self.cli.ARTIFACT_SHA)
        return pair

    def identity(self, current):
        pid = self.snapshot()[-1][1]
        require(self.cli.read_current() == current and Path(f'/proc/{pid}/cwd').resolve(strict=True) == current and
                databases(self.sqlite.DATA, self.bot.pw_uid) == self.stores, 'SOURCE_GENERATION_CHANGED')
        writer(self.sqlite.DATA, self.bot.pw_uid, pid)

    def idle(self):
        self.identity(self.source)
        data = self.sqlite.DATA
        result = self.ops.command(['/usr/sbin/runuser', '-u', 'olume-bot', '--', self.cli.NODE,
                                   str(self.new / 'bot-storage.mjs'), 'work-counts', str(data)], timeout=3)
        quiet(data, json.loads(result))

    def site_pair(self, original):
        snippet = self.cli.root_file(DESKTOP) if os.path.lexists(DESKTOP) else None
        candidate = self.site.render(original.decode(), None if snippet is None else snippet.decode(),
                                     catalog=self.cli.module('public-catalog-site.py'))
        return original, candidate.encode()

    def gate_state(self):
        info = self.gate.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == self.gate_owner and stat.S_IMODE(info.st_mode) == 0o711,
                'HANDOFF_GATE_UNTRUSTED')
        entries = set(self.gate.iterdir())
        admit = self.gate / 'admit'
        require(not entries or entries == {admit} and self.cli.root_file(admit, 0) == b'', 'HANDOFF_GATE_CHANGED')
        return info.st_dev, info.st_ino, info.st_ctime_ns, bool(entries)

    def reload(self, data, previous):
        self.check_lock()
        require(self.cli.root_file(self.ops.SITE) == previous, 'SITE_CHANGED')
        old = dict(self.workers())
        self.ops.atomic(self.ops.SITE, data)
        self.ops.nginx_reload()
        self.cutover.wait_worker_departure(self.ops, self.master, old)
        self.pinned = self.workers()
        require(not set(old).intersection(dict(self.pinned)), 'NGINX_WORKER_NOT_REPLACED')

    def gate_check(self, blocked):
        self.check_lock()
        self.events.check()
        require(self.gate_state() == self.marker and self.marker[-1] != blocked and
                self.cli.root_file(self.ops.SITE) == self.candidate and self.workers() == self.pinned,
                'HANDOFF_GATE_CHANGED')
        # 放行的请求需要等待旧 BOT 调度。由 Nginx 就地拒绝的两个 503 仍限定一秒。
        self.route('/v1/me', 503 if blocked else 401, timeout=1 if blocked else 3)
        self.route('/api/oss/presign-put', 503)

    def wait_quiet(self, seconds, blocked):
        start, wall = time.monotonic(), time.time()
        while True:
            self.gate_check(blocked)
            require(self.snapshot() == self.observed, 'SYSTEMD_GENERATION_CHANGED')
            elapsed = min(time.monotonic() - start, time.time() - wall)
            if elapsed >= seconds:
                return
            require(time.monotonic() - start < seconds + 10, 'WALL_CLOCK_CHANGED')
            time.sleep(min(5, seconds - elapsed))

    def wait_for_idle(self):
        # TCP 不能证明 HTTP 方法。仅当两库没有写入、任务计数全零且连接只减不增时等待。
        # 所有连接退场后才开始完整静默窗口。停机前两次复核仍直接调用 idle，绝不重试。
        marks = database_marks(self.sqlite.DATA)
        deadline = time.monotonic() + 3
        peers = None
        while True:
            self.gate_check(True)
            require(self.snapshot() == self.observed, 'SYSTEMD_GENERATION_CHANGED')
            if peers is not None:
                require(time.monotonic() < deadline, 'BOT_CONNECTION_REMAINS')
            remaining = set()
            try:
                self.idle()
            except PendingConnections as pending:
                require(peers is None or pending.peers <= peers, 'BOT_CONNECTION_REMAINS')
                remaining = pending.peers
            require(database_marks(self.sqlite.DATA) == marks, 'BOT_DATABASE_CHANGED')
            if peers is not None or remaining:
                require(time.monotonic() < deadline, 'BOT_CONNECTION_REMAINS')
            if not remaining:
                return
            peers = remaining
            time.sleep(0.15)

    def before_stop(self):
        require(self.recheck() == (self.cloud, self.tool) and self.site_pair(self.original)[1] == self.candidate,
                'INSTALLATION_CHANGED')
        frozen = self.guard.frozen_check(self.check_lock, self.observed, self.snapshot,
                                         lambda: self.gate_check(True), self.active, self.idle,
                                         self.archive, self.pin, pin=self.backup_proof)
        frozen()

    def handoff(self):
        self.gate.mkdir(mode=0o711)
        self.gate.chmod(0o711)
        self.ops.atomic(self.gate / 'admit', b'', 0o600)
        with GateEvents(self.gate) as self.events:
            self.drain()

    def drain(self):
        self.marker = self.gate_state()
        self.reload(self.candidate, self.original)
        self.wait_quiet(306, False)
        (self.gate / 'admit').unlink()
        self.events.check(removed=True)
        self.marker = self.gate_state()
        self.wait_for_idle()
        self.wait_quiet(11, True)
        self.cli.switch(self.action, self.source, self.target, self.ops, self.sqlite, before_stop=self.before_stop)

    def restore(self):
        """中断可能发生在替换站点和 HUP 之间。即使磁盘已是原件，也必须等全部旧 worker 退出。"""
        self.check_lock()
        current = self.cli.read_current()
        require(current in (self.source, self.target) and self.dependencies() == self.observed[:-1],
                'DEPENDENCIES_CHANGED')
        journal = self.cli.read_record()
        if journal and journal['phase'] == 'pending':
            require(journal['action'] == self.action, 'ANOTHER_SWITCH_PENDING')
            if self.ops.service(self.cli.BOT)['ActiveState'] in ('inactive', 'failed'):
                # 只能在已完全停接、原库未换且没有进程时重启来源版。不回写数据。
                require(self.cli.root_file(self.ops.SITE) == self.candidate and
                        (not os.path.lexists(self.gate) or not self.gate_state()[-1]) and
                        databases(self.sqlite.DATA, self.bot.pw_uid) == self.stores, 'STOPPED_SOURCE_UNPROVEN')
                self.route('/v1/me', 503)
                self.route('/api/oss/presign-put', 503)
                self.ops.stopped(self.cli.BOT, 'olume-bot')
                self.ops.no_writer('olume-bot')
                self.sqlite.check_layout(self.sqlite.DATA, True, self.bot)
                self.cli.check_storage(self.ops, self.source, self.sqlite.DATA)
                self.cli.select(self.source, self.ops)
                self.sqlite.start(self.ops)
                current = self.source
        elif current == self.target:
            require(journal == dict(action=self.action, phase='done'), 'TARGET_NOT_CONFIRMED')
        observed = self.guard.ready_generation(self.snapshot, self.active)
        require(observed[:-1] == self.observed[:-1], 'DEPENDENCIES_CHANGED')
        self.identity(current)
        if journal and journal['phase'] == 'pending':
            phase = 'done' if current == self.target else 'recovered'
            self.ops.atomic(self.cli.RECORD, json.dumps(dict(action=self.action, phase=phase)).encode(), 0o600)
        data = self.cli.root_file(self.ops.SITE)
        require(data in (self.candidate, self.original) and self.site_pair(self.original)[1] == self.candidate,
                'SITE_CHANGED')
        if os.path.lexists(self.gate):
            self.gate_state()
        self.reload(self.original, data)
        require(self.guard.ready_generation(self.snapshot, self.active) == observed, 'SYSTEMD_GENERATION_CHANGED')
        self.route('/v1/me', 401)
        self.route('/chat-invite/join', 200)
        self.check_lock()
        if os.path.lexists(self.gate):
            self.gate_state()
            (self.gate / 'admit').unlink(missing_ok=True)
            self.gate.rmdir()
        self.journal.unlink()
        self.ops.fsync_directory(self.cli.STAGE)

    def run(self, operation):
        recovery = operation == 'recover'
        record = json.loads(self.cli.root_file(self.journal, 1024 * 1024)) if recovery else None
        self.action = record['action'] if recovery else operation.removeprefix('check-')
        require(self.action in ('apply', 'rollback'), 'HANDOFF_ACTION_INVALID')
        self.source, self.target = (self.old, self.new) if self.action == 'apply' else (self.new, self.old)
        self.check_lock()
        self.observed = (*self.dependencies(), None)
        self.master = self.observed[-2][1:]
        count = len(self.cutover.workers(self.master))
        self.count = record['workers'] if recovery else count
        self.workers()
        if recovery:
            require(record['source'] == self.source.name and record['target'] == self.target.name,
                    'HANDOFF_PAIR_INVALID')
            self.original, self.candidate = self.site_pair(record['original'].encode())
            self.stores = record['stores']
            self.restore()
            return
        require(not os.path.lexists(self.journal) and not os.path.lexists(self.gate) and
                (self.cli.read_record() or {}).get('phase') != 'pending', 'HANDOFF_RECOVERY_REQUIRED')
        self.original, self.candidate = self.site_pair(self.cli.root_file(self.ops.SITE))
        self.receipt = self.cli.STAGE / ('approved-' + self.action + '.json')
        self.approval = approved(json.loads(self.cli.root_file(self.receipt, 4096)),
                                 self.action, self.source, self.target)
        self.cloud, self.tool = self.recheck()
        self.archive = self.backup.BACKUPS / self.approval['backupId']
        self.pin = self.backup_proof(self.archive, restore=True)
        self.observed = self.guard.ready_generation(self.snapshot, self.active)
        self.stores = databases(self.sqlite.DATA, self.bot.pw_uid)
        self.identity(self.source)
        self.route('/v1/me', 401, timeout=3)
        self.route('/chat-invite/join', 200, timeout=3)
        self.recheck()
        if operation.startswith('check-'):
            return
        record = dict(action=self.action, source=self.source.name, target=self.target.name,
                      workers=self.count, original=self.original.decode(), stores=self.stores)
        self.ops.atomic(self.journal, json.dumps(record).encode(), 0o600)
        try:
            self.handoff()
            require(self.cli.read_current() == self.target, 'SWITCH_INCOMPLETE')
        finally:
            self.restore()
