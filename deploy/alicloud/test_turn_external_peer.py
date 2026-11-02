"""独立 peer 的真实 coturn 负向 BDD；所有 socket 固定 IPv4 loopback。"""
import argparse
import contextlib
import importlib.util
from pathlib import Path
import socket
import sys
import threading
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('external_peer_smoke', Path(__file__).with_name('turn-external-loopback-smoke.py'))
smoke = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = smoke
spec.loader.exec_module(smoke)


@contextlib.contextmanager
def synthetic_peer(port, mode, captured=None):
    """仅故障注入夹具；正向验收使用未修改的官方 turnutils_peer。"""
    stopped = threading.Event()
    failures = []
    packets = [] if captured is None else captured
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as listener, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as other:
        listener.bind(('127.0.0.1', port))
        other.bind(('127.0.0.1', 0))
        listener.settimeout(0.1)
        def receive():
            first = None
            index = 0
            try:
                while not stopped.is_set():
                    try:
                        packet, relay = listener.recvfrom(2048)
                    except socket.timeout:
                        continue
                    if len(packet) != 64 or relay[0] != '127.0.0.1' or index >= 20:
                        raise ValueError('非预期的合成 peer 数据')
                    first = packet if first is None else first
                    if mode == 'capture':
                        packets.append(packet)
                    if mode == 'corrupt':
                        packet = packet[:-1] + bytes([packet[-1] ^ 1])
                    elif mode == 'duplicate':
                        packet = first
                    elif mode == 'replay':
                        packet = packets[index]
                    if mode != 'drop':
                        (other if mode == 'wrong-source' else listener).sendto(packet, relay)
                    index += 1
            except Exception as error:
                failures.append(error)
        thread = threading.Thread(target=receive, daemon=True)
        thread.start()
        try:
            yield packets
        finally:
            stopped.set()
            thread.join(timeout=2)
            if thread.is_alive() or failures:
                raise RuntimeError('合成 peer 线程失败')


class ExternalPeerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tools = smoke.checked_tools(TOOLS)
        cls.environment = smoke.local_environment(cls.tools, OPENSSL)
        cls.fixture = cls.environment.__enter__()
        cls.client = cls.tools / 'turnutils_uclient'

    @classmethod
    def tearDownClass(cls):
        cls.environment.__exit__(None, None, None)

    def run_client(self, mode, captured=None):
        with synthetic_peer(self.fixture.peer_port, mode, captured):
            code, log = smoke.public.run_tool(smoke.client_command(self.client, self.fixture, 'udp'),
                                               self.fixture.payload, transport='udp')
        self.assertEqual(code, 0)
        self.assertEqual(smoke.public.marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED'), 2)
        self.assertEqual(smoke.public.marker_count(log, 'OLUME_RELEASE_ACKNOWLEDGED'), 2)
        return code, log

    def assert_incomplete(self, mode, received, captured=None):
        code, log = self.run_client(mode, captured)
        with self.assertRaisesRegex(smoke.public.SmokeError, 'EXTERNAL_INCOMPLETE_TRANSFER'):
            smoke.transfer_result(code, log, 'udp')
        stats = smoke.public.safe_diagnostics('udp', code, log)
        self.assertEqual([stats[key] for key in ('sent', 'received', 'lost', 'dropped')], [20, received, 20 - received, 0])
        self.assertEqual(smoke.public.marker_count(log, 'OLUME_PEER_ECHO_VERIFIED'), received)

    def test_corrupt_nonce_is_not_counted(self):
        self.assert_incomplete('corrupt', 0)

    def test_other_source_port_cannot_satisfy_bound_channel(self):
        self.assert_incomplete('wrong-source', 0)

    def test_repeating_one_valid_packet_cannot_fill_twenty(self):
        self.assert_incomplete('duplicate', 1)

    def test_previous_run_nonce_is_rejected(self):
        captured = []
        code, log = self.run_client('capture', captured)
        self.assertEqual(smoke.transfer_result(code, log, 'udp')['freshUniqueEchoes'], 20)
        self.assertEqual(len(captured), 20)
        self.assert_incomplete('replay', 0, captured)

    def test_silent_peer_does_not_become_success(self):
        self.assert_incomplete('drop', 0)

    def test_c2c_send_indication_and_multiple_clients_are_rejected(self):
        for extra in (['-y'], ['-s'], ['-m', '2']):
            command = smoke.client_command(self.client, self.fixture, 'udp')
            code, log = smoke.public.run_tool(command[:-1] + extra + command[-1:], self.fixture.payload)
            self.assertEqual(code, 73)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED'), 0)

    def test_tls_wrong_hostname_and_untrusted_certificate_fail_before_allocate(self):
        for wrong_hostname in (True, False):
            command = smoke.client_command(self.client, self.fixture, 'tls')
            if wrong_hostname:
                command[-1] = '127.0.0.1'
            else:
                position = command.index('-E')
                del command[position:position + 2]
            code, log = smoke.public.run_tool(command, self.fixture.payload)
            self.assertNotEqual(code, 0)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED'), 0)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_TLS_VERIFIED'), 0)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools-dir', type=Path, required=True)
    parser.add_argument('--openssl', type=Path, required=True)
    args, remaining = parser.parse_known_args()
    TOOLS, OPENSSL = args.tools_dir, args.openssl
    unittest.main(argv=[__file__, *remaining], verbosity=2)
