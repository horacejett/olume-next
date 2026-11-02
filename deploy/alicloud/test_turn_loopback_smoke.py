"""编排安全测试：工具替身不实现 TURN；真实 coturn 数据面留给总控服务器验收。"""
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import sys
import subprocess
import time
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('turn-loopback-smoke.py')
spec = importlib.util.spec_from_file_location('turn_loopback_smoke', SCRIPT)
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)

# 只模拟退出码、日志和进程生命周期，不冒充官方 TURN 协议验收。
FAKE_TOOL = '''#!/usr/bin/python3
import json, os, signal, socket, sys, time
from pathlib import Path
mode = (Path(__file__).parent / 'mode').read_text()
args = sys.argv[1:]
if args == ['--version']:
    print('4.17.0' if mode == 'wrong-version' else '4.18.0')
    raise SystemExit(0)
with open('commands.jsonl', 'a') as output:
    output.write(json.dumps({'tool': Path(__file__).name, 'args': args, 'pid': os.getpid(), 'env': dict(os.environ)}) + '\\n')
if Path(__file__).name == 'turnserver':
    if mode == 'server-exit':
        raise SystemExit(3)
    if mode == 'server-hang':
        time.sleep(30)
    if mode == 'ignore-term':
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    port = int(next(value.split('=', 1)[1] for value in args if value.startswith('--listening-port=')))
    sock = socket.socket()
    sock.bind(('127.0.0.1', port))
    sock.listen()
    Path('server-pid.txt').write_text(str(os.getpid()))
    while True:
        client, _ = sock.accept()
        client.close()
if mode == 'client-timeout':
    time.sleep(30)
if 'synthetic-negative' in args:
    if mode == 'false-auth-pass':
        print('start_mclient: tot_send_msgs=20, tot_recv_msgs=20')
        raise SystemExit(0)
    if mode == 'connection-failure':
        print('cannot connect to remote addr')
    else:
        print('Cannot complete Allocation')
    raise SystemExit(255)
if mode == 'zero-traffic':
    print('start_mclient: tot_send_msgs=0, tot_recv_msgs=0')
else:
    print('start_mclient: tot_send_msgs=20, tot_recv_msgs=20')
print('Total lost packets 0 (0.000000%), total send dropped 0 (0.000000%)')
'''


class LoopbackTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='olume-turn-wrapper-', dir='/tmp')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.tools = self.root / 'tools'
        self.tools.mkdir()
        for name in ('turnserver', 'turnutils_uclient'):
            (self.tools / name).write_text(FAKE_TOOL)
            (self.tools / name).chmod(0o755)
        (self.tools / 'mode').write_text('ok')
        self.target = self.root / 'new-run'

    def run_smoke(self, mode='ok'):
        (self.tools / 'mode').write_text(mode)
        return smoke.run_smoke(str(self.tools), str(self.target))

    def commands(self):
        return [json.loads(line) for line in (self.target / 'commands.jsonl').read_text().splitlines()]

    def assert_stopped(self):
        for command in self.commands():
            with self.assertRaises(ProcessLookupError):
                os.kill(command['pid'], 0)

    def test_isolated_success_requires_counts_negative_rejection_and_postcheck(self):
        with patch.dict(os.environ, {'SYNTHETIC_PRODUCTION_SECRET': 'never-inherit', 'LD_PRELOAD': '/never/load'}):
            result = self.run_smoke()
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['scope'], 'isolated-loopback-only')
        for name in ('udp', 'tcp', 'afterNegative'):
            self.assertEqual(result['checks'][name], {'sent': 20, 'received': 20, 'lost': 0, 'dropped': 0})
        self.assertTrue(result['checks']['wrongSecretRejected'])
        commands = self.commands()
        self.assertEqual(len(commands), 5)
        server = commands[0]['args']
        self.assertEqual(server[0], '-n')
        for argument in ('--listening-ip=127.0.0.1', '--relay-ip=127.0.0.1', '--no-tls', '--dtls=0', '--cli=0', '--web-admin=0', '--pidfile='):
            self.assertIn(argument, server)
        self.assertNotIn('-c', server)
        self.assertFalse(any('userdb' in argument or '/etc/' in argument for argument in server))
        self.assertFalse(any(argument in server for argument in ('--no-dtls', '--no-cli', '--daemon')))
        for command in commands:
            self.assertNotIn('SYNTHETIC_PRODUCTION_SECRET', command['env'])
            self.assertNotIn('LD_PRELOAD', command['env'])
        clients = [command['args'] for command in commands[1:]]
        self.assertNotIn('-t', clients[0])
        self.assertTrue(all('-t' in args for args in clients[1:]))
        self.assertTrue(all(args[-1] == '127.0.0.1' for args in clients))
        for args in clients:
            self.assertTrue(args[args.index('-W') + 1].startswith('SYNTHETIC_'))
        serialized = json.dumps(result)
        self.assertNotIn('SYNTHETIC_LOOPBACK_', serialized)
        self.assertEqual(json.loads((self.target / 'result.json').read_text()), result)
        self.assertEqual(self.target.stat().st_mode & 0o777, 0o700)
        self.assertTrue(all((self.target / name).stat().st_mode & 0o777 == 0o600
                            for name in ('server.log', 'udp.log', 'tcp.log', 'wrong-secret.log', 'after-negative.log', 'result.json')))
        self.assert_stopped()

    def test_version_mismatch_never_starts_server(self):
        with self.assertRaisesRegex(smoke.SmokeError, 'COTURN_VERSION_MISMATCH'):
            self.run_smoke('wrong-version')
        self.assertFalse((self.target / 'commands.jsonl').exists())
        self.assertEqual(json.loads((self.target / 'result.json').read_text())['status'], 'error')

    def test_zero_packets_or_auth_bypass_or_network_failure_are_not_success(self):
        for mode, code in [('zero-traffic', 'INCOMPLETE_TRANSFER'), ('false-auth-pass', 'AUTH_REJECTION_NOT_PROVEN'),
                           ('connection-failure', 'AUTH_REJECTION_NOT_PROVEN')]:
            with self.subTest(mode=mode):
                self.target = self.root / mode
                with self.assertRaisesRegex(smoke.SmokeError, code):
                    self.run_smoke(mode)
                self.assert_stopped()

    def test_timeout_and_server_failure_cleanup_only_owned_processes(self):
        for mode in ('client-timeout', 'server-hang', 'server-exit'):
            with self.subTest(mode=mode):
                self.target = self.root / mode
                with patch.object(smoke, 'CLIENT_TIMEOUT', 0.2), patch.object(smoke, 'START_TIMEOUT', 0.3):
                    with self.assertRaises(smoke.SmokeError):
                        self.run_smoke(mode)
                self.assert_stopped()

    def test_sigterm_ignoring_child_is_killed(self):
        self.run_smoke('ignore-term')
        self.assert_stopped()

    def test_wrapper_sigterm_stops_its_server_and_client(self):
        (self.tools / 'mode').write_text('client-timeout')
        process = subprocess.Popen([sys.executable, '-I', '-B', str(SCRIPT), '--tools-dir', str(self.tools),
                                    '--temp-dir', str(self.target)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 5
            trace = self.target / 'commands.jsonl'
            while time.monotonic() < deadline:
                if trace.exists() and any(command['tool'] == 'turnutils_uclient' for command in self.commands()):
                    break
                time.sleep(0.03)
            self.assertTrue((self.target / 'server-pid.txt').exists())
            self.assertTrue(any(command['tool'] == 'turnutils_uclient' for command in self.commands()))
            process.send_signal(signal.SIGTERM)
            output, error = process.communicate(timeout=5)
            self.assertEqual(process.returncode, 1)
            self.assertEqual(output, '')
            self.assertEqual(json.loads(error), {'status': 'error', 'code': 'INTERRUPTED'})
            self.assert_stopped()
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()

    def test_existing_target_never_overwritten(self):
        self.target.mkdir()
        marker = self.target / 'keep'
        marker.write_text('existing')
        with self.assertRaisesRegex(smoke.SmokeError, 'TARGET_EXISTS'):
            self.run_smoke()
        self.assertEqual(marker.read_text(), 'existing')
        self.assertEqual(list(self.target.iterdir()), [marker])

    def test_root_and_production_users_rejected(self):
        for uid, username in [(0, 'root'), (999, 'olume'), (998, 'olume-turn')]:
            with patch.object(os, 'geteuid', return_value=uid), patch.object(smoke.pwd, 'getpwuid') as user:
                user.return_value.pw_name = username
                with self.assertRaisesRegex(smoke.SmokeError, 'USE_SEPARATE_NONROOT_TEST_USER'):
                    self.run_smoke()
        self.assertFalse(self.target.exists())

    def test_relative_production_path_and_tool_symlinks_rejected(self):
        for tools, temporary in [('relative', str(self.target)), (str(self.tools), '/etc/new-test')]:
            with self.assertRaises(smoke.SmokeError):
                smoke.prepare_paths(tools, temporary)
        binary = self.tools / 'turnutils_uclient'
        binary.unlink()
        binary.symlink_to(self.tools / 'turnserver')
        with self.assertRaisesRegex(smoke.SmokeError, 'INVALID_TOOL_FILE'):
            self.run_smoke()
        self.assertFalse(self.target.exists())

    def test_ports_are_local_high_reserved_then_released(self):
        with smoke.reserved_ports() as (port, minimum, maximum, descriptors):
            self.assertGreaterEqual(port, 20000)
            self.assertLess(maximum, 49160)
            self.assertEqual(maximum - minimum + 1, 32)
            self.assertEqual(len(descriptors), 80)
            self.assertTrue(all(sock.getsockname()[0] == '127.0.0.1' for sock in descriptors))
            with socket.socket() as other:
                with self.assertRaises(OSError):
                    other.bind(('127.0.0.1', port))
        with socket.socket() as other:
            other.bind(('127.0.0.1', port))

    def test_output_parser_rejects_partial_loss_and_missing_summary(self):
        logs = ['', 'tot_send_msgs=20, tot_recv_msgs=19\nTotal lost packets 1 (5%), total send dropped 0 (0%)',
                'tot_send_msgs=20, tot_recv_msgs=20\nTotal lost packets 0 (0%), total send dropped 1 (5%)']
        for text in logs:
            with self.assertRaises(smoke.SmokeError):
                smoke.transfer_result(0, text)
        with self.assertRaisesRegex(smoke.SmokeError, 'CLIENT_FAILED'):
            smoke.transfer_result(1, 'tot_send_msgs=20, tot_recv_msgs=20')


if __name__ == '__main__':
    unittest.main(verbosity=2)
