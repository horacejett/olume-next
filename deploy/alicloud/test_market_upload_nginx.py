"""在合成目录执行安装器；只替换路径/运行身份和nginx/systemd，不操作真实服务。"""
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

SOURCE = Path(__file__).parent


@unittest.skipUnless(sys.platform == 'linux', '安装器使用Ubuntu GNU工具，macOS仅检查Shell语法')
class MarketNginxInstallerTests(unittest.TestCase):
    candidate_file = 'nginx-cloud.conf'
    installer_file = 'install-market-upload-nginx.sh'
    addition_pattern = r'    # 个人投稿原包上限128MiB[^\n]*\n    location = /api/plugin-uploads \{\n(?:[^\n]*\n){4}    \}\n'
    stage = 'olume-market-nginx-20261103'
    upload_file = 'market-nginx-candidate-20261103.conf'
    route = 'location = /api/plugin-uploads'

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='olume-market-nginx-test-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name in ['root', 'home/olume-admin', 'etc/nginx/sites-available', 'etc/nginx/sites-enabled']:
            (self.root / name).mkdir(parents=True, exist_ok=True)
        self.target = self.root / 'etc/nginx/sites-available/olume-cloud'
        self.candidate = (SOURCE / self.candidate_file).read_text()
        self.original, count = re.subn(
            self.addition_pattern,
            '', self.candidate,
        )
        self.assertEqual(count, 1)
        self.target.write_text(self.original)
        self.target.chmod(0o644)
        (self.root / 'etc/nginx/sites-enabled/olume-cloud').symlink_to(self.target)
        self.upload = self.root / 'home/olume-admin' / self.upload_file
        self.upload.write_text(self.candidate)
        # 仅模拟特权外部命令；文件复制/散列/原子替换和回退均实际执行。
        nginx = self.root / 'fake-nginx'
        nginx.write_text('#!/bin/sh\n' +
            f'if test -e "{self.root}/fail-test" && grep -q "{self.route}" "{self.target}"; then exit 1; fi\n')
        systemd = self.root / 'fake-systemctl'
        systemd.write_text('#!/bin/sh\n' +
            'test "$1 $2" = "reload nginx.service" || exit 2\n' +
            f'printf "reload\\n" >> "{self.root}/reloads"\n' +
            f'if test -e "{self.root}/fail-reload"; then rm "{self.root}/fail-reload"; exit 1; fi\n')
        nginx.chmod(0o700)
        systemd.chmod(0o700)
        source = (SOURCE / self.installer_file).read_text()
        # Ubuntu中仍使用真正stat/install/mv；将唯一root检查改成当前合成UID。
        source = source.replace('test "$(id -u)" = 0', f'test "$(id -u)" = {os.getuid()}')
        source = source.replace('-o root -g root', f'-o {os.getuid()} -g {os.getgid()}')
        source = source.replace("'%U:%G:%a:%h'", "'%u:%g:%a:%h'")
        source = source.replace('root:root:644:1', f'{os.getuid()}:{os.getgid()}:644:1')
        for prefix in ['/root/', '/etc/', '/home/']:
            source = source.replace(prefix, str(self.root) + prefix)
        source = source.replace('/usr/sbin/nginx', str(nginx)).replace('/usr/bin/systemctl', str(systemd))
        self.installer = self.root / 'install.sh'
        self.installer.write_text(source)

    def run_installer(self):
        return subprocess.run(['sh', str(self.installer)], capture_output=True, text=True, timeout=10)

    def test_success_retains_exact_backup_and_only_reloads_nginx(self):
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.target.read_text(), self.candidate)
        self.assertEqual((self.root / 'root' / self.stage / 'original.conf').read_text(), self.original)
        self.assertEqual((self.root / 'reloads').read_text(), 'reload\n')

    def test_candidate_hash_change_refused(self):
        self.upload.write_text(self.candidate + '\n')
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertEqual(self.target.read_text(), self.original)
        self.assertFalse((self.root / 'reloads').exists())

    def test_changed_current_config_refused(self):
        self.target.write_text(self.original + '\n')
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertEqual(self.target.read_text(), self.original + '\n')

    def test_invalid_nginx_candidate_restores_original(self):
        (self.root / 'fail-test').touch()
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAILED_ROLLED_BACK', result.stdout)
        self.assertEqual(self.target.read_text(), self.original)
        self.assertEqual((self.root / 'reloads').read_text(), 'reload\n')

    def test_failed_reload_restores_original_and_reloads(self):
        (self.root / 'fail-reload').touch()
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('FAILED_ROLLED_BACK', result.stdout)
        self.assertEqual(self.target.read_text(), self.original)
        self.assertEqual((self.root / 'reloads').read_text(), 'reload\nreload\n')

    def test_existing_stage_refused(self):
        (self.root / 'root' / self.stage).mkdir()
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertEqual(self.target.read_text(), self.original)

    def test_symlink_target_refused(self):
        self.target.unlink()
        self.target.symlink_to(self.upload)
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertTrue(self.target.is_symlink())

    def test_hardlinked_target_refused(self):
        os.link(self.target, self.root / 'second-link')
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertEqual(self.target.read_text(), self.original)


if __name__ == '__main__':
    unittest.main()
