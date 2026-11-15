"""国内云35配置切换的隔离演练，不访问运行单元、配置、账户或网络。"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name('apply-cloud35-domestic-config.py')
SPEC = importlib.util.spec_from_file_location('apply_cloud35_domestic_test', SCRIPT)
assert SPEC and SPEC.loader
rollout = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(rollout)


class ConfigTest(unittest.TestCase):
    def test_assignment_edits_preserve_unrelated_values(self):
        old = 'OLUME_GATEWAY_MODE=disabled\nSECRET="fixture # unchanged"\n'
        new = rollout.set_fields(old, rollout.MODES['identity-on'])
        self.assertIn('OLUME_GATEWAY_MODE=identity-only\n', new)
        self.assertIn('SECRET="fixture # unchanged"\n', new)
        with self.assertRaisesRegex(rollout.RolloutError, 'AMBIGUOUS_ENV_ASSIGNMENT'):
            rollout.set_fields(old + 'export OLUME_GATEWAY_MODE=disabled\n', rollout.MODES['identity-on'])

    def test_stage_success_and_recovery(self):
        for action, failure in [
            ('identity-on', None), ('models-on', None), ('models-off', None),
            ('h5-on', None), ('h5-off', None), ('identity-on', 'preflight'),
            ('models-on', 'health'),
        ]:
            with self.subTest(action=action, failure=failure), tempfile.TemporaryDirectory() as tmp:
                self.check_stage(Path(tmp).resolve(), action, failure)

    def check_stage(self, root, action, failure):
        stage = root / 'stage'
        stage.mkdir()
        config, catalog, checker, current, release = (
            root / name for name in ['cloud.env', 'models.json', 'checker.mjs', 'current', 'release']
        )
        release.mkdir()
        current.symlink_to(release)
        checker.write_bytes(b'fixture')
        old = ('OLUME_GATEWAY_MODE=disabled\nSECRET="unchanged"\n'
               'OLUME_ACCOUNT_WEB_CALLBACK_URL=https://old.fixture/\n').encode()
        config.write_bytes(old)
        config.chmod(0o640)
        expected = dict(rollout.MODES[action])
        if action == 'models-on':
            expected[rollout.MODEL_FILE] = str(catalog)
        calls = []

        def command(*args, **_kwargs):
            calls.append(args)
            result, status = {}, 0
            if args[0] == rollout.SYSTEMCTL and args[1] == 'show':
                return subprocess.CompletedProcess(args, 0, b'olume\n', b'')
            if args[0] == rollout.RUNUSER:
                if args[-1] == 'create':
                    result = {'status': 'ok', 'verified': True, 'backupId': 'fixture'}
                elif failure == 'preflight':
                    result, status = {'reason': 'UNSUPPORTED_TRANSITION'}, 2
                else:
                    result = {'status': 'checked', 'schemaVersion': 5, 'release': '0.1.35'}
            return subprocess.CompletedProcess(args, status, json.dumps(result).encode(), b'')

        def health(h5=False):
            calls.append(('health', h5))
            if failure == 'health' and config.read_bytes() != old:
                raise rollout.RolloutError('health failed')

        def write(path, data, _group, mode=0o640):
            with path.open('xb') as file:
                file.write(data)
            path.chmod(mode)

        stat = Path.lstat
        group = os.getgid()

        def approved(path):
            record = stat(path)
            if path != config:
                return record
            return SimpleNamespace(st_mode=record.st_mode, st_uid=0, st_gid=group,
                                   st_nlink=record.st_nlink, st_size=record.st_size)

        with patch.multiple(rollout, CONFIG=config, CATALOG=catalog, CHECKER=checker,
                            CURRENT=current, RELEASE=release, CHECKER_SHA=hashlib.sha256(b'fixture').hexdigest(),
                            MODES={action: expected}, cmd=command, write_file=write, check_tls_and_health=health), \
                patch.object(Path, 'lstat', approved):
            if failure:
                with self.assertRaises(rollout.RolloutError):
                    rollout.apply(action, group, stage)
                self.assertEqual(config.read_bytes(), old)
                self.assertFalse(catalog.exists())
                self.assertEqual(calls[-1], ('health', False))
            else:
                applied = rollout.apply(action, group, stage)
                self.assertEqual(applied['backupId'], 'fixture')
                self.assertEqual(config.read_text(), rollout.set_fields(old.decode(), expected))
                self.assertEqual(catalog.exists(), action == 'models-on')
                if action == 'h5-on':
                    self.assertIn(('health', True), calls)


if __name__ == '__main__':
    unittest.main()
