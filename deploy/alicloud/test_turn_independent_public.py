"""公网独立 peer 合同的本地 BDD；测试构建与生产构建身份分离，禁止连接公网。"""
import argparse
import base64
import contextlib
from datetime import datetime, timezone
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('independent_smoke', Path(__file__).with_name('turn-independent-public-smoke.py'))
smoke = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = smoke
spec.loader.exec_module(smoke)

TEST_PORT, TEST_TLS, TEST_POOL = 39000, 39001, (39008, 39039)
REAL_ENDPOINT = smoke.endpoint


def local_endpoint(line, marker, *, relay):
    # 正式入口不提供此覆写；合成 peer 的 loopback 地址绝不能标成公网证明。
    if relay:
        return REAL_ENDPOINT(line, marker, relay=True)
    port = smoke.mapped.endpoint(line, marker, 1, 65535)
    return '127.0.0.1', port


@contextlib.contextmanager
def synthetic_environment():
    with tempfile.TemporaryDirectory(prefix='turn-independent-bdd-') as temporary, contextlib.ExitStack() as stack:
        directory = Path(temporary).resolve()
        reserved = []
        try:
            for port in range(TEST_PORT, TEST_POOL[1] + 1):
                for kind in (socket.SOCK_STREAM, socket.SOCK_DGRAM):
                    item = socket.socket(socket.AF_INET, kind)
                    if kind == socket.SOCK_STREAM:
                        # 可复用夹具关闭后的TIME_WAIT；仍拒绝已有监听端口，UDP保持独占。
                        item.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                    reserved.append(item)
                    stack.callback(item.close)
                    item.bind(('127.0.0.1', port))
        except Exception:
            for item in reserved:
                item.close()
            raise
        cert, key = directory / 'cert.pem', directory / 'key.pem'
        result = subprocess.run([str(OPENSSL), 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                                 '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
                                 '-keyout', str(key), '-out', str(cert)], capture_output=True, timeout=15,
                                env=smoke.public.CLEAN_ENV)
        if result.returncode:
            raise RuntimeError('合成证书生成失败')
        secret = 'SYNTHETIC_' + secrets.token_hex(32)
        expires = int(time.time()) + 600
        username = str(expires) + ':' + 'a' * 64
        password = base64.b64encode(hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()).decode()
        payload = (username + '\n' + password + '\n').encode()
        command = smoke.mapped.loop.server_command(TOOLS / 'turnserver', TEST_PORT, *TEST_POOL, secret)
        command.remove('--no-stun')
        command.remove('--no-tls')
        # 与新实例相同的配额和带宽上限，避免无上限夹具掩盖释放时序问题。
        command.remove('--total-quota=16')
        command.remove('--relay-threads=1')
        command.extend(['--total-quota=40', '--relay-threads=2', '--max-bps=1048576', '--bps-capacity=4194304'])
        command.extend(['--tls-listening-port=' + str(TEST_TLS), '--cert=' + str(cert), '--pkey=' + str(key)])
        for item in reserved:
            item.close()
        server = stack.enter_context(smoke.mapped.loop.child(command, directory / 'server.log', directory))
        smoke.mapped.loop.wait_ready(server, TEST_PORT)
        for name, value in (('HOST', 'localhost'), ('SERVER', '127.0.0.1'), ('PORT', TEST_PORT),
                            ('TLS_PORT', TEST_TLS), ('POOL', TEST_POOL), ('endpoint', local_endpoint)):
            stack.enter_context(patch.object(smoke, name, value))
        yield SimpleNamespace(directory=directory, certificate=cert, payload=payload, expires=expires)


def read_stdin(value):
    raw = value if isinstance(value, bytes) else json.dumps(value).encode()
    read_fd, write_fd = os.pipe()
    # 测试输入很小；大输入单独使用临时文件描述符以免堵塞管道写入。
    os.write(write_fd, raw)
    os.close(write_fd)
    with os.fdopen(read_fd, 'rb') as stream:
        return smoke.read_credentials(stream)


class InputTests(unittest.TestCase):
    def credential(self):
        expiry = int(time.time()) + 600
        return {'iceServers': [{'urls': sorted(smoke.public.URLS), 'username': str(expiry) + ':' + 'a' * 64,
                                'credential': 'A' * 27 + '='}],
                'expiresAt': datetime.fromtimestamp(expiry, timezone.utc).isoformat().replace('+00:00', 'Z')}

    def test_stdin_credentials_are_strict_short_lived_and_not_arguments(self):
        value = self.credential()
        payload, expires = read_stdin(value)
        self.assertEqual(len(payload.splitlines()), 2)
        self.assertGreater(expires, time.time())
        for raw in (b'{}', b'{"iceServers":[],"iceServers":[]}', b'[]', b'null', b'bad', b'\xff'):
            with self.assertRaises(smoke.public.SmokeError):
                read_stdin(raw)
        value['iceServers'][0]['urls'][0] = 'turn:unapproved.invalid:3478?transport=udp'
        with self.assertRaises(smoke.public.SmokeError):
            read_stdin(value)
        with self.assertRaisesRegex(smoke.public.SmokeError, 'PIPE_ICE_RESPONSE_REQUIRED'):
            smoke.read_credentials(SimpleNamespace(isatty=lambda: True))

    def test_input_size_expiry_and_invalid_cli_never_echo_credentials(self):
        value = self.credential()
        expiry = int(time.time()) - 1
        value['iceServers'][0]['username'] = str(expiry) + ':' + 'a' * 64
        value['expiresAt'] = datetime.fromtimestamp(expiry, timezone.utc).isoformat().replace('+00:00', 'Z')
        with self.assertRaisesRegex(smoke.public.SmokeError, 'FRESH_ICE_CREDENTIALS_REQUIRED'):
            read_stdin(value)
        with tempfile.TemporaryFile() as stream:
            stream.write(b'x' * 16385)
            stream.seek(0)
            with self.assertRaisesRegex(smoke.public.SmokeError, 'ICE_INPUT_TOO_LARGE'):
                smoke.read_credentials(stream)
        result = subprocess.run([sys.executable, '-I', str(Path(smoke.__file__)), '--password', 'SYNTHETIC_RAW_SECRET'],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(json.loads(result.stderr)['code'], 'INVALID_ARGUMENTS')
        self.assertNotIn('SYNTHETIC', result.stdout + result.stderr)

    def test_endpoint_pool_and_independent_global_mapping_are_exact(self):
        self.assertEqual(REAL_ENDPOINT(b'OLUME_RELAY_ENDPOINT 120.76.219.42 49160', b'OLUME_RELAY_ENDPOINT', relay=True),
                         ('120.76.219.42', 49160))
        for line in (b'OLUME_RELAY_ENDPOINT 120.76.219.42 49159', b'OLUME_RELAY_ENDPOINT 120.76.219.42 49260',
                     b'OLUME_RELAY_ENDPOINT 120.76.219.43 49160'):
            with self.assertRaises(smoke.public.SmokeError):
                REAL_ENDPOINT(line, b'OLUME_RELAY_ENDPOINT', relay=True)
        for ip in ('127.0.0.1', '10.0.0.30', '100.64.0.1', '198.51.100.1', '224.0.0.1', '120.76.219.42'):
            with self.assertRaises(smoke.public.SmokeError):
                REAL_ENDPOINT(('OLUME_STUN_MAPPING ' + ip + ' 50000').encode(), b'OLUME_STUN_MAPPING', relay=False)
        with patch.object(smoke.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=b'["198.51.100.1"]')):
            with self.assertRaisesRegex(smoke.public.SmokeError, 'DNS_DOES_NOT_MATCH_APPROVED_INSTANCE'):
                smoke.check_dns()
        with patch.object(smoke.subprocess, 'run', side_effect=subprocess.TimeoutExpired('fixed-dns', 5)):
            with self.assertRaisesRegex(smoke.public.SmokeError, 'APPROVED_DNS_LOOKUP_TIMEOUT'):
                smoke.check_dns()

    def test_production_entry_refuses_synthetic_binary_before_network(self):
        for name, flag in (('turnutils_uclient', '--olume-independent-probe-version'), ('turnutils_peer', '--olume-independent-peer-version')):
            tool = TOOLS / name
            with self.assertRaisesRegex(smoke.public.SmokeError, 'PRODUCTION_INDEPENDENT_PROFILE_REQUIRED'):
                smoke.checked_tool(tool, hashlib.sha256(tool.read_bytes()).hexdigest(), flag)

    def test_diagnostics_never_return_raw_logs_nonce_or_peer_address(self):
        raw = 'SYNTHETIC_SECRET 198.51.100.123\nOLUME_PUBLIC_STUN_ERROR channel_bind 403\n'
        result = smoke.diagnostics('udp', 'allocate-and-bind', 80, raw, 79, raw)
        self.assertEqual(result['stunErrors'], [{'phase': 'channel_bind', 'code': 403}])
        self.assertNotIn('SYNTHETIC', json.dumps(result))
        self.assertNotIn('198.51.100', json.dumps(result))
        self.assertFalse(result['releaseAcknowledgementsComplete'])


class NativeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        for name, flag in (('turnutils_uclient', '--olume-independent-probe-version'), ('turnutils_peer', '--olume-independent-peer-version')):
            code, version = smoke.public.run_tool([str(TOOLS / name), flag])
            if code != 0 or version != 'olume-public-independent-synthetic-v1\n':
                raise RuntimeError('只允许合成构建，禁止将生产工具接入本地夹具')

    def setUp(self):
        # 故意失败的用例可能留下等待1秒删除的allocation；每例使用独立服务。
        self.environment = synthetic_environment()
        self.fixture = self.environment.__enter__()

    def tearDown(self):
        self.environment.__exit__(None, None, None)

    def test_udp_tcp_tls_positive_wrong_password_and_recovery(self):
        result = smoke.execute(TOOLS / 'turnutils_uclient', TOOLS / 'turnutils_peer', self.fixture.payload,
                               self.fixture.expires, self.fixture.certificate)
        for checks in result.values():
            self.assertTrue(checks['wrongPasswordRejected'])
            for stage in ('before', 'after'):
                self.assertEqual(checks[stage]['received'], 20)
                self.assertEqual(checks[stage]['releaseAcknowledgements'], 2)
                self.assertTrue(checks[stage]['relayEndpointPunchVerified'])
                self.assertTrue(checks[stage]['exactRelayReturnVerified'])
        OUTPUT.write_text(json.dumps({'status': 'ok', 'scope': 'public-profile-synthetic-contract-only',
                                      'publicRelayPoolVerified': False, 'checks': result}) + '\n')

    def test_endpoint_dependent_mapping_is_rejected_without_rebind_or_data(self):
        # 同一私网端点对STUN/relay的不同映射，用两个UDP socket模拟；TURN服务器及uclient均真实。
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as listener_mapping, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as relay_mapping:
            listener_mapping.bind(('127.0.0.1', 0))
            relay_mapping.bind(('127.0.0.1', 0))
            peer = listener_mapping.getsockname()
            nonce = secrets.token_bytes(48)
            command = smoke.client_command(TOOLS / 'turnutils_uclient', peer, 'udp', None)
            with smoke.mapped.child(command, self.fixture.directory) as client:
                client.send(self.fixture.payload + nonce.hex().encode() + b'\n')
                relay = smoke.endpoint(client.until(b'OLUME_RELAY_ENDPOINT '), b'OLUME_RELAY_ENDPOINT', relay=True)
                relay_mapping.sendto(b'OLUME-PUNCH-0001' + nonce, relay)
                client.send(b'PUNCH\n', close=True)
                code, log = client.finish()
            self.assertEqual(code, 80)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_PUBLIC_ENDPOINT_DEPENDENT_MAPPING'), 1)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_PUBLIC_PUNCH_VERIFIED'), 0)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_PEER_ECHO_VERIFIED'), 0)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_RELEASE_ACKNOWLEDGED'), 2)

    def peer_return_failure(self, *, wrong_source):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as relay, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as other:
            relay.bind(('127.0.0.1', TEST_POOL[1] - 1))
            other.bind(('127.0.0.1', TEST_POOL[1]))
            relay.settimeout(5)
            nonce = secrets.token_bytes(48)
            with smoke.mapped.child([str(TOOLS / 'turnutils_peer'), '--olume-independent-peer'], self.fixture.directory) as peer:
                peer.send(nonce.hex().encode() + b'\n')
                smoke.endpoint(peer.until(b'OLUME_STUN_MAPPING '), b'OLUME_STUN_MAPPING', relay=False)
                peer.send(('127.0.0.1 ' + str(TEST_POOL[1] - 1) + '\n').encode(), close=True)
                packet, source = relay.recvfrom(128)
                self.assertEqual(packet, b'OLUME-PUNCH-0001' + nonce)
                if wrong_source:
                    other.sendto(b'OLUME-ACK---0001' + nonce, source)
                code, log = peer.finish()
            self.assertEqual(code, 80)
            marker = 'OLUME_PUBLIC_RETURN_SOURCE_MISMATCH' if wrong_source else 'OLUME_PUBLIC_RETURN_NOT_OBSERVED'
            self.assertEqual(smoke.public.marker_count(log, marker), 1)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_MAPPED_PEER_ECHO_VERIFIED'), 0)

    def test_changed_public_return_port_is_not_accepted_even_inside_pool(self):
        self.peer_return_failure(wrong_source=True)

    def test_endpoint_filtering_or_missing_return_is_failure_not_nat_success(self):
        self.peer_return_failure(wrong_source=False)

    def test_corrupt_punch_is_not_a_success_and_releases_allocations(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as mapping:
            mapping.bind(('127.0.0.1', 0))
            nonce = secrets.token_bytes(48)
            command = smoke.client_command(TOOLS / 'turnutils_uclient', mapping.getsockname(), 'udp', None)
            with smoke.mapped.child(command, self.fixture.directory) as client:
                client.send(self.fixture.payload + nonce.hex().encode() + b'\n')
                relay = smoke.endpoint(client.until(b'OLUME_RELAY_ENDPOINT '), b'OLUME_RELAY_ENDPOINT', relay=True)
                mapping.sendto(b'OLUME-PUNCH-0001' + secrets.token_bytes(48), relay)
                client.send(b'PUNCH\n', close=True)
                code, log = client.finish()
            self.assertEqual(code, 80)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_PUBLIC_PUNCH_VERIFIED'), 0)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_RELEASE_ACKNOWLEDGED'), 2)


@contextlib.contextmanager
def quota_environment(*, count_limit=False):
    original = smoke.mapped.loop.server_command

    def command(*args):
        result = original(*args) + ['--include-reason-string']
        if count_limit:
            result[result.index('--user-quota=8')] = '--user-quota=2'
        return result

    # reason 仅本地夹具开启，真实生产默认可能只返回数值486。
    with patch.object(smoke.mapped.loop, 'server_command', command), synthetic_environment() as fixture:
        yield fixture


def c2c_case(fixture, transport='udp', *, negative=False):
    command = smoke.public.client_command(TOOLS / 'turnutils_uclient', transport, fixture.certificate)
    command[-1] = 'localhost'
    command[command.index('-p') + 1] = str(TEST_TLS if transport == 'tls' else TEST_PORT)
    command.extend(['-L', '127.0.0.1'])
    payload = fixture.payload if not negative else fixture.payload.split(b'\n')[0] + b'\nWRONG_SYNTHETIC_PASSWORD\n'
    return smoke.public.run_tool(command, payload, transport=transport)


class QuotaTests(unittest.TestCase):
    def test_refresh_zero_ack_does_not_immediately_free_bandwidth(self):
        with quota_environment() as fixture:
            code, log = c2c_case(fixture)
            smoke.public.transfer_result(code, log, 'udp')
            code, log = c2c_case(fixture, negative=True)
            smoke.public.rejection_result(code, log, 'udp')
            code, log = c2c_case(fixture)
            self.assertEqual(code, 255)
            self.assertIn('error 486 (Allocation Bandwidth Quota Reached)', log)
            counts = smoke.public.safe_diagnostics('udp', code, log)
            self.assertEqual(counts['authenticatedAllocations'], 2)
            self.assertEqual(counts['releaseAcknowledgements'], 1)

    def test_allocation_count_quota_is_a_different_486_branch(self):
        with quota_environment(count_limit=True) as fixture:
            code, log = c2c_case(fixture)
            self.assertEqual(code, 255)
            self.assertIn('error 486 (Allocation Quota Reached)', log)
            self.assertNotIn('Allocation Bandwidth Quota Reached', log)

    def test_full_c2c_matrix_after_release_settling_preserves_limits(self):
        results = {}
        with quota_environment() as fixture:
            for transport in ('udp', 'tcp', 'tls'):
                cases = {}
                for phase in ('before', 'wrongPassword', 'after'):
                    code, log = c2c_case(fixture, transport, negative=phase == 'wrongPassword')
                    if phase == 'wrongPassword':
                        smoke.public.rejection_result(code, log, transport)
                        cases[phase] = {'rejected': True}
                    else:
                        cases[phase] = smoke.public.transfer_result(code, log, transport)
                        # 给源码明确的1秒异步删除计时器留出余量；不是失败后自动重试。
                        time.sleep(1.25)
                results[transport] = cases
        OUTPUT.with_name('quota-timing-matrix.json').write_text(json.dumps({
            'status': 'ok', 'scope': 'synthetic-c2c-production-quota-contract',
            'userQuota': 8, 'totalQuota': 40, 'maxBps': 1048576, 'bpsCapacity': 4194304,
            'releaseSettlingSeconds': 1.25, 'publicRelayPoolVerified': False, 'checks': results}) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools-dir', type=Path, required=True)
    parser.add_argument('--openssl', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args, remaining = parser.parse_known_args()
    TOOLS, OPENSSL, OUTPUT = args.tools_dir, args.openssl, args.output
    unittest.main(argv=[__file__, *remaining], verbosity=2)
