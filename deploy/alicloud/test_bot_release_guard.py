import importlib.util
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch


HERE = Path(__file__).parent.resolve()
spec = importlib.util.spec_from_file_location('bot_guard', HERE / 'bot-release-guard.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
previous = runpy.run_path(str(HERE / 'test_bot_worker_install.py'))


class ReleaseGuardTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_lock_replacement_and_unapproved_permissions(self):
        lock = self.root / 'admin.lock'
        lock.touch(mode=0o600)
        with guard.lifecycle_lock(lock, os.getuid()) as check:
            check()
            with self.assertRaises(BlockingIOError), guard.lifecycle_lock(lock, os.getuid()):
                self.fail()
            lock.rename(self.root / 'previous')
            lock.touch(mode=0o600)
            with self.assertRaisesRegex(ValueError, 'LOCK_CHANGED'):
                check()
        lock.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'LOCK_CHANGED'), guard.lifecycle_lock(lock, os.getuid()):
            self.fail()

    def test_active_alone_does_not_allow_switch(self):
        state = dict(User='worker', FragmentPath='/etc/systemd/system/bot.service', MainPID='1',
                     DropInPaths='', ActiveState='active', SubState='running', ControlPID='0', Job='',
                     InvocationID='a' * 32, ControlGroup='/system.slice/bot.service')
        for key, value in [('Job', '1 start'), ('User', 'other'), ('ControlPID', '2'), ('DropInPaths', '/tmp/a'),
                           ('SubState', 'auto-restart'), ('ActiveState', 'deactivating'), ('InvocationID', ''),
                           ('FragmentPath', '/etc/systemd/system/other.service')]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'SYSTEMD_UNIT_UNAPPROVED'):
                guard.running({**state, key: value}, 'worker', state['FragmentPath'], os.getuid())
        with self.assertRaisesRegex(ValueError, 'SYSTEMD_PID_INVALID'):
            guard.running(state, 'worker', state['FragmentPath'], os.getuid())

    def test_late_health_and_restarted_process_invalidate_old_observation(self):
        with patch.object(guard.time, 'monotonic', side_effect=(0, 3)):
            with self.assertRaisesRegex(ValueError, 'SERVICE_PROBE_LATE'):
                guard.ready_generation(lambda: 10, lambda: None)
        generations = iter([('id', 1234, 42), ('id', 1234, 43)])
        with self.assertRaisesRegex(ValueError, 'SYSTEMD_GENERATION_CHANGED'):
            guard.ready_generation(lambda: next(generations), lambda: None)

    def test_nginx_requires_every_worker_and_same_master(self):
        master = (1, 2)
        with patch.object(guard, 'live_pid', side_effect=lambda pid: (pid, pid + 1)):
            self.assertEqual(guard.workers(master, lambda _: {4: 5, 2: 3}, 2), ((2, 3), (4, 5)))
            for changed in [{4: 5}, {2: 3, 4: 5, 6: 7}, {2: 3, 4: None}, {2: 3, 4: 2}]:
                with self.assertRaisesRegex(ValueError, 'NGINX_GENERATION_UNSTABLE'):
                    guard.workers(master, lambda _: changed, 2)
            with self.assertRaisesRegex(ValueError, 'NGINX_MASTER_CHANGED'):
                guard.workers((1, 3), lambda _: {4: 5, 2: 3}, 2)

    def test_archive_change_or_replaced_gate_after_probe_invalidate_permit(self):
        source = self.root / 'encrypted'
        source.write_text('one')
        source.chmod(0o600)
        pin = guard.archive_pin(self.root)
        checks = []

        def check_gate():
            checks.append('gate')
            if len(checks) == 2:
                raise ValueError('GATE_CHANGED')

        guard_fn = guard.frozen_check(lambda: None, 5, lambda: 5, check_gate,
                                      lambda: None, lambda: None, self.root, pin)
        with self.assertRaisesRegex(ValueError, 'GATE_CHANGED'):
            guard_fn()
        source.write_text('replacement')
        with self.assertRaisesRegex(ValueError, 'BACKUP_CHANGED'):
            guard_fn()
        (self.root / 'unexpected').symlink_to(source)
        with self.assertRaisesRegex(ValueError, 'BACKUP_PATH_INVALID'):
            guard.archive_pin(self.root)

    def test_restore_session_revocation_and_two_databases_are_mandatory(self):
        archive = self.root / 'archive'
        archive.mkdir(mode=0o700)

        def fake(args, timeout):
            if args[2] == 'restore' and revoke:
                target = Path(args[-1]) / 'data' / 'companions'
                target.mkdir(parents=True, mode=0o700)
                (target / 'state.sqlite').write_bytes(b'nonempty')
                (target / 'state.sqlite').chmod(0o600)
            return json.dumps({'operation': args[2], 'status': 'ok', 'bytes': 100, 'files': 5, 'sessionsRevoked': revoke})

        for revoke in (False, True):
            with self.assertRaises((ValueError, OSError)):
                guard.prove_readable(fake, 'node', 'tool', 'release', archive, 'test.key', self.root,
                                     [Path('old'), Path('new')])
            self.assertEqual(list(self.root.iterdir()), [archive])

    def test_both_pre_stop_checks_reject_outside_fallback_and_recovery_rechecks(self):
        original = previous['SqliteVersionSwitchTest']()
        original.setUp()
        self.addCleanup(original.doCleanups)
        release = previous['sqlite_release']

        def rejected():
            raise ValueError('SERVICE_CHANGED')

        def apply(check):
            release.switch('apply', original.old, original.new, original.ops, original.sqlite, before_stop=check)

        with self.assertRaisesRegex(ValueError, 'SERVICE_CHANGED'):
            apply(rejected)
        self.assertFalse(original.record.exists())
        hits = []

        def second():
            hits.append(1)
            if len(hits) == 2:
                rejected()

        with self.assertRaisesRegex(ValueError, 'SERVICE_CHANGED'):
            apply(second)
        self.assertEqual(json.loads(original.record.read_text())['phase'], 'pending')
        with self.assertRaisesRegex(ValueError, 'SERVICE_CHANGED'):
            apply(rejected)
        self.assertNotIn('stop', original.events)
        self.assertEqual(original.current.resolve(), original.old)
        apply(lambda: None)
        self.assertEqual(original.current.resolve(), original.new)
        self.assertEqual(json.loads(original.record.read_text())['phase'], 'done')


if __name__ == '__main__':
    unittest.main()
