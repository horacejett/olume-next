"""用已批准的站点生成器和临时 Nginx 验证独立目录，不触及系统服务。"""
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest


HERE = Path(__file__).resolve().parent
bot = runpy.run_path(str(HERE / 'bot-handoff-site.py'))
swap = runpy.run_path(str(HERE / 'prepare-model-worker-install.py'))['nginx_slot_candidate']
catalog = runpy.run_path(str(HERE / 'public-catalog-site.py'))
render = catalog['render']
site = bot['baseline']().encode()
desktop = (HERE / 'nginx-desktop-updates.conf').read_bytes()
uri = '/api/model-catalog/catalog'
nginx = shutil.which('nginx')


class CatalogSite(unittest.TestCase):
    def test_reversible_bot_and_model_routes(self):
        for base, snippet in [(site, desktop), (site.replace(catalog['INCLUDE'], b''), None)]:
            with self.subTest(desktop=bool(snippet)):
                new = render(base, 'attach', snippet)
                self.assertEqual(new.count(b'proxy_pass http://127.0.0.1:8796;'), 1)
                self.assertEqual(new.replace(catalog['ROUTE'], b''), base)
                old = render(new, 'detach', snippet)
                self.assertEqual(old, base)
                guarded = bot['render'](old.decode(), snippet.decode() if snippet else None)
                self.assertEqual(guarded.count(bot['CHECK']), 5)
                for action in ['attach', 'detach']:
                    with self.assertRaises(ValueError):
                        render(guarded.encode(), action, snippet)
                standby = swap(new.decode(), 'primary', 'standby')
                self.assertEqual(standby.count('127.0.0.1:8795;'), 11)
                plain = render(standby.encode(), 'detach', snippet)
                self.assertEqual(plain.decode(), swap(base.decode(), 'primary', 'standby'))
                self.assertEqual(swap(render(plain, 'attach', snippet).decode(), 'standby', 'primary'), new.decode())

    def test_reject_drift_and_duplicate_updates(self):
        attached = render(site, 'attach', desktop)
        for current, action, snippet in [(site, 'detach', desktop), (attached, 'attach', desktop),
                                         (site, 'attach', desktop.replace(b'limit_rate 4m;', b'')),
                                         (attached.replace(b':8796;', b':8795;'), 'detach', desktop),
                                         (site + b'\n', 'attach', desktop), (site, 'attach', None)]:
            with self.assertRaises(ValueError):
                render(current, action, snippet)


class Receiver(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.server.received.append((self.path, self.command, self.headers))
        status = 304 if self.headers.get('If-None-Match') == '"catalog"' else 200
        self.send_response(status)
        self.send_header('ETag', '"catalog"')
        self.send_header('X-Backend', self.server.role)
        self.end_headers()

    do_HEAD = do_GET

    def do_POST(self):
        self.send_response(405)
        self.send_header('Allow', 'GET, HEAD')
        self.end_headers()


@unittest.skipUnless(nginx, 'requires local nginx')
class CatalogProxy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        root = Path(directory.name)
        candidate = render(site, 'attach', desktop)
        conf = bot['fixture'](candidate.decode(), desktop.decode())
        cls.servers = {}
        for port, role in [(8796, 'catalog'), (8793, 'bot'), (8790, 'model'), (8787, 'account')]:
            receiver = ThreadingHTTPServer(('127.0.0.1', 0), Receiver)
            receiver.role = role
            receiver.received = []
            cls.servers[role] = receiver
            cls.addClassCleanup(receiver.server_close)
            cls.addClassCleanup(receiver.shutdown)
            threading.Thread(target=receiver.serve_forever, daemon=True).start()
            conf = conf.replace(f'127.0.0.1:{port};', f'127.0.0.1:{receiver.server_port};')
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            cls.port = listener.getsockname()[1]
        conf = conf.replace('127.0.0.1:18793;', f'127.0.0.1:{cls.port};')
        (root / 'test.conf').write_text(conf)
        args = [nginx, '-e', 'stderr', '-p', str(root) + '/', '-c', 'test.conf']
        subprocess.run([*args, '-t'], check=True)
        process = subprocess.Popen(args)
        cls.addClassCleanup(process.wait, timeout=5)
        cls.addClassCleanup(process.terminate)
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError('nginx stopped')
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=1):
                    return
            except OSError:
                time.sleep(.03)
        raise RuntimeError('nginx startup timed out')

    def request(self, path, method='GET', condition=''):
        conn = HTTPConnection('127.0.0.1', self.port, timeout=3)
        self.addCleanup(conn.close)
        conn.request(method, path, body=b'fixture', headers={
            'Host': 'c.olume.cn', 'Authorization': 'synthetic', 'Cookie': 'synthetic',
            'X-Other': 'synthetic', 'If-None-Match': condition,
        })
        response = conn.getresponse()
        response.read()
        return response

    def test_conditional_request_and_credential_isolation(self):
        target = uri + '?registrySchemaVersion=6&registryMedia=1&registryMedia=1'
        reply = self.request(target)
        self.assertEqual((reply.status, reply.getheader('X-Backend')), (200, 'catalog'))
        path, method, headers = self.servers['catalog'].received[-1]
        self.assertEqual((path, method), (target, 'GET'))
        for name in ('Authorization', 'Cookie', 'X-Other', 'Content-Length', 'Transfer-Encoding'):
            self.assertIsNone(headers.get(name))
        self.assertEqual(self.request(uri, 'HEAD').getheader('ETag'), '"catalog"')
        self.assertEqual(self.servers['catalog'].received[-1][1], 'HEAD')
        self.assertEqual(self.request(uri, condition='"catalog"').status, 304)
        rejected = self.request(uri, 'POST')
        self.assertEqual((rejected.status, rejected.getheader('Allow')), (405, 'GET, HEAD'))

    def test_only_exact_path_is_routed(self):
        for path, role in [(uri + '/', 'account'), (uri + '-next', 'account'), ('/healthz', 'account'),
                           ('/api/model-access/models', 'model'), ('/v1/me', 'bot'), ('/objects/example', 'bot')]:
            self.assertEqual(self.request(path).getheader('X-Backend'), role)
        self.assertEqual(self.request('/desktop-updates/unknown').status, 404)


if __name__ == '__main__':
    unittest.main()
