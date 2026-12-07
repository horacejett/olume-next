import contextlib
import importlib.util
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


source = Path(__file__).with_name('olume-cloud-recovery-policy.py')
spec = importlib.util.spec_from_file_location('olume_cloud_recovery_policy', source)
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)
SEC = policy.SECOND
ACTIVE = {'ActiveState': 'active', 'SubState': 'running', 'LoadState': 'loaded', 'Job': '0',
          'ControlPID': '0', 'Result': 'success', 'NeedDaemonReload': 'no',
          'MainPID': '100', 'ExecMainPID': '100', 'InvocationID': 'a' * 32,
          'ActiveEnterTimestampMonotonic': '10000000'}
FAILED = {**ACTIVE, 'ActiveState': 'failed', 'SubState': 'failed', 'Result': 'oom-kill', 'MainPID': '0'}


class RecoveryPolicyTest(unittest.TestCase):
    def assess(self, state, t, unit=ACTIVE, probes=None, next_unit=None, armed=True):
        check = Mock(side_effect=probes) if probes is not None else Mock(return_value=False)
        result = policy.assess(state, unit, t * SEC, armed, lambda: next_unit or unit, check)
        return result, check

    def test_only_definite_crash_can_recover_automatically(self):
        state = policy.blank_state(200 * SEC, True)
        (code, request), check = self.assess(state, 200, FAILED)
        self.assertEqual(code, 'POLICY_CRASH_CONFIRMED')
        self.assertEqual(request, {'mode': 'failed', 'invocation_id': 'a' * 32, 'pid': 100})
        check.assert_not_called()
        for overrides in (
            {'ActiveState': 'inactive', 'SubState': 'dead'},
            {'Job': '428'}, {'ControlPID': '101'}, {'Result': 'success'}, {'Result': 'dependency'},
            {'LoadState': 'not-found'}, {'NeedDaemonReload': 'yes'}, {'ExecMainPID': '0'},
            {'InvocationID': '0' * 32}, {'MainPID': '100'},
        ):
            with self.subTest(overrides=overrides):
                (code, request), check = self.assess(state, 200, {**FAILED, **overrides})
                self.assertEqual((code, request), ('POLICY_UNIT_INELIGIBLE', None))
                check.assert_not_called()

    def test_hang_needs_two_routes_independent_samples_120_seconds_and_recheck(self):
        state = policy.blank_state(201 * SEC, True)
        for tick in (201, 204, 231, 261, 291):
            self.assertEqual(self.assess(state, tick)[0], ('POLICY_RECOVERY_PENDING', None))
        (code, request), check = self.assess(state, 321)
        self.assertEqual(code, 'POLICY_HANG_CONFIRMED')
        self.assertEqual(request, {'mode': 'hung', 'invocation_id': 'a' * 32,
                                   'pid': 100, 'unhealthy_since_ns': 201 * SEC})
        self.assertEqual([call.args[0] for call in check.call_args_list],
                         list(policy.HEALTH_ROUTES) * 2)

    def test_healthy_or_partial_probe_resets_failure_history(self):
        for signals, expected in (([True, True], 'POLICY_HEALTHY'), ([False, True], 'POLICY_PARTIAL_HEALTH')):
            state = policy.blank_state(201 * SEC, True)
            for tick in (201, 231, 261, 291):
                self.assess(state, tick)
            self.assertEqual(self.assess(state, 321, probes=signals)[0], (expected, None))
            self.assertEqual(state['misses'], 0)

    def test_recheck_and_races_prevent_recovery(self):
        state = policy.blank_state(201 * SEC, True)
        for tick in (201, 231, 261, 291):
            self.assess(state, tick)
        self.assertEqual(self.assess(state, 321, probes=[False, False, True, False])[0],
                         ('POLICY_RECOVERED_ON_RECHECK', None))
        self.assertEqual(state['misses'], 0)
        self.assertEqual(self.assess(state, 351, next_unit={**ACTIVE, 'InvocationID': 'b' * 32})[0],
                         ('POLICY_UNIT_CHANGED', None))

    def test_grace_new_invocation_and_time_gaps_discard_old_evidence(self):
        state = policy.blank_state(80 * SEC, True)
        self.assertEqual(self.assess(state, 80)[0], ('POLICY_START_GRACE', None))
        for tick in (201, 231, 261, 291):
            self.assess(state, tick)
        self.assertEqual(self.assess(state, 411)[0], ('POLICY_RECOVERY_PENDING', None))
        self.assertEqual(state['unhealthy_since_ns'], 411 * SEC)
        self.assertEqual(self.assess(state, 441, unit={**ACTIVE, 'InvocationID': 'b' * 32})[0],
                         ('POLICY_RECOVERY_PENDING', None))
        self.assertEqual(state['unhealthy_since_ns'], 441 * SEC)

    def test_observation_cannot_inherit_hang_evidence_when_armed(self):
        state = policy.blank_state(201 * SEC, False)
        for tick in (201, 231, 261, 291, 321):
            self.assess(state, tick, armed=False)
        self.assertEqual(self.assess(state, 351, armed=True)[0], ('POLICY_RECOVERY_PENDING', None))
        self.assertEqual(state['unhealthy_since_ns'], 351 * SEC)

    def test_attempt_budget_and_corrupt_future_counters(self):
        state = policy.blank_state(201 * SEC, True)
        self.assertIsNone(policy.reserve_attempt(state, 201 * SEC))
        self.assertEqual(policy.reserve_attempt(state, 250 * SEC), 'POLICY_RECOVERY_COOLDOWN')
        self.assertIsNone(policy.reserve_attempt(state, 351 * SEC))
        self.assertEqual(policy.reserve_attempt(state, 999 * SEC), 'POLICY_RECOVERY_BUDGET_EXHAUSTED')
        self.assertEqual(self.assess(state, 2200)[0], ('POLICY_RECOVERY_PENDING', None))
        self.assertEqual(state['attempts'], [])
        for changes in ({'sample_ns': 2300 * SEC}, {'attempts': [9999 * SEC]},
                        {'last_miss_ns': -30}, {'armed': 1}, {'misses': True}):
            with self.subTest(changes=changes), self.assertRaises(policy.PolicyError):
                policy.validate_state({**state, **changes}, 2200 * SEC)

    def test_cycle_releases_admin_lock_before_recovery_and_persists_attempt(self):
        state = policy.blank_state(201 * SEC, True)
        held = set()

        @contextlib.contextmanager
        def hold(path):
            held.add(path)
            try:
                yield
            finally:
                held.remove(path)

        def recover(request):
            self.assertNotIn(policy.ADMIN_LOCK, held)
            self.assertEqual(state['attempts'], [201 * SEC])
            self.assertEqual(request['mode'], 'failed')
            return {'status': 'recovered', 'code': 'CLOUD_RECOVERED', 'archived': 7}

        runner = SimpleNamespace(inspect_unit=Mock(return_value=FAILED), recover=Mock(side_effect=recover))
        with (patch.object(policy, 'exclusive_lock', hold), patch.object(policy, 'armed_mode', return_value=True),
              patch.object(policy, 'maintenance_active', return_value=False),
              patch.object(policy.time, 'monotonic_ns', return_value=201 * SEC),
              patch.object(policy, 'read_state', return_value=state),
              patch.object(policy, 'write_state') as write,
              patch.object(policy, 'sample_memory', return_value={'memory_pressure': 'critical'})):
            self.assertEqual(policy.run_cycle(runner), {'status': 'recovered', 'mode': 'armed',
                'code': 'CLOUD_RECOVERED', 'memory_pressure': 'critical', 'archived': 7})
            write.assert_called_once()

    def test_interrupted_stop_requires_arming_and_uses_existing_budget(self):
        unit = {**ACTIVE, 'ActiveState': 'inactive', 'SubState': 'dead', 'MainPID': '0'}
        resume = {'mode': 'resume', 'invocation_id': 'a' * 32, 'pid': 100, 'stopped_at': 100 * 10**6}
        now = 400 * SEC
        state = policy.blank_state(now, True)
        state['attempts'] = [200 * SEC]
        runner = SimpleNamespace(inspect_unit=Mock(return_value=unit), interrupted_recovery=Mock(return_value=resume),
                                 recover=Mock(return_value={'status': 'recovered', 'code': 'RECOVERED', 'archived': 0}))
        with (patch.object(policy, 'exclusive_lock', lambda _: contextlib.nullcontext()),
              patch.object(policy, 'armed_mode', return_value=True) as armed,
              patch.object(policy, 'maintenance_active', return_value=False),
              patch.object(policy.time, 'monotonic_ns', return_value=now),
              patch.object(policy, 'read_state', return_value=state),
              patch.object(policy, 'sample_memory', return_value={}), patch.object(policy, 'write_state')):
            self.assertEqual(policy.run_cycle(runner)['code'], 'RECOVERED')
            runner.recover.assert_called_once_with(resume)
            self.assertEqual(state['attempts'], [200 * SEC, now])
            self.assertEqual(policy.run_cycle(runner)['code'], 'POLICY_RECOVERY_BUDGET_EXHAUSTED')
            runner.interrupted_recovery.reset_mock()
            armed.return_value = False
            self.assertEqual(policy.run_cycle(runner)['code'], 'POLICY_UNIT_INELIGIBLE')
            runner.interrupted_recovery.assert_not_called()

    def test_observe_maintenance_and_admin_lock_skip_runner(self):
        for armed, maintenance, blocked in ((False, False, False), (True, True, False), (True, False, True)):
            state = policy.blank_state(201 * SEC, armed)
            self.assess(state, 201, armed=armed)
            runner = SimpleNamespace(inspect_unit=Mock(return_value=FAILED), recover=Mock())

            @contextlib.contextmanager
            def hold(path):
                if blocked and path == policy.ADMIN_LOCK:
                    raise policy.Busy('POLICY_LOCK_BUSY')
                yield

            with (patch.object(policy, 'exclusive_lock', hold), patch.object(policy, 'armed_mode', return_value=armed),
                  patch.object(policy, 'maintenance_active', return_value=maintenance),
                  patch.object(policy.time, 'monotonic_ns', return_value=231 * SEC),
                  patch.object(policy, 'read_state', return_value=state), patch.object(policy, 'write_state'),
                  patch.object(policy, 'sample_memory', return_value={'memory_pressure': 'normal'})):
                report = policy.run_cycle(runner)
            code = 'POLICY_LOCK_BUSY' if blocked else 'POLICY_MAINTENANCE' if maintenance else 'POLICY_CRASH_CONFIRMED'
            self.assertEqual(report['code'], code)
            self.assertEqual(state['misses'], 0)
            self.assertEqual(state['attempts'], [])
            runner.recover.assert_not_called()
            if maintenance or blocked:
                runner.inspect_unit.assert_not_called()

    def test_pressure_is_reported_and_healthy_unit_does_not_restart(self):
        with tempfile.TemporaryDirectory() as root, patch.object(policy, 'CGROUP', Path(root)):
            memory = Path(root)
            (memory / 'memory.current').write_text('940\n')
            (memory / 'memory.max').write_text('1000\n')
            self.assertEqual(policy.sample_memory(), {'memory_pressure': 'critical', 'memory_percent': 94})
            runner = SimpleNamespace(inspect_unit=Mock(return_value=ACTIVE), recover=Mock())
            with (patch.object(policy, 'exclusive_lock', lambda _: contextlib.nullcontext()),
                  patch.object(policy, 'armed_mode', return_value=True),
                  patch.object(policy, 'maintenance_active', return_value=False),
                  patch.object(policy.time, 'monotonic_ns', return_value=231 * SEC),
                  patch.object(policy, 'read_state', side_effect=policy.blank_state),
                  patch.object(policy, 'write_state'), patch.object(policy, 'probe', return_value=True)):
                report = policy.run_cycle(runner)
            self.assertEqual(report, {'status': 'observed', 'mode': 'armed', 'code': 'POLICY_HEALTHY',
                                      'memory_pressure': 'critical', 'memory_percent': 94})
            runner.recover.assert_not_called()
            (memory / 'memory.max').write_text('max\n')
            self.assertEqual(policy.sample_memory(), {'memory_pressure': 'unavailable'})

    def test_arming_requires_exact_private_marker(self):
        with (patch.object(policy, 'trusted_directory'),
              patch.object(policy, 'read_private', side_effect=[FileNotFoundError, b'armed-v1\n', b'armed\n'])):
            self.assertFalse(policy.armed_mode())
            self.assertTrue(policy.armed_mode())
            with self.assertRaisesRegex(policy.PolicyError, 'POLICY_ARMING_INVALID'):
                policy.armed_mode()

    def test_exact_probe_only_no_redirect_and_timer_without_dependency_start(self):
        with patch.object(policy.http.client, 'HTTPConnection') as factory:
            instance = factory.return_value
            instance.getresponse.return_value.__enter__.return_value.status = 302
            self.assertFalse(policy.probe('/healthz'))
            factory.assert_called_once_with('127.0.0.1', 8787, timeout=2)
            instance.request.assert_called_once()
            with self.assertRaises(policy.PolicyError):
                policy.probe('/unknown')
        service = source.with_suffix('.service').with_name('olume-cloud-recovery.service').read_text()
        self.assertIn('RuntimeDirectoryPreserve=yes', service)
        self.assertNotIn('Requires=olume-cloud.service', service)
        self.assertNotIn('Wants=olume-cloud.service', service)
        self.assertNotIn('Restart=', service)


if __name__ == '__main__':
    unittest.main()
