"""复用发布代理的原子替换、完整性及回退测试，仅在合成目录模拟 systemd 和 TLS 状态。"""
import hashlib
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import test_market_upload_nginx as market


class DesktopNginxInstallerTests(market.MarketNginxInstallerTests):
    installer_file = 'install-desktop-updates-nginx.sh'
    # 用已有的测试站点作为原文件，候选仅增加一行 include。
    addition_pattern = r'(?=\n    location / \{\n)'
    stage = 'olume-desktop-updates-20261227'
    upload_file = 'nginx-desktop-updates.conf'
    route = 'olume-desktop-updates.conf'

    def setUp(self):
        super().setUp()
        self.upload.write_bytes((market.SOURCE / self.upload_file).read_bytes())
        snippet = self.root / 'etc/nginx/snippets' / self.route
        snippet.parent.mkdir()
        marker = '    location / {\n'
        self.candidate = self.original.replace(marker, f'    include {snippet};\n{marker}')
        source = self.installer.read_text().replace('/srv/', f'{self.root}/srv/')
        for filename, content in [('original', self.original), ('candidate', self.candidate)]:
            digest = hashlib.sha256(content.encode()).hexdigest()
            source = re.sub(r'[0-9a-f]{64}  ' + filename, digest + '  ' + filename, source)
        source = re.sub(r'status\(\) \{.*?\n\}', f'''status() {{
    if test "$1" = healthz; then echo 200
    elif test -f "{self.root}/fail-ready"; then echo 401
    elif grep -q "{self.route}" "$target"; then echo 404
    else echo 401; fi
}}''', source, flags=re.S)
        self.assertNotIn('curl -q', source)
        self.installer.write_text(f'set -- "{self.upload}"\n' + source.replace('sleep 1', ':'))

    def test_failed_health_check_restores_original(self):
        (self.root / 'fail-ready').touch()
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAILED_ROLLED_BACK', result.stdout)
        self.assertEqual(self.target.read_text(), self.original)
        self.assertEqual((self.root / 'reloads').read_text(), 'reload\nreload\n')


@unittest.skipUnless(sys.platform == 'linux', '需要 Ubuntu GNU 工具')
class DesktopDownloadRateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.snippet = root / 'etc/nginx/snippets/olume-desktop-updates.conf'
        self.site = root / 'etc/nginx/sites-available/olume-cloud'
        enabled = root / 'etc/nginx/sites-enabled/olume-cloud'
        backup = root / 'root/olume-desktop-updates-20261227/snippet.conf'
        for path in (self.snippet, self.site, enabled, backup):
            path.parent.mkdir(parents=True)
        self.limited = (market.SOURCE / 'nginx-desktop-updates.conf').read_bytes()
        self.original = self.limited.replace(b'        limit_rate 4m;\n', b'')
        self.snippet.write_bytes(self.original)
        self.snippet.chmod(0o644)
        self.site.write_text('server {}')
        self.site.chmod(0o644)
        enabled.symlink_to(self.site)
        backup.write_bytes(self.original)
        backup.chmod(0o600)
        self.reloads = root / 'reloads'
        self.fail = root / 'fail-reload'
        # 仅读写测试目录，实际运行校验、限速变更和回退，同时隔离所有外部服务调用。
        source = (market.SOURCE / 'desktop-download-rate.sh').read_text()
        source = source.replace('/root/', f'{root}/root/').replace('/etc/', f'{root}/etc/')
        source = source.replace('test "$(id -u)" = 0', f'test "$(id -u)" = {os.getuid()}')
        source = source.replace('-o root -g root', f'-o {os.getuid()} -g {os.getgid()}')
        source = source.replace('%U:%G:', '%u:%g:').replace('root:root:', f'{os.getuid()}:{os.getgid()}:')
        source = re.sub(r'site_hash=[a-f0-9]+', 'site_hash=' + hashlib.sha256(self.site.read_bytes()).hexdigest(), source)
        self.script = root / 'rate.sh'
        self.script.write_text(f"""
nginx() {{ test "$1" = -t; }}
curl() {{ echo 200; }}
systemctl() {{
    test "$1 $2" = 'reload nginx.service' || return 2
    echo reload >> "{self.reloads}"
    if test -f "{self.fail}"; then rm "{self.fail}"; return 1; fi
}}
""" + source)

    def switch(self, action, success=True):
        result = subprocess.run(['sh', str(self.script), action], capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result

    def test_apply_and_rollback_exact_bytes(self):
        self.switch('apply')
        self.assertEqual(self.snippet.read_bytes(), self.limited)
        self.switch('rollback')
        self.assertEqual(self.snippet.read_bytes(), self.original)
        self.assertEqual(self.site.read_text(), 'server {}')
        self.assertEqual(self.reloads.read_text(), 'reload\nreload\n')

    def test_reload_failure_restores_previous_rate(self):
        self.fail.touch()
        result = self.switch('apply', False)
        self.assertIn('FAILED_RESTORED', result.stdout)
        self.assertEqual(self.snippet.read_bytes(), self.original)
        self.assertEqual(self.reloads.read_text(), 'reload\nreload\n')

    def test_refuses_drift(self):
        self.snippet.write_bytes(self.original + b'\n')
        self.switch('apply', False)
        self.assertEqual(self.snippet.read_bytes(), self.original + b'\n')
        self.snippet.write_bytes(self.original)
        self.site.write_text('other')
        self.switch('apply', False)
        self.assertEqual(self.snippet.read_bytes(), self.original)
        self.assertFalse(self.reloads.exists())


if __name__ == '__main__':
    unittest.main()
