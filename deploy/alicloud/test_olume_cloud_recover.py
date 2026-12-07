import contextlib
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
import socket
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import olume_cloud_recover as runner


PID = 4321
INVOCATION = '138d26c4ad431107aaea3f9deb594780'
DEFAULT_FAILED = {'mode': 'failed', 'invocation_id': INVOCATION, 'pid': PID}
DEFAULT_HUNG = {'mode': 'hung', 'invocation_id': INVOCATION, 'pid': PID,
                'unhealthy_since_ns': 500 * 10**9}


def failed():
    return {'InvocationID': INVOCATION, 'ActiveState': 'failed', 'SubState': 'failed', 'Result': 'core-dump',
            'MainPID': '0', 'ExecMainPID': str(PID), 'Job': '', 'ControlPID': '0'}


def hung():
    return {**failed(), 'ActiveState': 'active', 'SubState': 'running', 'MainPID': str(PID),
            'ActiveEnterTimestampMonotonic': str(400 * 10**6), 'ControlGroup': '/system.slice/olume-cloud.service'}


def stopped():
    return {**failed(), 'ActiveState': 'inactive', 'SubState': 'dead', 'Result': 'success',
            'InactiveEnterTimestampMonotonic': str(700 * 10**6)}


class RecoveryOrderTest(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.calls = []
        self.run = stack.enter_context(patch.object(runner, 'run', side_effect=lambda args, **_: self.calls.append(args[1])))
        self.inspect = stack.enter_context(patch.object(runner, 'inspect_unit', return_value=failed()))
        self.release = stack.enter_context(patch.object(runner, 'verify_release'))
        self.approved = stack.enter_context(patch.object(runner, 'approved_unit'))
        self.health = stack.enter_context(patch.object(runner, 'local_health'))
        self.hung_identity = stack.enter_context(patch.object(runner, 'verify_hung_process'))
        self.maintenance = stack.enter_context(patch.object(runner, 'permit_maintenance'))
        self.armed = stack.enter_context(patch.object(runner, 'read_regular', return_value=b'armed-v1\n'))
        stack.enter_context(patch.object(runner, 'trusted_directory'))
        self.wait = stack.enter_context(patch.object(runner, 'wait_for_service'))
        self.artifacts = stack.enter_context(patch.object(runner, 'inspect_artifacts', return_value=[]))
        self.archive = stack.enter_context(patch.object(runner, 'archive_artifacts'))
        self.pid = stack.enter_context(patch.object(runner, 'pid_exists', return_value=False))
        self.no_account = stack.enter_context(patch.object(runner, 'no_account_processes'))
        self.lifecycle = stack.enter_context(patch.object(runner, 'lifecycle_lock', side_effect=contextlib.nullcontext))
        stack.enter_context(patch.object(runner, 'require_runtime'))
        stack.enter_context(patch.object(runner.pwd, 'getpwnam', return_value=SimpleNamespace(pw_uid=900, pw_gid=901)))
        directory = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.object(runner, 'INTERRUPTED', directory / 'interrupted.json'))
        self.armed.side_effect = lambda path, *args, **kwargs: (
            path.read_bytes() if path == runner.INTERRUPTED else self.armed.return_value)

    def test_crash_restarts_same_version_without_stopping_another_unit(self):
        self.assertEqual(runner.recover(DEFAULT_FAILED), {'status': 'recovered', 'code': 'RECOVERED', 'archived': 0})
        self.assertEqual(self.calls, ['start'])
        self.assertEqual(self.run.call_args.args[0],
                         [runner.SYSTEMCTL, 'start', '--job-mode=fail', runner.UNIT])
        self.assertEqual(self.release.call_count, 2)
        self.wait.assert_called_once_with(INVOCATION)

    def test_manual_stop_job_changed_invocation_and_unapproved_failure_do_nothing(self):
        false_states = (
            {'ActiveState': 'inactive', 'SubState': 'dead', 'Result': 'success'},
            {'InvocationID': 'f' * 32},
            {'Job': '48'},
            {'MainPID': str(PID), 'ActiveState': 'active'},
            {'Result': 'start-limit-hit'},
        )
        for changes in false_states:
            with self.subTest(changes=changes):
                self.inspect.return_value = {**failed(), **changes}
                self.assertEqual(runner.recover(DEFAULT_FAILED)['code'], 'STATE_CHANGED')
        self.run.assert_not_called()
        self.artifacts.assert_not_called()

    def test_maintenance_and_in_flight_admin_operation_preserve_service(self):
        self.lifecycle.side_effect = runner.RecoveryError('OPERATION_BUSY', skipped=True)
        self.assertEqual(runner.recover(DEFAULT_FAILED)['code'], 'OPERATION_BUSY')
        self.lifecycle.side_effect = contextlib.nullcontext
        self.maintenance.side_effect = runner.RecoveryError('MAINTENANCE', skipped=True)
        self.assertEqual(runner.recover(DEFAULT_FAILED)['code'], 'MAINTENANCE')
        self.run.assert_not_called()
        self.inspect.assert_not_called()

    def test_runner_refuses_disarming_after_policy_check_and_before_final_start(self):
        self.armed.side_effect = FileNotFoundError()
        self.assertEqual(runner.recover(DEFAULT_FAILED),
                         {'status':'skipped','code':'RECOVERY_NOT_ARMED','archived':0})
        self.inspect.assert_not_called()
        self.armed.side_effect = [b'armed-v1\n', b'armed-v1\n', b'armed-v1\n', b'changed']
        self.assertEqual(runner.recover(DEFAULT_FAILED)['code'], 'RECOVERY_NOT_ARMED')
        self.run.assert_not_called()

    def test_pid_reuse_is_not_confused_with_a_dead_writer(self):
        self.pid.return_value = True
        self.assertEqual(runner.recover(DEFAULT_FAILED)['code'], 'OLD_PID_PRESENT')
        self.run.assert_not_called()
        self.artifacts.assert_not_called()

    def test_long_same_invocation_hang_revalidates_health_and_stops_only_target(self):
        now = 700 * 10**9
        inactive = stopped()
        self.health.return_value = 'timeout'
        self.inspect.side_effect = [hung(), hung(), hung(), inactive, inactive, inactive, inactive]
        with patch.object(runner.time, 'monotonic_ns', return_value=now):
            self.assertEqual(runner.recover(DEFAULT_HUNG)['status'], 'recovered')
        self.assertEqual(self.calls, ['stop', 'start'])
        self.assertEqual(self.run.call_args_list[0].args[0],
                         [runner.SYSTEMCTL, 'stop', '--job-mode=fail', runner.UNIT])
        self.assertEqual(self.hung_identity.call_count, 2)
        self.assertFalse(runner.INTERRUPTED.exists())

    def test_restart_failure_resumes_only_the_recovery_stop_after_cooldown(self):
        now = 700 * 10**9
        inactive = stopped()
        self.health.return_value = 'timeout'
        self.inspect.side_effect = [hung(), hung(), hung(), inactive, inactive, inactive, inactive]

        def fail_start(args, **_):
            self.calls.append(args[1])
            if args[1] == 'start':
                raise runner.RecoveryError('START_FAILED')

        self.run.side_effect = fail_start
        with patch.object(runner.time, 'monotonic_ns', return_value=now):
            self.assertEqual(runner.recover(DEFAULT_HUNG)['code'], 'START_FAILED')
        self.assertIsNone(runner.interrupted_recovery({**inactive, 'InactiveEnterTimestampMonotonic':
                                                     str(701 * 10**6)}, 850 * 10**9))
        self.assertIsNone(runner.interrupted_recovery(inactive, 1301 * 10**9))
        resume = runner.interrupted_recovery(inactive, 850 * 10**9)
        self.assertEqual(resume['mode'], 'resume')
        self.inspect.side_effect = None
        self.inspect.return_value = inactive
        self.run.side_effect = lambda args, **_: self.calls.append(args[1])
        with patch.object(runner.time, 'monotonic_ns', return_value=850 * 10**9):
            self.assertEqual(runner.recover(resume)['code'], 'RECOVERED')
        self.assertEqual(self.calls, ['stop', 'start', 'start'])
        self.assertFalse(runner.INTERRUPTED.exists())

    def test_manual_stopped_unit_cannot_be_resumed_without_checkpoint(self):
        self.assertIsNone(runner.interrupted_recovery(stopped(), 850 * 10**9))

    def test_hang_does_not_adopt_a_different_stop_as_its_baseline(self):
        self.health.return_value = 'timeout'
        re_stopped = {**stopped(), 'InvocationID': 'f' * 32, 'InactiveEnterTimestampMonotonic': str(701 * 10**6)}
        self.inspect.side_effect = [hung(), hung(), hung(), stopped(), re_stopped]
        with patch.object(runner.time, 'monotonic_ns', return_value=701 * 10**9):
            self.assertEqual(runner.recover(DEFAULT_HUNG)['code'], 'STATE_CHANGED')
        self.assertEqual(self.calls, ['stop'])
        self.archive.assert_not_called()
        self.assertIsNone(runner.interrupted_recovery(re_stopped, 850 * 10**9))

    def test_young_backward_or_responsive_hang_never_stops(self):
        self.inspect.return_value = hung()
        for now in (470 * 10**9, 610 * 10**9):
            with self.subTest(now=now), patch.object(runner.time, 'monotonic_ns', return_value=now):
                self.assertEqual(runner.recover(DEFAULT_HUNG)['code'], 'STATE_CHANGED')
        self.health.return_value = 'responded'
        with patch.object(runner.time, 'monotonic_ns', return_value=700 * 10**9):
            self.assertEqual(runner.recover(DEFAULT_HUNG)['code'], 'HANG_NOT_CONFIRMED')
        self.run.assert_not_called()
        self.archive.assert_not_called()

    def test_failed_preflight_or_partial_archive_is_bounded_and_never_starts(self):
        self.release.side_effect = runner.RecoveryError('RELEASE_FILE_CHANGED')
        self.assertEqual(runner.recover(DEFAULT_FAILED)['code'], 'RELEASE_FILE_CHANGED')
        self.release.side_effect = None

        def partial(_, _user, _pid, _stopped, moved):
            moved.append('service.lock')
            raise OSError('/synthetic/path/with-private-content')

        self.archive.side_effect = partial
        self.assertEqual(runner.recover(DEFAULT_FAILED),
                         {'status': 'failed', 'code': 'ARCHIVE_INCOMPLETE', 'archived': 1})
        self.run.assert_not_called()

    def test_start_failure_does_not_retry_or_return_raw_process_error(self):
        self.run.side_effect = runner.RecoveryError('START_FAILED')
        self.assertEqual(runner.recover(DEFAULT_FAILED), {'status':'failed','code':'START_FAILED','archived':0})
        self.run.assert_called_once()
        self.wait.assert_not_called()

    def test_manual_stop_during_final_release_verification_does_not_restart(self):
        inactive = {**failed(), 'ActiveState': 'inactive', 'SubState': 'dead', 'Result': 'success'}
        self.inspect.side_effect = [failed(), failed(), failed(), failed(), inactive]
        self.assertEqual(runner.recover(DEFAULT_FAILED)['code'], 'STATE_CHANGED')
        self.run.assert_not_called()


class FixedPathTest(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        directory = stack.enter_context(tempfile.TemporaryDirectory())
        self.root = Path(directory).resolve(strict=True)
        self.data = self.root / 'data'
        self.data.mkdir(mode=0o700)
        for folder in ('companions', 'companions/objects', 'plugin-market', 'skillhub'):
            (self.data / folder).mkdir(mode=0o700)
        self.user = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())
        stack.enter_context(patch.object(runner, 'DATA', self.data))
        # 测试只替换临时目录父级的 root 检查，实际子目录和文件权限仍由系统检查。
        stack.enter_context(patch.object(runner, 'trusted_directory'))
        self.sockets = stack.enter_context(patch.object(runner, 'unix_socket_paths', return_value=set()))

    def create_lock(self, relative, value, *, mode=0o600):
        path = self.data / relative
        path.write_bytes(value)
        path.chmod(mode)
        return path

    def test_only_seven_allowlisted_artifacts_can_be_inspected(self):
        for relative in runner.PID_LOCKS:
            self.create_lock(relative, b'4321\n')
        unrelated = self.create_lock('account.snapshot', b'not examined')
        for relative in runner.REVIEW_SOCKETS:
            path = self.data / relative
            # Bind at a short pathname then rename the inode inside the real fixture on macOS.
            with socket.socket(socket.AF_UNIX) as client:
                client.bind(str(self.root / 'sock'))
                (self.root / 'sock').rename(path)
                path.chmod(0o600)
        self.assertEqual([entry.relative for entry in runner.inspect_artifacts(self.user, PID)],
                         list(runner.PID_LOCKS + runner.REVIEW_SOCKETS))
        self.assertTrue(unrelated.is_file())

    def test_wrong_pid_bad_permissions_hardlinks_and_live_review_socket_fail(self):
        lock = self.create_lock('service.lock', b'9999')
        with self.assertRaisesRegex(runner.RecoveryError, 'ARTIFACT_PID_MISMATCH'):
            runner.inspect_artifacts(self.user, PID)
        lock.write_bytes(b'4321')
        lock.chmod(0o644)
        with self.assertRaisesRegex(runner.RecoveryError, 'ARTIFACT_UNTRUSTED'):
            runner.inspect_artifacts(self.user, PID)
        lock.chmod(0o600)
        copy = self.root / 'hardlink'
        os.link(lock, copy)
        with self.assertRaisesRegex(runner.RecoveryError, 'ARTIFACT_UNTRUSTED'):
            runner.inspect_artifacts(self.user, PID)
        copy.unlink()
        path = self.data / runner.REVIEW_SOCKETS[0]
        with socket.socket(socket.AF_UNIX) as client:
            client.bind(str(self.root / 'sock'))
            (self.root / 'sock').rename(path)
            path.chmod(0o600)
            self.sockets.return_value = {str(path)}
            with self.assertRaisesRegex(runner.RecoveryError, 'REVIEW_SOCKET_ACTIVE'):
                runner.inspect_artifacts(self.user, PID)

    def test_archive_partial_inode_replacement_leaves_archive_and_new_writer_untouched(self):
        first = self.create_lock('service.lock', b'4321')
        second = self.create_lock('companions/.writer.lock', b'4321')
        artifacts = runner.inspect_artifacts(self.user, PID)
        archive = self.root / 'archive'
        archive.mkdir(mode=0o700)
        native_fstat = os.fstat

        def fake_root_archive(fd):
            info = native_fstat(fd)
            if info.st_ino == archive.stat().st_ino:
                return SimpleNamespace(st_uid=0, st_gid=0, st_mode=info.st_mode, st_dev=info.st_dev)
            return info

        replacement = self.root / 'replacement'
        replacement.write_bytes(b'7777')
        replacement.chmod(0o600)
        replacement.replace(second)
        moved = []
        with patch.object(runner, 'archive_parent', return_value=self.root), \
                patch.object(runner.tempfile, 'mkdtemp', return_value=str(archive)), \
                patch.object(runner.os, 'fstat', side_effect=fake_root_archive), \
                patch.object(runner, 'require_authorized'), patch.object(runner, 'quiesced', return_value=failed()):
            with self.assertRaisesRegex(runner.RecoveryError, 'ARTIFACT_CHANGED'):
                runner.archive_artifacts(artifacts, self.user, PID, failed(), moved)
        self.assertEqual(moved, ['service.lock'])
        self.assertFalse(first.exists())
        self.assertEqual((archive/'service.lock').read_bytes(), b'4321')
        self.assertEqual(second.read_bytes(), b'7777')

    def test_root_archive_refuses_wrong_volume_and_account_owned_root_directory(self):
        target = self.root / 'fixed-sibling'
        with patch.object(runner, 'ARCHIVE_ROOT', target):
            with self.assertRaisesRegex(runner.RecoveryError, 'ARCHIVE_VOLUME_MISMATCH'):
                runner.archive_parent(self.root.stat().st_dev + 1)
            self.assertFalse(target.exists())
            target.symlink_to(self.data)
            with self.assertRaisesRegex(runner.RecoveryError, 'ARCHIVE_UNTRUSTED'):
                runner.archive_parent(self.root.stat().st_dev)
            target.unlink()
            target.mkdir(mode=0o755)
            with self.assertRaisesRegex(runner.RecoveryError, 'ARCHIVE_UNTRUSTED'):
                runner.archive_parent(self.root.stat().st_dev)

    def test_service_owned_data_container_must_remain_private(self):
        self.assertEqual(runner.data_container(self.user).st_uid, self.user.pw_uid)
        self.root.chmod(0o777)
        with self.assertRaisesRegex(runner.RecoveryError, 'DATA_DIRECTORY_UNTRUSTED'):
            runner.data_container(self.user)
        self.root.chmod(0o700)

    def test_release_expected_manifest_and_runtime_payload_are_both_verified(self):
        root = self.root / 'opt'
        release = root / 'releases' / runner.EXPECTED_RELEASE
        files = {'start.mjs': b'entry', 'apps/account-service/src/cloud-server.mjs': b'bundle'}
        for name, data in files.items():
            path = release / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            path.chmod(0o644)
        raw = json.dumps({'name':'olume-cloud','version':'0.1.46','sourceCommit':runner.EXPECTED_SOURCE,
            'sourceDirty': False, 'nodeMajor': 22, 'files': {name: sha256(data).hexdigest() for name,data in files.items()}}).encode()
        (release/'release.json').write_bytes(raw)
        current = root/'current'
        current.symlink_to(release)
        native_lstat = Path.lstat

        def root_current(path):
            info = native_lstat(path)
            if path == current:
                values = {field: getattr(info, field) for field in
                          ('st_mode', 'st_dev', 'st_ino', 'st_ctime_ns', 'st_gid', 'st_nlink')}
                return SimpleNamespace(st_uid=0, **values)
            return info

        with patch.object(runner, 'ROOT', root), patch.object(runner, 'MANIFEST_SHA', sha256(raw).hexdigest()), \
                patch.object(runner.pwd,'getpwnam',return_value=self.user), patch.object(Path,'lstat',root_current):
            runner.verify_release()
            (release/'start.mjs').write_bytes(b'unexpected')
            with self.assertRaisesRegex(runner.RecoveryError, 'RELEASE_FILE_CHANGED'):
                runner.verify_release()

    def test_shared_lifecycle_lock_refuses_actual_flock_contention(self):
        path = self.root/'shared.lock'
        path.touch(mode=0o600)
        original_lstat = Path.lstat
        original_fstat = os.fstat

        def as_root(info):
            facts = {name: getattr(info,name) for name in
                     ('st_mode','st_dev','st_ino','st_ctime_ns','st_gid','st_nlink')}
            return SimpleNamespace(st_uid=0,**facts)

        with path.open('rb') as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with patch.object(runner,'LOCK',path), patch.object(os,'fstat',side_effect=lambda fd: as_root(original_fstat(fd))), \
                    patch.object(Path,'lstat',side_effect=lambda: as_root(original_lstat(path))):
                with self.assertRaisesRegex(runner.RecoveryError,'OPERATION_BUSY'), runner.lifecycle_lock():
                    self.fail('conflicting lifecycle unexpectedly started')


if __name__ == '__main__':
    unittest.main()
