"""复用发布代理的原子替换、完整性及回退测试，仅在合成目录模拟 systemd 和 TLS 状态。"""
import hashlib
import re
import unittest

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


if __name__ == '__main__':
    unittest.main()
