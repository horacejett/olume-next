"""用临时 Nginx 和回环接收端验证 m 站点。不会加载系统配置或登录正式服务。"""
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest


HERE = Path(__file__).resolve().parent
CHAT = '/api/olume-pilot/chat'
ATTACHMENT = '/api/olume-pilot/attachment'
FILE = CHAT + '-file'
UPLOAD = FILE + '?ref=00000000-0000-4000-8000-000000000001'
NGINX = shutil.which('nginx')


class MobileChatTemplate(unittest.TestCase):
    def test_only_two_exact_paths_are_extended(self):
        snippet = (HERE / 'nginx-h5-mobile-chat.conf').read_text()
        self.assertEqual([line for line in snippet.splitlines() if line.startswith('location')],
                         ['location = ' + uri + ' {' for uri in (CHAT, FILE)])
        self.assertEqual(snippet.count('proxy_pass http://127.0.0.1:4181;'), 2)
        for directive in ('access_log off;', 'error_log /dev/null;', 'proxy_cache off;',
                          'proxy_request_buffering off;', 'proxy_buffering off;'):
            self.assertEqual(snippet.count(directive), 2)
        self.assertNotIn('proxy_set_header', snippet)
        self.assertNotIn('olume-pilot/chat', (HERE / 'nginx-h5-cloud.conf').read_text())


class Sink(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        size = int(self.headers['Content-Length'])
        remaining = size
        while remaining:
            block = self.rfile.read(min(remaining, 64 * 1024))
            if not block:
                return
            self.server.received.set()
            remaining -= len(block)
        self.send_response(200)
        self.send_header('X-Received', str(size))
        self.send_header('X-Received-Type', self.headers['Content-Type'])
        self.end_headers()

    def do_GET(self):
        if self.path == '/chat-invite/join':
            if (self.headers.get('Accept') != 'text/html'
                    or self.headers.get('Host') != 'm.olume.cn'
                    or self.headers.get('X-Forwarded-Proto') != 'https'):
                return self.send_error(400)
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(b'<main>invite</main>')
            return
        if (self.path != UPLOAD or self.headers.get('Range') != 'bytes=2-4'
                or self.headers.get('X-OLUME-Owner') != 'fixture'
                or self.headers.get('Host') != 'm.olume.cn'
                or self.headers.get('X-Forwarded-Proto') != 'https'):
            return self.send_error(400)
        self.send_response(206)
        self.send_header('Content-Range', 'bytes 2-4/8')
        self.send_header('Content-Length', '3')
        self.end_headers()
        self.wfile.write(b'234')


@unittest.skipUnless(NGINX, 'requires local nginx')
class MobileChatProxy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        root = Path(tmp.name)
        cls.sink = ThreadingHTTPServer(('127.0.0.1', 0), Sink)
        cls.sink.received = threading.Event()
        cls.addClassCleanup(cls.sink.server_close)
        threading.Thread(target=cls.sink.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.sink.shutdown)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]

        # 复用实际站点的代理指令。只替换证书、端口和测试目录。
        template = (HERE / 'nginx-h5-cloud.conf').read_text()
        server = template[template.index('    client_max_body_size'):template.index('\n}\n')]
        includes = '\n'.join((HERE / f'nginx-h5-mobile-{name}.conf').read_text()
                             for name in ('audio', 'attachment', 'chat'))
        server = server.replace('h5.olume.cn', 'm.olume.cn').replace('127.0.0.1:4180', '127.0.0.1:4181')
        server += '\n' + includes
        server = server.replace('127.0.0.1:4181', f'127.0.0.1:{cls.sink.server_port}')
        (root / 'test.conf').write_text(f'''
daemon off;
pid {root}/test.pid;
error_log stderr;
events {{}}
http {{
    access_log off;
    client_body_temp_path {root}/body;
    proxy_temp_path {root}/proxy;
    fastcgi_temp_path {root}/fastcgi;
    scgi_temp_path {root}/scgi;
    uwsgi_temp_path {root}/uwsgi;
    server {{
        listen 127.0.0.1:{cls.port};
        {server}
    }}
}}
''')
        command = [NGINX, '-p', tmp.name, '-c', str(root / 'test.conf')]
        subprocess.run([*command, '-t'], check=True)
        process = subprocess.Popen(command)
        cls.addClassCleanup(process.wait, timeout=5)
        cls.addClassCleanup(process.terminate)
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError('test nginx stopped')
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=1):
                    return
            except OSError:
                time.sleep(.03)
        raise RuntimeError('test nginx did not start')

    def connect(self):
        connection = HTTPConnection('127.0.0.1', self.port, timeout=10)
        self.addCleanup(connection.close)
        return connection

    def test_binary_upload_streams_before_the_last_byte(self):
        conn = self.connect()
        self.sink.received.clear()
        size = 100 * 1024 * 1024
        conn.putrequest('POST', UPLOAD)
        conn.putheader('Content-Type', 'application/octet-stream')
        conn.putheader('Content-Length', size)
        conn.endheaders()
        block = bytes(1024 * 1024)
        conn.send(block)
        self.assertTrue(self.sink.received.wait(3))
        for _ in range(99):
            conn.send(block)
        response = conn.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader('X-Received'), str(size))
        self.assertEqual(response.getheader('X-Received-Type'), 'application/octet-stream')

    def test_invite_first_visit_preserves_html_route(self):
        conn = self.connect()
        # Browser fragments stay in the browser. The first request contains the route only.
        conn.request('GET', '/chat-invite/join', headers={'Accept': 'text/html'})
        response = conn.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader('Content-Type'), 'text/html')
        self.assertEqual(response.read(), b'<main>invite</main>')

    def test_range_and_owner_survive_proxy(self):
        conn = self.connect()
        conn.request('GET', UPLOAD, headers={'Range': 'bytes=2-4', 'X-OLUME-Owner': 'fixture'})
        response = conn.getresponse()
        self.assertEqual(response.status, 206)
        self.assertEqual(response.getheader('Content-Range'), 'bytes 2-4/8')
        self.assertEqual(response.read(), b'234')

    def test_messages_attachments_and_existing_audio(self):
        for uri, size in [(CHAT, 272 * 1024), (ATTACHMENT, 11 * 1024 * 1024),
                          ('/api/olume-pilot/audio', 64 * 1024)]:
            with self.subTest(uri=uri):
                conn = self.connect()
                conn.request('POST', uri, bytes(size), {'Content-Type': 'application/json'})
                self.assertEqual(conn.getresponse().status, 200)

    def test_larger_requests_and_nearby_paths_do_not_inherit_the_limit(self):
        for uri, bound in [(FILE, 100 * 1024 * 1024), (CHAT, 272 * 1024),
                           (ATTACHMENT, 11 * 1024 * 1024), (ATTACHMENT + '/other', 16 * 1024),
                           (FILE + '/other', 16 * 1024), (CHAT + 's', 16 * 1024),
                           ('/api/olume-pilot/session', 16 * 1024)]:
            with self.subTest(uri=uri):
                conn = self.connect()
                conn.request('POST', uri, headers={'Content-Length': str(bound + 1)})
                self.assertEqual(conn.getresponse().status, 413)


if __name__ == '__main__':
    unittest.main()
