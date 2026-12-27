"""使用临时目录和私有 Unix socket 验收 Nginx 静态发布，无公网监听或服务重载。"""
from concurrent.futures import ThreadPoolExecutor
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

SNIPPET = Path(__file__).with_name("nginx-desktop-updates.conf")
PLATFORMS = ("darwin-arm64", "darwin-x64", "win32-x64", "win32-arm64")
DATA = "桌面更新测试".encode()


@unittest.skipUnless(shutil.which("nginx") and shutil.which("curl"), "需要 Nginx 和 curl")
class DesktopUpdatesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory(prefix="desktop-nginx-")
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        cls.public = root / "public"
        cls.public.mkdir()
        cls.socket = root / "http.sock"
        routes = SNIPPET.read_text().replace("/srv/olume-desktop-updates/public/", f"{cls.public}/")
        config = root / "nginx.conf"
        config.write_text(f"""
            daemon off;
            master_process off;
            pid nginx.pid;
            error_log stderr crit;
            events {{}}
            http {{
                access_log off;
                client_body_temp_path body;
                proxy_temp_path proxy;
                fastcgi_temp_path fastcgi;
                uwsgi_temp_path uwsgi;
                scgi_temp_path scgi;
                server {{
                    listen unix:{cls.socket};
                    {routes}
                    location / {{ return 401; }}
                }}
            }}
        """)
        process = subprocess.Popen(["nginx", "-e", "stderr", "-p", str(root), "-c", str(config)])
        cls.addClassCleanup(process.wait, timeout=5)
        cls.addClassCleanup(process.terminate)
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError("Nginx 启动失败")
            if cls.socket.exists():
                return
            time.sleep(0.02)
        raise TimeoutError("等待 Nginx 超时")

    def write(self, name):
        path = self.public / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(DATA)
        self.addCleanup(path.unlink)

    def request(self, name, status=200, *options):
        result = subprocess.check_output([
            "curl", "-q", "--unix-socket", str(self.socket), "--noproxy", "*",
            "-siS", *options, f"http://localhost/desktop-updates/{name}",
        ], timeout=5)
        headers, body = result.split(b"\r\n\r\n", 1)
        lines = headers.decode().splitlines()
        expected = status if isinstance(status, tuple) else (status,)
        self.assertIn(int(lines[0].split()[1]), expected, name)
        return dict(line.split(": ", 1) for line in lines[1:]), body

    def test_metadata_and_html(self):
        for platform in PLATFORMS:
            for name in (f"manifest-{platform}.json", f"notice/{platform}/index.json",
                         f"notice/{platform}/1.2.3.json", f"{platform}.html"):
                self.assertEqual(self.request(name, 404)[0]["Cache-Control"], "no-store")
                # 空站 POST 可能先遇到文件缺失，已发布文件必须拒绝写入。
                self.request(name, (404, 405), "-X", "POST")
                self.request(name, 405, "-X", "OPTIONS")
                self.write(name)
                headers, body = self.request(name + "?t=1")
                self.assertEqual(body, DATA)
                self.assertEqual(headers["Cache-Control"], "no-store")
                self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
                self.assertNotIn("ETag", headers)
                if name.endswith(".html"):
                    self.assertIn("sandbox allow-downloads", headers["Content-Security-Policy"])
                    self.assertEqual(headers["Content-Type"], "text/html; charset=utf-8")
                else:
                    self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
                self.assertEqual(self.request(name, 200, "-I")[0]["Content-Length"], str(len(DATA)))
                self.request(name, 405, "-X", "POST")

    def test_downloads(self):
        for platform in PLATFORMS:
            mac = platform.startswith("darwin")
            version = "1.2.3-" + platform
            name = f"desktop/{version}/olume-next-{version}." + ("dmg" if mac else "exe")
            self.assertNotIn("immutable", self.request(name, 404)[0].get("Cache-Control", ""))
            self.write(name)
            headers, data = self.request(name)
            self.assertEqual(data, DATA)
            self.assertEqual(headers["Content-Disposition"], "attachment")
            mime = "application/x-apple-diskimage" if mac else "application/vnd.microsoft.portable-executable"
            self.assertEqual(headers["Content-Type"], mime)
            self.assertIn("immutable", headers["Cache-Control"])
            self.assertEqual(self.request(name, 200, "-I")[0]["Content-Length"], str(len(DATA)))
            partial, data = self.request(name, 206, "-r", "1-3")
            self.assertEqual(data, DATA[1:4])
            self.assertEqual(partial["Content-Range"], f"bytes 1-3/{len(DATA)}")
            self.request(name, 416, "-r", "999-")
            for method in ("PUT", "POST", "DELETE", "OPTIONS"):
                self.request(name, 405, "-X", method)
            self.assertEqual(self.request(name)[1], DATA)

    def test_rate_per_download_only(self):
        size = 20 * 1024 * 1024
        dmg = "desktop/1.2.3-darwin-arm64/olume-next-1.2.3-darwin-arm64.dmg"
        exe = "desktop/1.2.3-win32-x64/olume-next-1.2.3-win32-x64.exe"
        manifest = "manifest-darwin-arm64.json"
        for name in (dmg, exe, manifest):
            self.write(name)
            with (self.public / name).open("wb") as stream:
                stream.truncate(size)

        def fetch(name, *options):
            result = subprocess.check_output([
                "curl", "-q", "--unix-socket", str(self.socket), "--noproxy", "*",
                "-sS", "-o", "/dev/null", "-w", "%{http_code} %{size_download} %{time_total}",
                *options, f"http://localhost/desktop-updates/{name}",
            ], timeout=12, text=True)
            status, received, duration = result.split()
            self.assertEqual(int(status), 206 if options else 200)
            self.assertEqual(int(received), size)
            return float(duration)

        # 两个并行的 20 MiB 请求应各用约 5 秒。清单同样大小仍不受限。
        with ThreadPoolExecutor(max_workers=2) as executor:
            full = executor.submit(fetch, dmg)
            partial = executor.submit(fetch, exe, "-r", f"0-{size - 1}")
            time.sleep(0.2)
            metadata = fetch(manifest)
            times = full.result(), partial.result()
        print(f"DMG {times[0]:.3f}s, EXE Range {times[1]:.3f}s, manifest {metadata:.3f}s")
        self.assertLess(metadata, 2)
        for elapsed in times:
            self.assertGreater(elapsed, 3.5)
            self.assertLess(elapsed, 8)

    def test_allowlist_and_directory(self):
        for name in ("index.html", ".hidden", "linux-x64.html", "manifest-darwin-x64.json.new",
                     "manifest-win32-x86.json", "notice/darwin-x64/latest.json",
                     "desktop/1.2.3-darwin-arm64/olume-next-1.2.3-darwin-x64.dmg",
                     "desktop/1.2.3-darwin-arm64/olume-next-1.2.3-darwin-arm64.exe",
                     "desktop/1.2.3-win32-x64/olume-next-1.2.4-win32-x64.exe"):
            self.write(name)
            self.request(name, 404)
        self.request("", 404)
        self.request("notice/", 404)

    def test_symlink_denied(self):
        self.write("other.json")
        link = self.public / "manifest-win32-x64.json"
        link.symlink_to("other.json")
        self.addCleanup(link.unlink)
        self.request(link.name, 403)


if __name__ == "__main__":
    unittest.main()
