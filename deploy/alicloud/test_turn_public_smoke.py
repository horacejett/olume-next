"""公网验收编排 BDD；替身不实现 TURN，真实协议验收见独立 real 测试。"""
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('turn-public-smoke.py').resolve()
spec = importlib.util.spec_from_file_location('public_turn', SCRIPT)
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)
PASSWORD = 'S' * 27 + '='

FAKE = '''#!/usr/bin/python3 -I
import json,os,signal,sys,time
from pathlib import Path
root=Path(__file__).parent
if sys.argv[1:] == ['--olume-probe-version']:
    print('olume-public-turn-v1')
    raise SystemExit(0)
raw=sys.stdin.buffer.read()
with (root/'trace').open('a') as f: f.write(json.dumps(sys.argv[1:])+'\\n')
mode=(root/'mode').read_text()
if mode in ('timeout','interrupt'):
    (root/'child.pid').write_text(str(os.getpid()))
    if mode=='interrupt': os.kill(os.getppid(),signal.SIGTERM)
    time.sleep(10)
if mode=='huge': print('x'*2000000); raise SystemExit(0)
print('SYNTHETIC_SECRET_RAW_LOG_MUST_NOT_ESCAPE')
print(raw.decode())
print('peer=198.51.100.17:49170 url=turn:private.invalid secret=NEVER_RETURN_THIS')
if '-S' in sys.argv:
    print('OLUME_TLS_VERIFIED')
wrong=raw.splitlines()[1] != b'SSSSSSSSSSSSSSSSSSSSSSSSSSS='
if wrong and mode!='bypass':
    print('OLUME_AUTH_REJECTED_401' if mode!='disconnect' else 'Cannot complete Allocation')
    raise SystemExit(76 if mode!='disconnect' else 1)
if '-S' in sys.argv: print('OLUME_TLS_VERIFIED\\nOLUME_TLS_VERIFIED')
for _ in range(3): print('OLUME_ALLOCATE_AUTHENTICATED')
if mode!='no-release':
    for _ in range(3): print('OLUME_RELEASE_ACKNOWLEDGED')
print('tot_send_msgs=20, tot_recv_msgs='+('0' if mode=='pool' else '19' if mode=='lost' else '20'))
print('Total lost packets '+('20' if mode=='pool' else '0')+' (0.000000%), total send dropped 0')
'''


class PublicSmokeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='public-turn-bdd-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.tool = self.root / 'turnutils_uclient'
        self.tool.write_text(FAKE)
        self.tool.chmod(0o755)
        self.mode = self.root / 'mode'
        self.mode.write_text('ok')
        self.expiry = int(time.time()) + 600
        self.value = {'iceServers': [{'urls': sorted(smoke.URLS), 'username': str(self.expiry) + ':' + 'a' * 64,
                                     'credential': PASSWORD}],
                      'expiresAt': datetime.fromtimestamp(self.expiry, timezone.utc).isoformat().replace('+00:00', 'Z')}
        self.credentials = self.root / 'ice.json'
        self.save()

    def save(self):
        self.credentials.write_text(json.dumps(self.value))
        self.credentials.chmod(0o600)

    def cli(self, digest=None):
        return subprocess.run([sys.executable, '-I', str(SCRIPT), '--uclient', str(self.tool), '--uclient-sha256',
                               digest or hashlib.sha256(self.tool.read_bytes()).hexdigest(), '--credentials-file', str(self.credentials)],
                              capture_output=True, text=True, timeout=15)

    def test_private_https_response_is_used_without_shared_secret(self):
        payload, expiry = smoke.read_credentials(self.credentials)
        self.assertEqual(expiry, self.expiry)
        self.assertEqual(payload.splitlines()[1], PASSWORD.encode())

    def test_all_three_transports_require_positive_negative_and_recovery(self):
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(list(report['checks']), ['udp', 'tcp', 'tls'])
        for row in report['checks'].values():
            self.assertTrue(row['wrongPasswordRejected'])
            self.assertEqual(row['before']['releaseAcknowledgements'], 3)
        calls = [json.loads(line) for line in (self.root/'trace').read_text().splitlines()]
        self.assertEqual(len(calls), 9)
        for argv in calls:
            self.assertEqual(argv[-1], 'c.olume.cn')
            for forbidden in ('-W', '-w', '-u', '-T', '-N', '-R', '-O'):
                self.assertNotIn(forbidden, argv)
        self.assertNotIn(PASSWORD, result.stdout + result.stderr + json.dumps(calls))
        self.assertNotIn('SYNTHETIC_SECRET_RAW_LOG', result.stdout + result.stderr)
        self.assertEqual({p.name for p in self.root.iterdir()}, {'ice.json', 'mode', 'trace', 'turnutils_uclient'})

    def test_public_tool_digest_and_profile_are_required(self):
        result = self.cli('0'*64)
        self.assertIn('TOOL_DIGEST_MISMATCH', result.stderr)
        self.assertFalse((self.root/'trace').exists())
        self.tool.write_text(FAKE.replace('olume-public-turn-v1', 'upstream-unpatched'))
        self.assertIn('PATCHED_UCLIENT_REQUIRED', self.cli().stderr)

    def test_world_readable_symlink_and_hardlink_credentials_reject(self):
        self.credentials.chmod(0o644)
        with self.assertRaises(smoke.SmokeError): smoke.read_credentials(self.credentials)
        self.credentials.chmod(0o600)
        linked = self.root/'linked'
        linked.symlink_to(self.credentials)
        with self.assertRaises(OSError): smoke.read_credentials(linked)
        linked.unlink()
        os.link(self.credentials, linked)
        with self.assertRaises(smoke.SmokeError): smoke.read_credentials(self.credentials)

    def test_stale_expiry_other_host_and_shared_secret_input_reject(self):
        original = json.loads(json.dumps(self.value))
        for change in ('expiry', 'host', 'secret', 'type', 'empty'):
            self.value = json.loads(json.dumps(original))
            if change == 'expiry': self.value['expiresAt'] = '2020-01-01T00:00:00Z'
            if change == 'host': self.value['iceServers'][0]['urls'][0] = 'turn:unapproved.invalid:3478?transport=udp'
            if change == 'secret': self.value['sharedSecret'] = 'SYNTHETIC_NOT_ACCEPTED'
            if change == 'type': self.value['iceServers'][0]['credential'] = 1
            if change == 'empty': self.value['iceServers'] = []
            self.save()
            with self.assertRaises(smoke.SmokeError): smoke.read_credentials(self.credentials)

    def test_duplicate_json_oversize_and_bad_utf8_reject(self):
        for raw in (b'{"iceServers":[],"iceServers":[]}', b'x'*16385, b'\xff'):
            self.credentials.write_bytes(raw)
            with self.assertRaises(smoke.SmokeError): smoke.read_credentials(self.credentials)

    def test_loss_missing_release_and_auth_bypass_fail_without_raw_logs(self):
        for mode in ('lost', 'no-release', 'bypass', 'disconnect'):
            self.mode.write_text(mode)
            result = self.cli()
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, '')
            self.assertFalse(json.loads(result.stderr)['cleanupConfirmed'])
            self.assertNotIn('SYNTHETIC_SECRET', result.stderr)
            self.assertNotIn(PASSWORD, result.stderr)

    def test_exact_twenty_and_verified_tls_markers_are_required(self):
        log = ('OLUME_ALLOCATE_AUTHENTICATED\n'*3 + 'OLUME_RELEASE_ACKNOWLEDGED\n'*3
               + 'tot_send_msgs=20, tot_recv_msgs=20\nTotal lost packets 0 (0%), total send dropped 0')
        self.assertEqual(smoke.transfer_result(0, log, 'udp')['sent'], 20)
        for changed in (log.replace('=20', '=21'), log.replace('dropped 0', 'dropped 2'), log.replace('lost packets 0', 'lost packets 1')):
            with self.assertRaises(smoke.SmokeError): smoke.transfer_result(0, changed, 'udp')
        with self.assertRaisesRegex(smoke.SmokeError, 'TLS_IDENTITY'): smoke.transfer_result(0, log, 'tls')

    def test_failed_cli_reports_only_allowed_numeric_diagnostics(self):
        self.mode.write_text('pool')
        result = self.cli()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertEqual(json.loads(result.stderr), {'status': 'error', 'code': 'INCOMPLETE_TRANSFER',
            'cleanupConfirmed': False, 'diagnostics': {'transport': 'udp', 'exitCode': 0,
            'sent': 20, 'received': 0, 'lost': 20, 'dropped': 0,
            'authenticatedAllocations': 3, 'releaseAcknowledgements': 3}})
        for secret in (PASSWORD, self.value['iceServers'][0]['username'], '198.51.100.17', 'private.invalid', 'NEVER_RETURN_THIS'):
            self.assertNotIn(secret, result.stderr)
        self.assertEqual(len((self.root/'trace').read_text().splitlines()), 1)

    def test_protocol_errors_are_bounded_codes_and_fixed_stages_without_remote_text(self):
        raw = ('error 486 (Allocation Bandwidth Quota Reached NEVER_RETURN_THIS username=private)\n'
               'create permission error 403 (peer=198.51.100.17)\n'
               'error 486 (duplicate) error 123456789 (bad)\n'
               'Cannot complete Allocation\nrecv: Connection refused private.invalid\n')
        result = smoke.safe_diagnostics('udp', 255, raw)
        self.assertEqual(result['stunErrorCodes'], [403, 486])
        self.assertEqual(result['failureStages'], ['allocation', 'allocation-bandwidth-quota', 'permission', 'receive'])
        self.assertEqual(result['systemErrors'], ['connection-refused'])
        encoded = json.dumps(result)
        for forbidden in ('NEVER_RETURN_THIS', 'username', '198.51.100.17', 'private.invalid', '123456789'):
            self.assertNotIn(forbidden, encoded)

    def test_failed_transport_and_exit_code_are_preserved(self):
        payload, _ = smoke.read_credentials(self.credentials)
        for transport in ('udp', 'tcp', 'tls'):
            with patch.object(smoke, 'run_tool', return_value=(7, 'raw secret and address')):
                with self.assertRaises(smoke.SmokeError) as caught:
                    smoke.run_case(self.tool, transport, payload, None)
            self.assertEqual(caught.exception.diagnostics, {'transport': transport, 'exitCode': 7,
                'sent': None, 'received': None, 'lost': None, 'dropped': None,
                'authenticatedAllocations': 0, 'releaseAcknowledgements': 0})

    def test_diagnostics_use_final_summary_not_progress_or_malformed_counts(self):
        progress = '2026-11-02T22:00:00 INFO start_mclient: msz=2, tot_send_msgs=10, tot_recv_msgs=8\n'
        partial = smoke.safe_diagnostics('udp', None, progress + 'OLUME_ALLOCATE_AUTHENTICATED\n')
        self.assertIsNone(partial['sent'])
        self.assertIsNone(partial['exitCode'])
        self.assertEqual(partial['authenticatedAllocations'], 1)
        complete = progress + '2026-11-02T22:00:01 INFO start_mclient: tot_send_msgs=20, tot_recv_msgs=0\n'
        complete += '2026-11-02T22:00:01 INFO Total lost packets 20 (100.000000%), total send dropped 0 (0.000000%)\n'
        diagnostics = smoke.safe_diagnostics('udp', 0, complete)
        self.assertEqual([diagnostics[key] for key in ('sent', 'received', 'lost', 'dropped')], [20, 0, 20, 0])
        self.assertIsNone(smoke.safe_diagnostics('udp', 0, complete.replace('=20,', '=200000000000000000000,'))['sent'])

    def test_timeout_and_output_limit_fail_and_reap_owned_child(self):
        payload, _ = smoke.read_credentials(self.credentials)
        for mode, code in (('timeout', 'TOOL_TIMEOUT'), ('huge', 'TOOL_OUTPUT_LIMIT')):
            self.mode.write_text(mode)
            with patch.object(smoke, 'TIMEOUT', 1):
                with self.assertRaisesRegex(smoke.SmokeError, code) as caught:
                    smoke.run_tool(smoke.client_command(self.tool, 'udp', None), payload, transport='udp')
            self.assertEqual(caught.exception.diagnostics['transport'], 'udp')
            self.assertIsNone(caught.exception.diagnostics['sent'])
            if mode == 'timeout':
                with self.assertRaises(ProcessLookupError): os.kill(int((self.root/'child.pid').read_text()), 0)

    def test_sigterm_reports_fixed_failure_and_closes_child(self):
        self.mode.write_text('interrupt')
        result = self.cli()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stderr)['code'], 'INTERRUPTED_CLEANUP_UNCONFIRMED')
        self.assertEqual(json.loads(result.stderr)['diagnostics']['transport'], 'udp')
        self.assertEqual(result.stdout, '')
        with self.assertRaises(ProcessLookupError): os.kill(int((self.root/'child.pid').read_text()), 0)

    def test_expiring_mid_run_does_not_continue(self):
        payload, _ = smoke.read_credentials(self.credentials)
        with self.assertRaisesRegex(smoke.SmokeError, 'EXPIRE_DURING_TEST'):
            smoke.execute_cases(self.tool, payload, time.time()+20, None)
        self.assertFalse((self.root/'trace').exists())

    def test_tool_symlink_or_writable_permissions_reject(self):
        self.tool.chmod(0o775)
        with self.assertRaises(smoke.SmokeError): smoke.checked_file(self.tool, True)
        self.tool.chmod(0o755)
        linked=self.root/'linked'
        linked.symlink_to(self.tool)
        with self.assertRaises(smoke.SmokeError): smoke.checked_file(linked, True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
