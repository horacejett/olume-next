"""仅回环：真实TLS记录合包/拆包→原coturn→同fd peer，验证客户端按TURN帧接收。"""
import argparse
import contextlib
import importlib.util
import json
from pathlib import Path
import select
import socket
import ssl
import struct
import sys
import threading
import time
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('independent_suite', Path(__file__).with_name('test_turn_independent_public.py'))
suite = importlib.util.module_from_spec(spec)
spec.loader.exec_module(suite)
smoke = suite.smoke


class TlsRecordProxy:
    """夹具自己的TLS终端，只连接回环TURN；改变record边界，不改认证/nonce/数据内容。"""
    def __init__(self, fixture, mode):
        self.mode = mode
        self.stop = threading.Event()
        self.connections = []
        self.threads = []
        self.errors = []
        self.echoes = 0
        self.data_records = 0
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(fixture.certificate, fixture.directory / 'key.pem')
        self.listener = socket.socket()
        self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.listener.bind(('127.0.0.1', 39001))
        self.listener.listen(3)
        self.listener.settimeout(0.1)
        self.acceptor = threading.Thread(target=self.accept, daemon=True)
        self.acceptor.start()

    def accept(self):
        while not self.stop.is_set():
            try:
                raw, _ = self.listener.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            self.connections.append(raw)
            worker = threading.Thread(target=self.forward, args=(raw,), daemon=True)
            self.threads.append(worker)
            worker.start()

    def forward(self, raw):
        upstream = secure = None
        try:
            raw.settimeout(2)
            secure = self.context.wrap_socket(raw, server_side=True)
            self.connections.append(secure)
            upstream = socket.create_connection(('127.0.0.1', 39000), timeout=2)
            self.connections.append(upstream)
            pending, held = bytearray(), []
            while not self.stop.is_set():
                readable, _, _ = select.select([secure, upstream], [], [], 0.1)
                if secure in readable or secure.pending():
                    data = secure.recv(65536)
                    if not data:
                        return
                    upstream.sendall(data)
                if upstream in readable:
                    data = upstream.recv(65536)
                    if not data:
                        return
                    pending.extend(data)
                    while len(pending) >= 4:
                        kind, length = struct.unpack('!HH', pending[:4])
                        channel = 0x4000 <= kind <= 0x7fff
                        frame_length = (4 + length + 3) & ~3 if channel else 20 + length
                        if len(pending) < frame_length:
                            break
                        frame = bytes(pending[:frame_length])
                        del pending[:frame_length]
                        application = channel and length == 64 and frame[4:20] not in (b'OLUME-ACK---0001', b'OLUME-PUNCH-0001')
                        if application:
                            self.echoes += 1
                            held.append(frame)
                            if len(held) < 20:
                                continue
                            self.write_data(secure, held)
                        elif self.mode == 'fragment-control':
                            secure.sendall(frame[:2])
                            time.sleep(0.02)
                            secure.sendall(frame[2:])
                        else:
                            secure.sendall(frame)
        except (OSError, ssl.SSLError):
            # 客户端退出时的关闭不是夹具错误；缺少20个上游echo会由用例另行拒绝。
            pass
        except Exception as error:
            self.errors.append(type(error).__name__)
        finally:
            for connection in (secure, upstream, raw):
                if connection is not None:
                    connection.close()

    def write_data(self, secure, held):
        data = b''.join(held[:19] if self.mode == 'drop-one' else held)
        if self.mode == 'fragment-delay':
            # 首帧头拆开，中段跨帧合包，尾部延迟；仍在原10秒收尾窗口内。
            for block in (data[:2], data[2:71], data[71:-7], data[-7:]):
                secure.sendall(block)
                self.data_records += 1
                time.sleep(0.15)
        else:
            secure.sendall(data)
            self.data_records += 1

    def close(self):
        self.stop.set()
        self.listener.close()
        for connection in self.connections:
            with contextlib.suppress(OSError):
                connection.shutdown(socket.SHUT_RDWR)
        self.acceptor.join(timeout=2)
        for worker in self.threads:
            worker.join(timeout=2)
        if self.acceptor.is_alive() or any(worker.is_alive() for worker in self.threads):
            raise RuntimeError('TLS回环夹具未完全退出')


@contextlib.contextmanager
def framed_environment(mode):
    # 原生合成客户端固定TLS39001；实际TURN TLS移到39002，为夹具TLS终端留出39001。
    with patch.object(suite, 'TEST_TLS', 39002), suite.synthetic_environment() as fixture:
        with patch.object(smoke, 'TLS_PORT', 39001):
            proxy = TlsRecordProxy(fixture, mode)
            try:
                yield fixture, proxy
            finally:
                proxy.close()


class TlsFramingTests(unittest.TestCase):
    def positive(self, mode):
        with framed_environment(mode) as (fixture, proxy):
            try:
                result = smoke.run_case(suite.TOOLS / 'turnutils_uclient', suite.TOOLS / 'turnutils_peer',
                                        fixture.payload, 'tls', fixture.certificate)
            except smoke.public.SmokeError as error:
                self.fail(json.dumps({'code': str(error), 'diagnostics': error.diagnostics,
                                      'proxyEchoes': proxy.echoes, 'dataRecords': proxy.data_records}))
            self.assertEqual((result['sent'], result['received'], result['lost'], result['dropped']), (20, 20, 0, 0))
            self.assertEqual(result['releaseAcknowledgements'], 2)
            self.assertEqual(result['freshUniqueEchoes'], 20)
            self.assertEqual(proxy.echoes, 20)
            self.assertFalse(proxy.errors)
            self.assertEqual(proxy.data_records, 4 if mode == 'fragment-delay' else 1)

    def test_twenty_channel_frames_in_one_tls_record(self):
        self.positive('coalesce')

    def test_partial_headers_and_frames_survive_delayed_tls_records(self):
        self.positive('fragment-delay')

    def test_allocate_channel_bind_and_refresh_responses_survive_fragmentation(self):
        self.positive('fragment-control')

    def test_missing_one_echo_still_fails_twenty_of_twenty(self):
        with framed_environment('drop-one') as (fixture, proxy):
            with self.assertRaisesRegex(smoke.public.SmokeError, 'EXTERNAL_INCOMPLETE_TRANSFER') as failure:
                smoke.run_case(suite.TOOLS / 'turnutils_uclient', suite.TOOLS / 'turnutils_peer',
                               fixture.payload, 'tls', fixture.certificate)
            detail = failure.exception.diagnostics
            self.assertEqual(detail['client']['received'], 19)
            self.assertEqual(detail['client']['releaseAcknowledgements'], 2)
            self.assertEqual(proxy.echoes, 20)
            self.assertFalse(proxy.errors)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools-dir', type=Path, required=True)
    parser.add_argument('--openssl', type=Path, required=True)
    args, remaining = parser.parse_known_args()
    suite.TOOLS, suite.OPENSSL = args.tools_dir, args.openssl
    for name, flag in (('turnutils_uclient', '--olume-independent-probe-version'), ('turnutils_peer', '--olume-independent-peer-version')):
        code, version = smoke.public.run_tool([str(suite.TOOLS / name), flag])
        if code or version != 'olume-public-independent-synthetic-v1\n':
            raise SystemExit('仅允许合成构建，禁止公网网络动作')
    unittest.main(argv=[__file__, *remaining], verbosity=2)
