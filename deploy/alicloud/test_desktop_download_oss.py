"""复用独立更新通道用例，只在临时目录、本机回环和私有 socket 校验。"""
from contextlib import ExitStack
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

import test_desktop_updates_nginx as base

spec = importlib.util.spec_from_file_location('switch', Path(__file__).with_name('desktop-download-oss.py'))
switch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(switch)
STATIC = base.SNIPPET.read_bytes()
OSS = base.SNIPPET.with_name('nginx-desktop-updates-oss.conf').read_bytes()
MAC = 'desktop/0.0.67-darwin-arm64/olume-next-0.0.67-darwin-arm64.dmg'


class RedirectTests(base.DesktopUpdatesTests):
    @classmethod
    def setUpClass(cls):
        cls.calls = []

        class Signer(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                cls.calls.append((self.command, self.path, {k.lower() for k in self.headers}))
                if self.path.endswith('0.0.0-win32-x64.exe'):
                    self.send_error(503)
                    return
                self.send_response(302)
                self.send_header('Cache-Control', 'private')
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.send_header('Set-Cookie', 'test=1')
                self.send_header('Location', 'https://example.invalid/path?test=1')
                self.send_header('Content-Length', '0')
                self.end_headers()

            do_HEAD = do_GET

        server = HTTPServer(('127.0.0.1', 0), Signer)
        cls.addClassCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(server.shutdown)
        routes = OSS.decode().replace('127.0.0.1:8797', '127.0.0.1:' + str(server.server_port))
        with patch.object(base, 'SNIPPET', Mock(read_text=lambda: routes)):
            super().setUpClass()

    def setUp(self):
        self.calls.clear()

    def test_downloads(self):
        for platform in base.PLATFORMS:
            version = '1.2.3-' + platform
            file = f'desktop/{version}/olume-next-{version}.' + ('dmg' if 'darwin' in platform else 'exe')
            for options in (('-I',), ('-r', '0-1', '-X', 'GET', '-d', 'not-forwarded')):
                headers, body = self.request(file + '?ignored=1', 302, *options, '-H', 'Authorization: Bearer sample',
                                             '-H', 'Cookie: test=1', '-H', 'X-Forwarded-For: 192.0.2.1')
                self.assertEqual(headers['Cache-Control'], 'no-store')
                self.assertEqual(headers['Location'], 'https://example.invalid/path?test=1')
                self.assertNotIn('Set-Cookie', headers)
                self.assertEqual(body, b'')
                self.assertEqual(self.calls.pop(), ('HEAD' if options[0] == '-I' else 'GET',
                                                   '/desktop-updates/' + file, {'host', 'connection'}))
            for method in ('POST', 'PUT', 'DELETE', 'OPTIONS'):
                self.request(file, 405, '-X', method)
            self.assertFalse(self.calls)

    def test_rate_per_download_only(self):
        # 不限速或直出本地包，签发故障也不能绕过配置降为本地下载。
        name = 'desktop/0.0.0-win32-x64/olume-next-0.0.0-win32-x64.exe'
        self.write(name)
        self.assertEqual(self.request(name, 503)[0]['Cache-Control'], 'no-store')
        self.assertEqual(len(self.calls), 1)


class ProbeTests(unittest.TestCase):
    def test_large_head_and_one_byte_get(self):
        class Package(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_HEAD(self):
                self.send_response(200)
                self.send_header('Content-Length', '656300579')
                self.end_headers()

            def do_GET(self):
                if self.headers.get('Range') != 'bytes=0-0':
                    self.send_error(400)
                    return
                self.send_response(206)
                self.send_header('Content-Range', 'bytes 0-0/656300579')
                self.send_header('Content-Length', '1')
                self.end_headers()
                self.wfile.write(b'a')

        server = HTTPServer(('127.0.0.1', 0), Package)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        run = subprocess.run

        def local(args, **kwargs):
            url = args[-1].replace('https://c.olume.cn', f'http://127.0.0.1:{server.server_port}')
            return run([*args[:-1], url], **kwargs)

        with patch.object(switch.subprocess, 'run', local):
            path = '/desktop-updates/' + MAC
            self.assertEqual(switch.request(path, head=True)[1]['Content-Length'], '656300579')
            self.assertEqual(switch.request(path)[0], 206)

    def test_only_exact_oss_redirect(self):
        for invalid in ('http://' + switch.BUCKET, 'https://' + switch.BUCKET + '.example.org',
                        'https://' + switch.BUCKET + '/wrong', 'https://user@' + switch.BUCKET):
            redirect = (302, {'Location': invalid + '/olume-next/' + MAC + '?sign=1'})
            with patch.object(switch, 'request', return_value=redirect), patch.object(switch, 'check_object') as obj:
                with self.assertRaisesRegex(RuntimeError, 'REDIRECT_PROBE_FAILED'):
                    switch.probe({MAC: 1}, True, direct=True)
                obj.assert_not_called()

    def test_verify_object_before_redirect(self):
        target = switch.urlsplit('https://' + switch.BUCKET + '/olume-next/' + MAC + '?signed=1')
        with patch.object(switch.http.client, 'HTTPSConnection') as https:
            conn = https.return_value
            response = conn.getresponse.return_value
            response.status = 200
            response.getheader.return_value = '2'
            switch.check_object(target, 2, True)
            with self.assertRaisesRegex(RuntimeError, 'OSS_HEAD_FAILED'):
                switch.check_object(target, 3, True)
            response.status = 206
            response.getheader.return_value = 'bytes 0-0/2'
            response.read.return_value = b'a'
            switch.check_object(target, 2, False)
            conn.request.assert_called_with('GET', target.path + '?' + target.query, headers={'Range': 'bytes=0-0'})
            response.read.return_value = b''
            with self.assertRaisesRegex(RuntimeError, 'OSS_RANGE_FAILED'):
                switch.check_object(target, 2, False)


class SwitchTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        attrs = {name: root / name for name in ('LINK', 'SITE', 'SNIPPET', 'PUBLIC', 'MARKER', 'STAGE', 'ADMIN_LOCK')}
        stack.enter_context(patch.multiple(switch, **attrs))
        switch.SITE.write_text('server {}')
        switch.LINK.symlink_to(switch.SITE)
        stack.enter_context(patch.object(switch, 'SITE_HASH', sha256(switch.SITE.read_bytes()).hexdigest()))
        switch.SNIPPET.write_bytes(STATIC)
        package = switch.PUBLIC / MAC
        package.parent.mkdir(parents=True)
        package.write_bytes(b'a')
        self.root = root
        self.commands = stack.enter_context(patch.object(switch, 'run'))
        self.probes = stack.enter_context(patch.object(switch, 'request', side_effect=self.request))
        self.object = stack.enter_context(patch.object(switch, 'check_object'))
        stack.enter_context(patch.object(switch.time, 'sleep'))
        stack.enter_context(patch.multiple(switch, ROOT_UID=os.getuid(), ROOT_GID=os.getgid()))
        switch.SNIPPET.chmod(0o644)
        switch.SITE.chmod(0o644)

    @staticmethod
    def request(path, direct=False, head=False):
        if '/desktop/' not in path:
            return 200, {'Cache-Control': 'no-store'}
        if direct or switch.SNIPPET.read_bytes() == OSS:
            return 302, {'Location': f'https://{switch.BUCKET}/olume-next/{MAC}?signed=1', 'Cache-Control': 'no-store'}
        return (200, {'Content-Length': '1'}) if head else (206, {'Content-Range': 'bytes 0-0/1'})

    def test_round_trip(self):
        switch.switch('check')
        switch.switch('apply')
        self.assertEqual(switch.SNIPPET.read_bytes(), OSS)
        self.assertEqual(switch.MARKER.read_bytes(), b'enabled\n')
        switch.switch('check')
        self.object.side_effect = RuntimeError('signer down')
        switch.switch('rollback')
        switch.switch('check')
        self.assertFalse(switch.MARKER.exists())
        self.assertEqual(switch.SNIPPET.read_bytes(), STATIC)
        self.assertEqual(sum('reload' in call.args for call in self.commands.mock_calls), 2)

    def test_reload_and_config_failures_restore_exact_static(self):
        for position in (1, 2):
            self.commands.side_effect = [None] * position + [subprocess.CalledProcessError(1, 'synthetic'), None, None]
            with self.assertRaises(subprocess.CalledProcessError):
                switch.switch('apply')
            self.assertEqual(switch.SNIPPET.read_bytes(), STATIC)
            self.assertFalse(switch.MARKER.exists())

    def test_missing_object_and_post_reload_failure(self):
        self.object.side_effect = RuntimeError('range failed')
        with self.assertRaisesRegex(RuntimeError, 'range failed'):
            switch.switch('apply')
        self.assertEqual(self.commands.call_count, 1)
        self.object.side_effect = [None, None] + [RuntimeError('range failed')] * 10
        with self.assertRaisesRegex(RuntimeError, 'range failed'):
            switch.switch('apply')
        self.assertEqual(switch.SNIPPET.read_bytes(), STATIC)
        self.assertFalse(switch.MARKER.exists())

    def test_drift(self):
        switch.SNIPPET.write_bytes(STATIC + b'\n')
        with self.assertRaisesRegex(RuntimeError, 'SNIPPET_CHANGED'):
            switch.switch('apply')
        switch.SITE.write_text('changed')
        with self.assertRaisesRegex(RuntimeError, 'SITE_CHANGED'):
            switch.switch('apply')
        self.commands.assert_not_called()

    def test_admin_and_publisher_locks(self):
        switch.STAGE.mkdir()
        switch.ADMIN_LOCK.touch()
        with patch.object(switch.pwd, 'getpwnam', return_value=Mock(pw_uid=os.getuid(), pw_dir=str(self.root))):
            for platform in switch.PLATFORMS:
                (self.root / ('.desktop-publish-' + platform + '.lock')).touch()
            for path in (switch.ADMIN_LOCK, switch.STAGE, self.root / '.desktop-publish-win32-arm64.lock'):
                with ExitStack() as stack:
                    fd = os.open(path, os.O_RDONLY)
                    stack.callback(os.close, fd)
                    switch.fcntl.flock(fd, switch.fcntl.LOCK_EX | switch.fcntl.LOCK_NB)
                    with self.assertRaises(BlockingIOError):
                        switch.lock_all(stack)


if __name__ == '__main__':
    unittest.main()
