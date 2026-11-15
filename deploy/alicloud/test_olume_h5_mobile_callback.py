"""用合成配置验证新回跳的离线检查、启用、关闭及恢复。"""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import runpy
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

DIRECTORY = Path(__file__).parent
mobile = runpy.run_path(str(DIRECTORY / 'apply-olume-h5-mobile-callback.py'))
base = runpy.run_path(str(DIRECTORY / 'apply-cloud35-domestic-config.py'))


class MobileCallbackTest(unittest.TestCase):
    def test_mobile_home_checks_the_html_representation(self):
        def command(*args):
            html = args[-3:] == ('-H', 'Accept: text/html', 'https://m.olume.cn/')
            return SimpleNamespace(returncode=0 if html else 22, stdout=b'<title>OLUME</title>' if html else b'')

        mobile['check_mobile_home']({**base, 'cmd': command})

    def test_enable_disable_and_failed_proof_restore(self):
        for enabled, fail in [(True, False), (False, False), (True, True)]:
            with self.subTest(enabled=enabled, fail=fail), tempfile.TemporaryDirectory() as scratch:
                self.check_change(Path(scratch), enabled, fail)

    def check_change(self, root, enabled, fail):
        config = root / 'cloud.env'
        original = b'OLUME_ACCOUNT_WEB_CALLBACK_URL=https://h5.olume.cn/auth/callback\nSECRET="fixture only"\n'
        dual = original + b'OLUME_ACCOUNT_WEB_CALLBACK_SECONDARY_URL=https://m.olume.cn/auth/callback\n'
        before, after = (original, dual) if enabled else (dual, original)
        config.write_bytes(before)
        phases = []

        def command(*args, **_options):
            phases.append(args[-2] if args[-1] != 'create' else 'backup')
            if args[-1] == 'create':
                result = {'status': 'ok', 'verified': True, 'backupId': 'fixture'}
            else:
                result = {'status': 'checked', 'stateCheck': 'checked', 'region': 'cn',
                          'schemaVersion': 5, 'migrationRequired': False}
            return SimpleNamespace(returncode=0, stdout=json.dumps(result))

        def public_check(current):
            self.assertEqual(current, enabled)
            self.assertEqual(config.read_bytes(), after)
            if fail:
                raise RuntimeError('PUBLIC_CALLBACK_TRANSITION_FAILED')

        def write(path, data, _group):
            path.write_bytes(data)

        change = mobile['change']
        safe_base = {**base, 'cmd': command, 'systemctl': phases.append, 'write_file': write,
                     'sync_parent': lambda: None, 'check_tls_and_health': lambda: None}
        with patch.dict(change.__globals__, {'check_public': public_check}), patch.object(os, 'chown'), redirect_stdout(io.StringIO()):
            if fail:
                with self.assertRaisesRegex(RuntimeError, 'PUBLIC_CALLBACK_TRANSITION_FAILED'):
                    change(safe_base, 0, config, before, after, enabled)
            else:
                change(safe_base, 0, config, before, after, enabled)
        self.assertEqual(config.read_bytes(), before if fail else after)
        self.assertEqual(phases, ['stop', 'preflight', 'preflight', 'backup', 'start'] + (['stop', 'start'] if fail else []))
        self.assertEqual(list(root.iterdir()), [config])


if __name__ == '__main__':
    unittest.main()
