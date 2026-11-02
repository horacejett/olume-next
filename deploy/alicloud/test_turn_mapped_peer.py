"""真实官方 peer/uclient 的同 socket STUN 边界 BDD；所有套接字仅回环。"""
import argparse
import contextlib
import importlib.util
from pathlib import Path
import secrets
import socket
import struct
import sys
import tempfile
import threading
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('mapped_peer_smoke', Path(__file__).with_name('turn-mapped-loopback-smoke.py'))
smoke = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = smoke
spec.loader.exec_module(smoke)


@contextlib.contextmanager
def synthetic_stun(port, mode='ok'):
    """只构造故障回复的测试夹具；正向 STUN/Allocate 使用真实 turnserver。"""
    stopped = threading.Event()
    received, failures = [], []
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as server, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as other:
        server.bind(('127.0.0.1', port))
        other.bind(('127.0.0.1', 0))
        server.settimeout(0.1)
        def receive():
            try:
                while not stopped.is_set():
                    try:
                        request, source = server.recvfrom(2048)
                    except socket.timeout:
                        continue
                    if len(request) != 20 or request[:8] != bytes.fromhex('000100002112a442'):
                        raise ValueError('非预期 STUN 请求')
                    tid = request[8:20]
                    received.append((source, tid))
                    mapped_port = source[1] + (1 if mode == 'changed-mapping' and len(received) == 2 else 0)
                    value = b'\0\1' + struct.pack('!H', mapped_port ^ 0x2112) + bytes(a ^ b for a, b in zip(socket.inet_aton('127.0.0.1'), bytes.fromhex('2112a442')))
                    attr = struct.pack('!HH', 0x0020, 8) + value
                    if mode == 'duplicate-xor': attr += attr
                    if mode == 'missing-xor': attr = b''
                    if mode == 'attribute-overrun': attr = struct.pack('!HH', 0x0020, 20) + value
                    if mode == 'old-tid' and len(received) == 2: tid = received[0][1]
                    if mode == 'wrong-tid': tid = b'\0' * 12
                    packet = struct.pack('!HHI', 0x0103 if mode == 'wrong-method' else 0x0101, len(attr),
                                         0x2112A443 if mode == 'wrong-cookie' else 0x2112A442) + tid + attr
                    if mode == 'truncated': packet = packet[:-1]
                    (other if mode == 'wrong-source' else server).sendto(packet, source)
            except Exception as error:
                failures.append(error)
        thread = threading.Thread(target=receive, daemon=True)
        thread.start()
        try:
            yield received
        finally:
            stopped.set()
            thread.join(timeout=2)
            if thread.is_alive() or failures:
                raise RuntimeError('合成 STUN 线程失败')


@contextlib.contextmanager
def peer_fixture(mode='ok'):
    with smoke.loop.reserved_ports() as (port, minimum, _maximum, sockets), tempfile.TemporaryDirectory(prefix='turn-mapped-bdd-') as temp:
        for descriptor in sockets:
            descriptor.close()
        root = Path(temp).resolve()
        nonce = secrets.token_bytes(48)
        command = [str(TOOLS / 'turnutils_peer'), '--olume-mapped-peer', str(port), str(port + 4)]
        with synthetic_stun(port, mode) as observations, smoke.child(command, root) as peer:
            peer.send(nonce.hex().encode() + b'\n')
            yield peer, nonce, port + 4, minimum, observations


class MappedPeerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        smoke.checked_tools(TOOLS)

    def test_strict_stun_source_transaction_cookie_method_and_attribute_bounds(self):
        for mode in ('wrong-source', 'wrong-tid', 'wrong-cookie', 'wrong-method', 'duplicate-xor',
                     'missing-xor', 'attribute-overrun', 'truncated'):
            with self.subTest(mode=mode), peer_fixture(mode) as (peer, _nonce, _peer_port, _relay_port, seen):
                peer.send(b'', close=True)
                code, log = peer.finish()
                self.assertEqual(code, 79)
                self.assertEqual(len(seen), 1)
                self.assertEqual(smoke.public.marker_count(log, 'OLUME_STUN_MAPPING_VERIFIED'), 0)
                self.assertEqual(smoke.public.marker_count(log, 'OLUME_MAPPED_PEER_ECHO_VERIFIED'), 0)

    def test_second_binding_rejects_previous_tid_and_changed_mapping_on_same_socket(self):
        for mode in ('old-tid', 'changed-mapping'):
            with self.subTest(mode=mode), peer_fixture(mode) as (peer, _nonce, peer_port, relay_port, seen):
                smoke.endpoint(peer.until(b'OLUME_STUN_MAPPING '), b'OLUME_STUN_MAPPING', peer_port, peer_port)
                peer.send(('127.0.0.1 ' + str(relay_port) + '\n').encode(), close=True)
                code, log = peer.finish()
                self.assertEqual(code, 79)
                self.assertEqual(len(seen), 2)
                self.assertEqual(seen[0][0], seen[1][0])
                self.assertNotEqual(seen[0][1], seen[1][1])
                self.assertEqual(smoke.public.marker_count(log, 'OLUME_MAPPED_PEER_READY'), 0)

    def test_peer_rejects_other_source_corrupt_nonce_duplicate_and_wrong_size(self):
        with peer_fixture() as (peer, nonce, peer_port, relay_port, seen), socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as relay, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as other:
            relay.bind(('127.0.0.1', relay_port))
            other.bind(('127.0.0.1', relay_port + 1))
            relay.settimeout(0.15)
            other.settimeout(0.15)
            smoke.endpoint(peer.until(b'OLUME_STUN_MAPPING '), b'OLUME_STUN_MAPPING', peer_port, peer_port)
            peer.send(('127.0.0.1 ' + str(relay_port) + '\n').encode(), close=True)
            self.assertEqual(peer.until(b'OLUME_MAPPED_PEER_READY'), b'OLUME_MAPPED_PEER_READY')
            target = ('127.0.0.1', peer_port)
            packet = struct.pack('=i', 0) + b'\0' * 12 + nonce
            relay.sendto(packet, target)
            self.assertEqual(relay.recvfrom(128), (packet, target))
            for sender, bad in ((relay, packet), (other, packet), (relay, packet[:-1] + bytes([packet[-1] ^ 1])),
                                (relay, packet[:16] + secrets.token_bytes(48)), (relay, packet + b'x')):
                sender.sendto(bad, target)
                with self.assertRaises(socket.timeout):
                    sender.recvfrom(128)
            for sequence in range(1, 20):
                fresh = struct.pack('=i', sequence) + b'\0' * 12 + nonce
                relay.sendto(fresh, target)
                self.assertEqual(relay.recvfrom(128), (fresh, target))
            code, log = peer.finish()
            self.assertEqual(code, 0)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_MAPPED_PEER_ECHO_VERIFIED'), 20)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_MAPPED_PEER_REJECTED'), 5)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_STUN_MAPPING_VERIFIED'), 2)
            self.assertEqual([source for source, _tid in seen], [target, target])
            self.assertNotEqual(seen[0][1], seen[1][1])

    def test_peer_rejects_a_packet_captured_from_the_previous_completed_run(self):
        previous = None
        for run in range(2):
            with peer_fixture() as (peer, nonce, peer_port, relay_port, _seen), socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as relay:
                relay.bind(('127.0.0.1', relay_port))
                relay.settimeout(0.15)
                smoke.endpoint(peer.until(b'OLUME_STUN_MAPPING '), b'OLUME_STUN_MAPPING', peer_port, peer_port)
                peer.send(('127.0.0.1 ' + str(relay_port) + '\n').encode(), close=True)
                self.assertEqual(peer.until(b'OLUME_MAPPED_PEER_READY'), b'OLUME_MAPPED_PEER_READY')
                target = ('127.0.0.1', peer_port)
                if previous is not None:
                    relay.sendto(previous, target)
                    with self.assertRaises(socket.timeout):
                        relay.recvfrom(128)
                for sequence in range(20):
                    packet = struct.pack('=i', sequence) + b'\0' * 12 + nonce
                    relay.sendto(packet, target)
                    echoed, source = relay.recvfrom(128)
                    self.assertEqual((echoed, source), (packet, target))
                    if sequence == 0:
                        previous = echoed
                code, log = peer.finish()
                self.assertEqual(code, 0)
                self.assertEqual(smoke.public.marker_count(log, 'OLUME_MAPPED_PEER_ECHO_VERIFIED'), 20)
                self.assertEqual(smoke.public.marker_count(log, 'OLUME_MAPPED_PEER_REJECTED'), run)

    def test_profiles_reject_external_addresses_ports_and_arbitrary_arguments(self):
        tool = str(TOOLS / 'turnutils_peer')
        for args in (['--olume-mapped-peer', '3478', '30000'], ['--olume-mapped-peer', '30000', '30001', '198.51.100.1']):
            code, _log = smoke.public.run_tool([tool, *args])
            self.assertEqual(code, 79)
        with smoke.external.local_environment(TOOLS, OPENSSL, stun=True) as fixture:
            for option, replacement in (('-e', '198.51.100.1'), ('-L', '0.0.0.0'), ('-p', '3478')):
                command = smoke.client_command(TOOLS, fixture, 'udp')
                command[command.index(option) + 1] = replacement
                code, log = smoke.public.run_tool(command, fixture.payload + b'a' * 96 + b'\n')
                self.assertEqual(code, 79)
                self.assertEqual(smoke.public.marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED'), 0)
            code, log = smoke.public.run_tool(smoke.client_command(TOOLS, fixture, 'udp'), fixture.payload + b'g' * 96 + b'\n')
            self.assertEqual(code, 79)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED'), 0)

    def test_cancelled_control_handshake_releases_both_allocations_and_sends_no_data(self):
        with smoke.external.local_environment(TOOLS, OPENSSL, stun=True) as fixture:
            command = smoke.client_command(TOOLS, fixture, 'udp')
            with smoke.child(command, fixture.directory) as client:
                client.send(fixture.payload + secrets.token_hex(48).encode() + b'\n')
                smoke.endpoint(client.until(b'OLUME_RELAY_ENDPOINT '), b'OLUME_RELAY_ENDPOINT', fixture.port + 8, fixture.port + 39)
                client.send(b'CANCEL\n', close=True)
                code, log = client.finish()
            self.assertEqual(code, 79)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED'), 2)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_RELEASE_ACKNOWLEDGED'), 2)
            self.assertEqual(smoke.public.marker_count(log, 'OLUME_PEER_ECHO_VERIFIED'), 0)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools-dir', type=Path, required=True)
    parser.add_argument('--openssl', type=Path, required=True)
    args, remaining = parser.parse_known_args()
    TOOLS, OPENSSL = args.tools_dir, args.openssl
    unittest.main(argv=[__file__, *remaining], verbosity=2)
