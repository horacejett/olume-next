from contextlib import contextmanager, redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import time
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


HERE = Path(__file__).parent.resolve()
prepare = SimpleNamespace(**runpy.run_path(str(HERE / 'prepare-bot-worker-install.py')))
bundle = prepare.guarded_installer('0.1.55-4cbdccb18', '7' * 64)
scope = dict(__file__='switch-bot-sqlite-release.py', __name__='_test_installer')
exec(compile(bundle, scope['__file__'], 'exec'), scope)
handoff = scope['module']('bot-guarded-switch.py')
guard = scope['module']('bot-release-guard.py')
site = scope['module']('bot-handoff-site.py')


class CatalogHandoffTest(unittest.TestCase):
    def test_oss_handoff_pins_the_exact_download_mode(self):
        base = runpy.run_path(str(HERE / 'bot-handoff-site.py'))['baseline']().encode()
        desktop = (HERE / 'nginx-desktop-updates.conf').read_bytes()
        oss = (HERE / 'nginx-desktop-updates-oss.conf').read_bytes()
        catalog = scope['module']('public-catalog-site.py')
        attached = catalog.render(base, 'attach', oss)
        self.assertEqual(attached, catalog.render(base, 'attach', desktop))
        self.assertEqual(catalog.render(attached, 'detach', oss), base)
        runtime = SimpleNamespace(site=site, cli=SimpleNamespace(module=scope['module'], root_file=Mock()))
        with patch.object(os.path, 'lexists', return_value=True):
            for original in (base, attached):
                runtime.cli.root_file.return_value = oss
                saved, candidate = handoff.Runtime.site_pair(runtime, original)
                self.assertEqual(saved, original)
                self.assertEqual(candidate.count(site.CHECK.encode()), 5)
                self.assertEqual(candidate.count(site.INCLUDE.encode()), 1)
                self.assertEqual(candidate.count(catalog.ROUTE), int(original == attached))
                self.assertEqual(handoff.Runtime.site_pair(runtime, saved)[1], candidate)
                # 原有停机和复原检查均比较 site_pair(...)[1]。中途换为另一合法片段也必须失败。
                runtime.cli.root_file.return_value = desktop
                self.assertNotEqual(handoff.Runtime.site_pair(runtime, saved)[1], candidate)
                runtime.cli.root_file.return_value = oss.replace(b'127.0.0.1:8797', b'127.0.0.1:8798')
                with self.assertRaisesRegex(ValueError, 'DESKTOP_SNIPPET_MISMATCH'):
                    handoff.Runtime.site_pair(runtime, original)

    def test_bundled_switch_preserves_public_catalog_and_checks_original(self):
        base = runpy.run_path(str(HERE / 'bot-handoff-site.py'))['baseline']().encode()
        desktop = (HERE / 'nginx-desktop-updates.conf').read_bytes()
        catalog = scope['module']('public-catalog-site.py')
        cli = SimpleNamespace(module=scope['module'], root_file=lambda _: desktop)
        runtime = SimpleNamespace(site=site, cli=cli)
        for source, snippet in [(base, desktop), (base.replace(site.INCLUDE.encode(), b''), None)]:
            attached = catalog.render(source, 'attach', snippet)
            with self.subTest(desktop=bool(snippet)), patch.object(os.path, 'lexists', return_value=bool(snippet)):
                for original in (attached, source):
                    saved, candidate = handoff.Runtime.site_pair(runtime, original)
                    self.assertEqual(saved, original)
                    self.assertEqual(candidate.count(site.CHECK.encode()), 5)
                    self.assertEqual(candidate.count(catalog.ROUTE), int(original == attached))
                    self.assertEqual(candidate.removeprefix(site.LANES.encode()).replace(site.CHECK.encode(), b''), original)
                for changed in (attached + b' ', attached + catalog.ROUTE, attached.replace(b':8796;', b':8795;'),
                                attached.replace(b':8793;', b':8794;'), attached.replace(b'headers off;', b'headers on;')):
                    self.assertNotEqual(changed, attached)
                    with self.assertRaises(ValueError):
                        handoff.Runtime.site_pair(runtime, changed)
                if snippet:
                    with patch.object(cli, 'root_file', return_value=desktop + b' '), self.assertRaises(ValueError):
                        handoff.Runtime.site_pair(runtime, attached)


class GuardedSwitchTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.old = self.root / '0.1.49-66dd629d0'
        self.new = self.root / '0.1.55-4cbdccb18'
        self.receipt = dict(action='apply', source=self.old.name, target=self.new.name,
                            accountRelease='0.1.49-75d9fe63', toolRelease=self.new.name, accountManifest='1' * 64,
                            toolManifest='2' * 64, backupManifest='3' * 64, validUntil=int(time.time()) + 450,
                            backupId='split-cold-20261227T000000Z-' + 'a' * 32)
        self.runtime = object.__new__(handoff.Runtime)

    def test_parallel_health_reuses_all_original_targets_and_checks_each_transfer(self):
        ops = runpy.run_path(str(HERE / 'install-bot-worker.py.template'))
        original = []
        with patch.dict(ops['account_health'].__globals__, status=lambda url, code: original.append((url, code))):
            ops['account_health']()
            ops['bot_health']()
        self.assertEqual(tuple(original), handoff.HEALTH_PROBES)
        rows = [f'{url} {code} 0'.encode() for url, code in reversed(original)]
        self.runtime.ops = SimpleNamespace(command=Mock(return_value=b'\n'.join(rows)))
        self.runtime.active()
        for bad in [rows[1:], rows + [rows[0]], rows[1:] + [rows[1]],
                    [rows[0].replace(b' 200 ', b' 503 ')] + rows[1:],
                    [rows[0][:-1] + b'18'] + rows[1:]]:
            self.runtime.ops.command.return_value = b'\n'.join(bad)
            with self.assertRaisesRegex(ValueError, 'HEALTH_CHECK_FAILED'):
                self.runtime.active()

    def test_parallel_curl_real_loopback_and_hung_endpoint(self):
        # 只替换连接目的地。七个 Host、路径、输出、完成状态和命令超时均走发布器原实现。
        expected = dict(handoff.HEALTH_PROBES)
        barrier = threading.Barrier(len(expected), timeout=2)
        hang = threading.Event()
        release = threading.Event()

        class Server(ThreadingHTTPServer):
            request_queue_size = 16

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                url = 'http://' + self.headers['Host'] + self.path
                barrier.wait()
                if hang.is_set() and self.path == '/readyz':
                    release.wait(5)
                    return
                self.send_response_only(expected[url])
                self.end_headers()
                self.wfile.write(b'body')

        ops = runpy.run_path(str(HERE / 'install-bot-worker.py.template'))
        with Server(('127.0.0.1', 0), Handler) as server:
            def command(args, timeout):
                self.assertEqual(timeout, 3)
                self.assertEqual([url for url in args if url.startswith('http:')], list(expected))
                connect = ['--connect-to', f'127.0.0.1::127.0.0.1:{server.server_port}']
                return ops['command'](args[:2] + connect + args[2:], timeout)

            self.runtime.ops = SimpleNamespace(command=command)
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            try:
                guard.ready_generation(lambda: 'stable', self.runtime.active)
                hang.set()
                with self.assertRaisesRegex(ValueError, 'SERVICE_PROBE_LATE|SYSTEM_COMMAND_FAILED:curl'):
                    guard.ready_generation(lambda: 'stable', self.runtime.active)
            finally:
                release.set()
                server.shutdown()
                thread.join()

    def test_only_forwarded_checks_can_wait_three_seconds(self):
        runtime = self.runtime
        calls = []
        def command(args, timeout):
            calls.append((args[-1].split('.cn')[1], args[args.index('--max-time') + 1], timeout))
            return b'401' if len(calls) == 1 else b'503'
        runtime.ops = SimpleNamespace(command=command, SITE=self.root)
        runtime.check_lock = lambda: None
        runtime.events = SimpleNamespace(check=lambda: None)
        runtime.cli = SimpleNamespace(root_file=lambda _: b'fixture')
        runtime.candidate = b'fixture'
        runtime.pinned = ()
        runtime.workers = lambda: ()
        runtime.gate_state = lambda: runtime.marker
        for blocked in (False, True):
            runtime.marker = (not blocked,)
            runtime.gate_check(blocked)
        self.assertEqual(calls, [('/v1/me', '3', 4), ('/api/oss/presign-put', '1', 2),
                                 ('/v1/me', '1', 2), ('/api/oss/presign-put', '1', 2)])

    def prepare_connection_wait(self):
        runtime = self.runtime
        runtime.sqlite = SimpleNamespace(DATA=self.root)
        (self.root / 'objects').mkdir()
        for base in (self.root, self.root / 'objects'):
            (base / 'state.sqlite').write_bytes(b'fixture')
        runtime.observed = ('generation',)
        runtime.snapshot = Mock(return_value=runtime.observed)
        runtime.gate_check = Mock()
        self.empty = dict.fromkeys(handoff.FIELDS, 0)
        runtime.idle = Mock(side_effect=lambda: handoff.quiet(self.root, self.empty))
        self.listener = f'header\n0: 0100007F:{8793:04X} 00000000:0000 0A 00000000:00000000\n'
        self.pending = f'1: 0100007F:{8793:04X} 0100007F:AAAA 01 00000000:00000000\n'
        return runtime

    def test_waits_for_accepted_connections_before_full_quiet_window(self):
        runtime = self.prepare_connection_wait()
        runtime.gate = self.root
        (self.root / 'admit').touch()
        runtime.gate_state = Mock()
        runtime.reload = Mock()
        runtime.events = Mock()
        runtime.candidate = runtime.original = b'site'
        runtime.action, runtime.source, runtime.target = 'apply', self.old, self.new
        runtime.cli, runtime.ops = Mock(), Mock()
        events = []
        runtime.wait_quiet = lambda seconds, blocked: events.append((seconds, blocked, runtime.idle.call_count))
        with patch.object(Path, 'read_text', side_effect=[self.listener + self.pending, self.listener]), \
                patch.object(handoff.time, 'sleep'):
            runtime.drain()
        self.assertEqual(events, [(306, False, 0), (11, True, 2)])
        self.assertEqual(runtime.gate_check.call_count, 2)
        self.assertEqual(runtime.snapshot.call_count, 2)
        runtime.cli.switch.assert_called_once()

    def test_accepted_connections_never_override_work_journal_or_generation_checks(self):
        runtime = self.prepare_connection_wait()
        pending = self.listener + self.pending
        with patch.object(handoff.time, 'sleep'):
            for first in [self.pending, self.listener.replace('00000000:00000000', '00000000:00000001'),
                          pending.replace(' 01 ', ' 03 '), pending.replace(' 01 00000000:00000000',
                                                                         ' 01 00000000:00000001')]:
                with patch.object(Path, 'read_text', side_effect=[first]), self.assertRaisesRegex(
                        ValueError, 'BOT_CONNECTION_REMAINS'):
                    runtime.wait_for_idle()
            with patch.object(Path, 'read_text', side_effect=[pending, pending.replace('AAAA', 'BBBB')]), \
                    self.assertRaisesRegex(ValueError, 'BOT_CONNECTION_REMAINS'):
                runtime.wait_for_idle()
            with patch.object(Path, 'read_text', return_value=pending), \
                    patch.object(handoff.time, 'monotonic', side_effect=[0, 1, 3]), \
                    self.assertRaisesRegex(ValueError, 'BOT_CONNECTION_REMAINS'):
                runtime.wait_for_idle()
            with patch.object(Path, 'read_text', side_effect=[pending, self.listener]), \
                    patch.object(handoff.time, 'sleep', side_effect=lambda _: self.empty.update(running=1)), \
                    self.assertRaisesRegex(ValueError, 'BOT_WORK_REMAINS'):
                runtime.wait_for_idle()
            self.empty['running'] = 0
            for name, error in [('state.sqlite', 'BOT_DATABASE_CHANGED'), ('state.sqlite-journal', 'SQLITE_STILL_OPEN')]:
                filename = self.root / 'objects' / name
                with patch.object(Path, 'read_text', side_effect=[pending, self.listener]), \
                        patch.object(handoff.time, 'sleep', side_effect=lambda _: filename.write_bytes(b'changed-data')), \
                        self.assertRaisesRegex(ValueError, error):
                    runtime.wait_for_idle()
            filename.unlink()
            runtime.snapshot.side_effect = [runtime.observed, ('replacement',)]
            with patch.object(Path, 'read_text', return_value=pending), \
                    self.assertRaisesRegex(ValueError, 'SYSTEMD_GENERATION_CHANGED'):
                runtime.wait_for_idle()

    def test_embedded_helpers_are_exact_and_next_generation_can_read_installer(self):
        self.assertLess(len(bundle), 128 * 1024)
        self.assertNotIn(b'@HANDOFF@', bundle)
        self.assertEqual(set(scope['BUNDLE']), {'bot-guarded-switch.py', 'bot-handoff-site.py', 'bot-release-guard.py',
                                                'olume-split-backup.py', 'bot-cutover-deployment.py', 'public-catalog-site.py'})
        for name, source in scope['BUNDLE'].items():
            self.assertEqual(source, (HERE / name).read_text())
        self.assertEqual(scope['ARTIFACT_SHA'], '7' * 64)
        self.assertEqual(prepare.guarded_installer(self.new.name, '7' * 64), bundle)
        self.assertEqual(scope['module']('olume-split-backup.py').LOCK, Path('/run/olume-admin.lock'))

    def test_actual_main_requires_root_fixed_lock_and_validated_materials(self):
        events = []
        file = self.root / 'switch-bot-sqlite-release.py'
        file.write_bytes(bundle)
        split = self.root / 'split'
        split.mkdir()
        (split / 'bot.env').write_bytes(b'BASE=1\n')
        env = self.root / 'bot.env'
        env.write_bytes(b'BASE=1\nSTORAGE=sqlite\n')
        unit = self.root / scope['BOT']
        unit.write_bytes(b'approved')
        expected = scope['digest'](unit.read_bytes())
        original = {'files': {'olume-bot.service': expected, 'nginx.bot.conf': site.SPLIT_HASH}}
        ops = SimpleNamespace(UNIT_DIR=self.root, verify=lambda _: original)
        sqlite = SimpleNamespace(PAUSE=self.root / 'pause', ENV=env, NEW_ENV=b'STORAGE=sqlite\n')

        @contextmanager
        def lock(path, owner):
            self.assertEqual((path, owner), (Path('/run/olume-admin.lock'), 0))
            events.append('locked')
            try:
                yield lambda: events.append('checked')
            finally:
                events.append('unlocked')

        def modules(name):
            if name == 'bot-release-guard.py':
                return SimpleNamespace(lifecycle_lock=lock)
            if name == 'bot-guarded-switch.py':
                def runtime(*args):
                    self.assertEqual(args[-2], site.SPLIT_HASH)
                    args[-1]()
                    return SimpleNamespace(run=events.append)
                return SimpleNamespace(Runtime=runtime)
            return original_module(name)

        original_module = scope['module']
        isolated = SimpleNamespace(platform='linux', flags=SimpleNamespace(isolated=True), argv=[str(file), 'apply'])
        root = SimpleNamespace(getuid=lambda: 0, geteuid=lambda: 0, umask=lambda _: None, path=os.path)
        with patch.dict(scope, __file__=str(file), STAGE=self.root, module=modules, sys=isolated, os=root,
                        root_file=Path.read_bytes, check_worker=lambda *_: events.append('prior'),
                        stage_release=lambda *_: events.append('stage'), read_current=lambda: self.old,
                        plan_and_operations=lambda: ({}, sqlite, ops, split, {'release': self.old.name})):
            for action in ('check-apply', 'apply', 'check-rollback', 'rollback', 'recover'):
                isolated.argv[1] = action
                events.clear()
                with redirect_stdout(io.StringIO()):
                    scope['main']()
                self.assertEqual(events, ['locked', 'prior', 'stage', 'checked', action, 'unlocked'])
            events.clear()
            unit.write_bytes(b'unapproved')
            with self.assertRaisesRegex(ValueError, 'SPLIT_UNIT_CHANGED'):
                scope['main']()
            self.assertEqual(events, ['locked', 'unlocked'])
            isolated.argv[1] = 'skip-check'
            with self.assertRaisesRegex(ValueError, 'SWITCH_USAGE_DISALLOWED'):
                scope['main']()

    def test_approval_is_specific_to_direction_pair_time_and_manifest(self):
        self.assertEqual(handoff.approved(self.receipt, 'apply', self.old, self.new), self.receipt)
        for patch_data in (dict(action='rollback'), dict(target=self.old.name), dict(source=self.new.name),
                           dict(validUntil=int(time.time()) - 1), dict(validUntil=True), dict(backupId='../backup'),
                           dict(backupManifest='Z' * 64), dict(backupManifest=None), dict(extra='false')):
            with self.subTest(data=patch_data), self.assertRaisesRegex(ValueError, 'APPROVAL_INVALID'):
                handoff.approved({**self.receipt, **patch_data}, 'apply', self.old, self.new)

    def test_archive_proof_must_drop_uid_and_gid(self):
        for uid, gid in ((0, 1), (1, 0)):
            with self.assertRaisesRegex(ValueError, 'BACKUP_USER_INVALID'):
                handoff.read_backup('', SimpleNamespace(pw_uid=uid, pw_gid=gid), '', '', '', '', '', (), '', True)

    @unittest.skipUnless(sys.platform == 'linux', 'Linux kernel notifications')
    def test_kernel_detects_transient_reopen_and_only_expected_removal(self):
        admit = self.root / 'admit'
        issue = self.root / 'issue'
        admit.touch()
        with handoff.GateEvents(self.root) as events:
            events.check()
            admit.unlink()
            events.check(removed=True)
            issue.touch()
            issue.unlink()
            with self.assertRaisesRegex(ValueError, 'GATE_EVENT_UNEXPECTED'):
                events.check()
        with handoff.GateEvents(self.root) as events:
            with self.assertRaisesRegex(ValueError, 'GATE_EVENT_MISSING'):
                events.check(removed=True)
            issue.touch()
            issue.unlink()
            with self.assertRaisesRegex(ValueError, 'GATE_EVENT_UNEXPECTED'):
                events.check(removed=True)

    def test_closed_gate_only_accepts_owned_empty_marker(self):
        runtime = self.runtime
        runtime.gate = self.root
        runtime.gate_owner = os.getuid()
        runtime.cli = SimpleNamespace(root_file=lambda path, _: path.read_bytes())
        self.root.chmod(0o711)
        self.assertFalse(runtime.gate_state()[-1])
        (self.root / 'issue').touch()
        with self.assertRaisesRegex(ValueError, 'HANDOFF_GATE_CHANGED'):
            runtime.gate_state()
        (self.root / 'issue').unlink()
        self.assertFalse(runtime.gate_state()[-1])
        (self.root / 'admit').write_bytes(b'unsafe')
        with self.assertRaisesRegex(ValueError, 'HANDOFF_GATE_CHANGED'):
            runtime.gate_state()
        (self.root / 'admit').write_bytes(b'')
        self.assertTrue(runtime.gate_state()[-1])
        self.root.chmod(0o777)
        with self.assertRaisesRegex(ValueError, 'GATE_UNTRUSTED'):
            runtime.gate_state()

    def test_guard_wait_rejects_generation_change_or_clock_drift(self):
        runtime = self.runtime
        runtime.gate_check = lambda _: None
        runtime.observed = 1
        runtime.snapshot = lambda: 2
        with self.assertRaisesRegex(ValueError, 'SYSTEMD_GENERATION_CHANGED'):
            runtime.wait_quiet(306, False)
        runtime.snapshot = lambda: 1
        with patch.object(handoff.time, 'monotonic', side_effect=(0, 317, 317)), \
                patch.object(handoff.time, 'time', side_effect=(0, 300)), \
                self.assertRaisesRegex(ValueError, 'WALL_CLOCK_CHANGED'):
            runtime.wait_quiet(306, False)

    def test_writer_lock_and_storage_identity(self):
        (self.root / 'objects').mkdir(mode=0o700)
        for path in (self.root, self.root / 'objects'):
            for name, data in (('state.sqlite', b'data'), ('.writer.lock', b'1234\n')):
                (path / name).write_bytes(data)
                (path / name).chmod(0o600)
        identity = handoff.databases(self.root, os.getuid())
        handoff.writer(self.root, os.getuid(), 1234)
        with self.assertRaisesRegex(ValueError, 'BOT_LOCK_CHANGED'):
            handoff.writer(self.root, os.getuid(), 123)
        (self.root / 'state.sqlite').rename(self.root / 'first')
        (self.root / 'state.sqlite').write_bytes(b'data')
        (self.root / 'state.sqlite').chmod(0o600)
        self.assertNotEqual(identity, handoff.databases(self.root, os.getuid()))
        (self.root / 'state.sqlite').chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'BOT_DATABASE_INVALID'):
            handoff.databases(self.root, os.getuid())

    def test_all_seven_counts_must_be_integer_zero(self):
        empty = dict.fromkeys(handoff.FIELDS, 0)
        for counts in (dict(queued=0), {**empty, 'running': False}, {**empty, 'due': 1},
                       {**empty, 'expiredStopping': 1}, {**empty, 'other': 0}):
            with self.assertRaisesRegex(ValueError, 'BOT_WORK_REMAINS'):
                handoff.quiet(self.root, counts)

    def test_recover_rejects_unknown_action_pair_before_writing(self):
        runtime = self.runtime
        runtime.journal = self.root / 'handoff.json'
        runtime.cli = SimpleNamespace(root_file=lambda path, _: path.read_bytes())
        runtime.old, runtime.new = self.old, self.new
        runtime.check_lock = lambda: None
        runtime.dependencies = lambda: (1, 2, (3, 4, 5))
        runtime.cutover = SimpleNamespace(workers=lambda _: {1: 2})
        runtime.workers = lambda: None
        for action, source in (('other', self.old.name), ('apply', 'other')):
            raw = json.dumps(dict(action=action, source=source, target=self.new.name, workers=1))
            runtime.journal.write_text(raw)
            with self.assertRaisesRegex(ValueError, 'HANDOFF_(ACTION|PAIR)_INVALID'):
                runtime.run('recover')
            self.assertEqual(runtime.journal.read_text(), raw)


if __name__ == '__main__':
    unittest.main()
