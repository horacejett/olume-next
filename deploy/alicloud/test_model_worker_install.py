import hashlib
import importlib.machinery
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

BASE = Path(__file__).parent


def load(name, path):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


prepare = load('prepare_model_worker', BASE / 'prepare-model-worker-install.py')
NGINX = ('server {\n    listen 443 ssl;\n    server_name c.olume.cn;\n'
         '    location = /healthz { proxy_pass http://127.0.0.1:8787; }\n'
         '    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n}\n')


class ModelWorkerInstallTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.release = self.root / 'release'
        self.release.mkdir()
        payload = {
            'model-gateway.mjs': b'import "./apps/account-service/src/model-gateway-server.mjs";\n',
            'apps/account-service/src/model-gateway-server.mjs': b'// synthetic worker bundle\n',
            'LICENSE': b'Apache-2.0\n', 'NOTICE': b'Origin preserved\n',
            'licenses/dependency/LICENSE': b'MIT\n', 'start.mjs': b'// account entry stays private\n',
        }
        for name, data in payload.items():
            target = self.release / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        self.manifest = {'name': 'olume-cloud', 'version': '0.1.46', 'nodeMajor': 22,
                         'sourceCommit': 'a' * 40, 'sourceDirty': False,
                         'files': {name: hashlib.sha256(data).hexdigest() for name, data in payload.items()}}
        self.write_manifest()
        self.nginx = self.root / 'nginx'
        self.nginx.write_text(NGINX)
        self.unit = self.root / 'cloud.service'
        self.unit.write_bytes((BASE / 'olume-cloud.service').read_bytes())
        self.output = self.root / 'candidate'

    def write_manifest(self):
        (self.release / 'release.json').write_text(json.dumps(self.manifest))

    def build(self, international=False):
        return prepare.build_candidate(self.release, self.nginx, self.unit, self.output, 'olume-domestic', international)

    def installer(self):
        self.build()
        return load('model_install_fixture', self.output / 'install-model-worker.py')

    def test_exact_method_routes_streaming_and_original_fallback(self):
        self.build()
        result = (self.output / 'nginx.model.conf').read_text()
        routed = re.findall(r'location = (\S+) \{\n        if \(\$request_method != (GET|POST)\)', result)
        self.assertEqual(set(routed), {(p, 'POST') for p in prepare.POST_PATHS} | {(p, 'GET') for p in prepare.GET_PATHS})
        self.assertEqual(result.count('proxy_pass http://127.0.0.1:8790;'), 11)
        for directive in ['proxy_next_upstream off;', 'proxy_request_buffering off;', 'proxy_buffering off;',
                          'proxy_ignore_client_abort off;', 'proxy_intercept_errors off;', 'gzip off;']:
            self.assertEqual(result.count(directive), 11)
        self.assertIn('    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n', result)
        self.assertNotIn('location = /healthz {\n        if', result)

    def test_model_slot_changes_only_the_fixed_routes_and_rolls_back_byte_for_byte(self):
        primary = prepare.nginx_candidate(NGINX)
        standby = prepare.nginx_slot_candidate(primary, 'primary', 'standby')
        self.assertEqual(standby.count('proxy_pass http://127.0.0.1:8795;'), 11)
        self.assertEqual(prepare.nginx_slot_candidate(standby, 'standby', 'primary'), primary)
        for wrong in (primary.replace('/api/olume/balance', '/api/olume/random'),
                      primary + '\n# proxy_pass http://127.0.0.1:8790;',
                      primary.replace(':8790;', ':8795;', 1)):
            with self.assertRaises(ValueError):
                prepare.nginx_slot_candidate(wrong, 'primary', 'standby')

    def test_standby_keeps_model_unit_identity_and_isolation(self):
        primary = (BASE / 'olume-model.service').read_text().splitlines()
        standby = (BASE / 'olume-model-standby.service').read_text().splitlines()
        launch = ('ExecStart=/usr/bin/env OLUME_MODEL_GATEWAY_SLOT=standby '
                  + prepare.NODE + ' /opt/olume-model/standby/model-gateway.mjs')
        self.assertIn(launch, standby)
        self.assertIn('WorkingDirectory=/opt/olume-model/standby', standby)
        slot_lines = ('Description=', 'WorkingDirectory=', 'ExecStart=')
        self.assertEqual([line for line in primary if not line.startswith(slot_lines)],
                         [line for line in standby if not line.startswith(slot_lines)])

    def test_independent_subset_identity_secrets_and_helper_compatibility(self):
        self.build()
        self.assertFalse((self.output / 'worker/start.mjs').exists())
        self.assertFalse((self.output / 'worker/cloud.env').exists())
        self.assertTrue((self.output / 'worker/licenses/dependency/LICENSE').is_file())
        model = (self.output / 'olume-model.service').read_text()
        for expected in ['User=olume-model', 'Group=olume-model', 'MemoryMax=768M', 'MemorySwapMax=0',
                         'InaccessiblePaths=/etc/olume-cloud /var/lib/olume-cloud']:
            self.assertIn(expected, model)
        self.assertNotIn('max-old-space-size', model)
        cloud = (self.output / 'cloud.model.service').read_text()
        self.assertEqual(cloud.replace('EnvironmentFile=/etc/olume-cloud/model-bridge.env\n', ''), self.unit.read_text())
        self.assertEqual([line for line in cloud.splitlines() if line.startswith('Exec')],
                         [line for line in self.unit.read_text().splitlines() if line.startswith('Exec')])
        self.assertEqual((self.output / 'model-bridge.env').read_text(),
                         'OLUME_MODEL_AUTH_BRIDGE_KEY_FILE=/etc/olume-cloud/model-bridge.key\n')
        self.assertNotIn('GATEWAY_ENDPOINT', (self.output / 'model-bridge.env').read_text())
        self.assertIn('ENABLE_INTERNATIONAL=0', (self.output / 'model.env').read_text())

    def test_explicit_existing_release_directory_must_match_version_and_commit(self):
        result = prepare.build_candidate(self.release, self.nginx, self.unit, self.output,
                                         'olume-domestic', False, '0.1.46-aaaaaaaa')
        self.assertEqual(result['release'], '0.1.46-aaaaaaaa')
        with self.assertRaisesRegex(ValueError, '发布目录'):
            prepare.build_candidate(self.release, self.nginx, self.unit, self.root / 'invalid',
                                    'olume-domestic', False, '0.1.46-bbbbbbbb')

    def test_international_is_explicit(self):
        self.build(True)
        self.assertIn('ENABLE_INTERNATIONAL=1', (self.output / 'model.env').read_text())

    def test_dirty_release_rejected_before_output(self):
        self.manifest['sourceDirty'] = True
        self.write_manifest()
        with self.assertRaisesRegex(ValueError, '干净'):
            self.build()
        self.assertFalse(self.output.exists())

    def test_corrupt_worker_rejected(self):
        (self.release / 'apps/account-service/src/model-gateway-server.mjs').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, '摘要'):
            self.build()

    def test_symlink_worker_rejected(self):
        entry = self.release / 'model-gateway.mjs'
        data = entry.read_bytes()
        entry.unlink()
        substitute = self.root / 'substitute'
        substitute.write_bytes(data)
        entry.symlink_to(substitute)
        with self.assertRaisesRegex(ValueError, '普通文件'):
            self.build()

    def test_deployment_id_cannot_inject_environment(self):
        with self.assertRaisesRegex(ValueError, '标识'):
            prepare.build_candidate(self.release, self.nginx, self.unit, self.output, 'ok\nNODE_OPTIONS=bad', False)

    def test_existing_bridge_unit_and_preexisting_route_rejected(self):
        self.unit.write_text(self.unit.read_text().replace('[Service]\n', '[Service]\nEnvironmentFile=/etc/olume-cloud/model-bridge.env\n'))
        with self.assertRaisesRegex(ValueError, '桥接'):
            self.build()
        with self.assertRaisesRegex(ValueError, '已有精确'):
            prepare.nginx_candidate(NGINX.replace('server {', 'server {\n    location = /gateway/v1/messages { return 404; }'))
        with self.assertRaisesRegex(ValueError, '已经'):
            prepare.nginx_candidate(NGINX.replace('server {', 'server {\n    # 127.0.0.1:8790'))

    def test_installer_rechecks_all_payload_before_mutation(self):
        module = self.installer()
        plan = module.verify_artifact(self.output)
        self.assertEqual(plan['release'], '0.1.46-aaaaaaaaa')
        (self.output / 'model.env').write_text('tampered')
        with self.assertRaisesRegex(ValueError, '摘要'):
            module.verify_artifact(self.output)

    def test_system_command_timeout_reaps_the_management_child(self):
        module = self.installer()
        created = []
        original = subprocess.Popen
        def start(*args, **kwargs):
            child = original(*args, **kwargs)
            created.append(child)
            return child
        with patch.object(module.subprocess, 'Popen', start):
            with self.assertRaises(subprocess.TimeoutExpired):
                module.command([sys.executable, '-c', 'import time; time.sleep(10)'], timeout=0.05)
        self.assertEqual(len(created), 1)
        self.assertIsNotNone(created[0].poll())

    def test_generated_installer_no_unresolved_placeholders_and_fixed_lock(self):
        self.build()
        source = (self.output / 'install-model-worker.py').read_text()
        compile(source, 'install-model-worker.py', 'exec')
        self.assertNotIn('@RELEASE@', source)
        self.assertNotIn('@ARTIFACT_SHA@', source)
        self.assertIn("'/run/olume-admin.lock'", source)
        self.assertIn("fcntl.LOCK_EX | fcntl.LOCK_NB", source)
        self.assertNotIn('shell=True', source)
        self.assertNotIn('api.olume.cn', source)
        self.assertNotIn('api.olume.ai', source)

    def test_same_version_rollback_preserves_data_and_stops_only_model(self):
        module = self.installer()
        site = self.root / 'site'
        unit = self.root / 'unit'
        site.write_bytes((self.output / 'nginx.model.conf').read_bytes())
        unit.write_bytes((self.output / 'cloud.model.service').read_bytes())
        commands = []
        def write(path, data, *args):
            path.write_bytes(data)
        with patch.object(module, 'SITE', site), patch.object(module, 'UNIT', unit), \
             patch.object(module, 'same_release') as same, patch.object(module, 'atomic', write), \
             patch.object(module, 'health') as health, patch.object(module, 'command', lambda argv: commands.append(argv)):
            module.restore(self.output)
        same.assert_called_once()
        health.assert_called_once_with(8787)
        self.assertEqual(site.read_text(), NGINX)
        self.assertEqual(unit.read_bytes(), self.unit.read_bytes())
        self.assertEqual(commands[-1], ['/usr/bin/systemctl', 'disable', '--now', 'olume-model.service'])
        self.assertTrue(any(argv[-2:] == ['restart', 'olume-cloud.service'] for argv in commands))
        self.assertFalse(any('restore' in arg for argv in commands for arg in argv))


    def simulate_install(self, fail_model=False):
        module = self.installer()
        paths = {
            'STAGE': self.root / 'private-stage', 'MODEL': self.root / 'opt-model',
            'CONFIG': self.root / 'etc-model', 'CLOUD_CONFIG': self.root / 'etc-cloud',
            'UNIT': self.root / 'cloud-unit', 'MODEL_UNIT': self.root / 'model-unit',
            'SITE': self.root / 'active-site', 'SITE_LINK': self.root / 'enabled-site',
        }
        paths['CLOUD_CONFIG'].mkdir()
        paths['UNIT'].write_bytes(self.unit.read_bytes())
        paths['SITE'].write_text(NGINX)
        paths['SITE_LINK'].symlink_to(paths['SITE'])
        for name, path in paths.items():
            setattr(module, name, path)
        events = []
        users = set()
        def user(name):
            if name == 'olume-model' and name not in users:
                raise KeyError(name)
            uid = 300 if name == 'olume-model' else 200
            return SimpleNamespace(pw_uid=uid, pw_gid=uid)
        def command(argv, timeout=60):
            events.append(argv)
            if argv[0] == '/usr/sbin/useradd':
                users.add('olume-model')
            if argv[-1] == 'create':
                return b'{"status":"ok","verified":true,"backupId":"synthetic"}'
            return b''
        def atomic(path, data, mode=0o644, *args):
            path.write_bytes(data)
            path.chmod(mode)
        def health(port):
            events.append(['health', port])
            if fail_model and port == 8790:
                raise ValueError('synthetic model failure')
        original_is_file = Path.is_file
        def is_file(path):
            return str(path) == '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node' or original_is_file(path)
        with patch.object(module, 'same_release'), patch.object(module, 'trusted'), \
             patch.object(module, 'atomic', atomic), patch.object(module, 'command', command), \
             patch.object(module, 'health', health), patch.object(module.pwd, 'getpwnam', user), \
             patch.object(module.grp, 'getgrnam', lambda _: SimpleNamespace(gr_gid=200)), \
             patch.object(module.os, 'getgrouplist', lambda *_: [300]), patch.object(module.os, 'chown'), \
             patch.object(module.shutil, 'which', return_value='/usr/sbin/runuser'), patch.object(Path, 'is_file', is_file):
            if fail_model:
                with self.assertRaisesRegex(ValueError, 'synthetic model failure'):
                    module.install(self.output)
            else:
                module.install(self.output)
        return paths, events

    def test_full_synthetic_install_backs_up_before_activation_and_two_private_key_copies(self):
        paths, events = self.simulate_install()
        backup = next(i for i, event in enumerate(events) if event[-1] == 'create')
        start = events.index(['/usr/bin/systemctl', 'start', 'olume-cloud.service'])
        health = events.index(['health', 8790])
        reload = events.index(['/usr/bin/systemctl', 'reload', 'nginx'])
        self.assertLess(backup, start)
        self.assertLess(health, reload)
        left = paths['CONFIG'] / 'bridge.key'
        right = paths['CLOUD_CONFIG'] / 'model-bridge.key'
        self.assertEqual(left.read_bytes(), right.read_bytes())
        self.assertRegex(left.read_text(), r'^[A-Za-z0-9_-]{43}\n$')
        self.assertEqual(left.stat().st_mode & 0o777, 0o600)
        self.assertEqual(right.stat().st_mode & 0o777, 0o600)
        self.assertIn('127.0.0.1:8790', paths['SITE'].read_text())
        self.assertIn('model-bridge.env', paths['UNIT'].read_text())
        self.assertNotIn(left.read_text().strip(), (paths['CONFIG'] / 'model.env').read_text())

    def test_worker_failure_returns_routes_and_account_unit_to_same_version(self):
        paths, events = self.simulate_install(fail_model=True)
        self.assertEqual(paths['SITE'].read_text(), NGINX)
        self.assertEqual(paths['UNIT'].read_bytes(), self.unit.read_bytes())
        self.assertEqual(events[-1], ['/usr/bin/systemctl', 'disable', '--now', 'olume-model.service'])
        self.assertTrue((paths['STAGE'] / 'backup-receipt.json').is_file())

    def test_rollback_rejects_operator_changes(self):
        module = self.installer()
        site = self.root / 'site'
        site.write_text('new operator changes')
        with patch.object(module, 'SITE', site), patch.object(module, 'same_release'), \
             patch.object(module, 'command') as run:
            with self.assertRaisesRegex(ValueError, '站点已变更'):
                module.restore(self.output)
            run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
