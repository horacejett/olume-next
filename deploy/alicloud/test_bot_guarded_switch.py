from contextlib import contextmanager, redirect_stdout
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch


HERE = Path(__file__).parent.resolve()
prepare = SimpleNamespace(**runpy.run_path(str(HERE / 'prepare-bot-worker-install.py')))
bundle = prepare.guarded_installer('0.1.55-4cbdccb18', '7' * 64)
scope = dict(__file__='switch-bot-sqlite-release.py', __name__='_test_installer')
exec(compile(bundle, scope['__file__'], 'exec'), scope)
handoff = scope['module']('bot-guarded-switch.py')
guard = scope['module']('bot-release-guard.py')
site = scope['module']('bot-handoff-site.py')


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

    def test_embedded_helpers_are_exact_and_next_generation_can_read_installer(self):
        self.assertLess(len(bundle), 128 * 1024)
        self.assertNotIn(b'@HANDOFF@', bundle)
        self.assertEqual(set(scope['BUNDLE']), {'bot-guarded-switch.py', 'bot-handoff-site.py', 'bot-release-guard.py',
                                                'olume-split-backup.py', 'bot-cutover-deployment.py'})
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
