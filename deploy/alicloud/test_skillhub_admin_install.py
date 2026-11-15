"""安装器 BDD：实际生成/执行脚本，仅把固定系统路径与身份映射到隔离目录。"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
HERE = Path(__file__).parent
SCRIPT = HERE / 'prepare-skillhub-admin-install.py'
spec = importlib.util.spec_from_file_location('skillhub_install', SCRIPT)
generator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generator)


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='osh-install-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.index = 0

    def release(self, commit='a' * 40):
        self.index += 1
        release = self.root / ('release-' + str(self.index))
        release.mkdir()
        files = {}
        for name, relative in generator.PAYLOADS.items():
            target = release / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if name == 'skillhub-admin.py': data = (HERE / 'olume-skillhub-admin.py').read_bytes()
            elif name == 'skillhub-admin.sudoers': data = (HERE / 'olume-skillhub-admin.sudoers.example').read_bytes()
            else: data = ('// SYNTHETIC SEALED CLI ' + commit + '\n').encode()
            target.write_bytes(data)
            files[relative] = hashlib.sha256(data).hexdigest()
        entry = b'import "./apps/account-service/src/skillhub-review-cli.mjs";\n'
        (release / 'skillhub-review.mjs').write_bytes(entry)
        files['skillhub-review.mjs'] = hashlib.sha256(entry).hexdigest()
        (release / 'release.json').write_text(json.dumps({'name': 'olume-cloud', 'nodeMajor': 22,
            'version': '0.1.29', 'sourceCommit': commit, 'sourceDirty': False, 'files': files}))
        return release

    def prepare(self, release, previous=None, release_id=None):
        self.index += 1
        output = self.root / ('candidate-' + str(self.index))
        command = [sys.executable, '-I', str(SCRIPT), str(release), str(output)]
        if previous: command += ['--previous-bundle', str(previous)]
        if release_id: command += ['--release-id', release_id]
        result = subprocess.run(command, capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)
        return output

    def simulate(self, bundle, previous=None, fault=None):
        self.index += 1
        root = self.root / ('host-' + str(self.index)); root.mkdir()
        home = root / 'upload'; shutil.copytree(bundle, home)
        targets = root / 'targets'; targets.mkdir()
        paths = {name: targets / (str(index) + '-' + Path(target).name)
                 for index, (name, target) in enumerate(generator.TARGETS.items())}
        if previous:
            for name, target in paths.items(): target.write_bytes((previous / name).read_bytes())
        before = {name: target.stat().st_ino for name, target in paths.items() if target.exists()}
        release = root / 'release'; release.mkdir()
        current = root / 'current'; current.symlink_to(release if fault != 'wrong-current' else root / 'wrong')
        script = (bundle / 'install-skillhub-admin.sh').read_text()
        name = json.loads((bundle / 'skillhub-admin-release.json').read_text())['release']
        script = script.replace('/opt/olume-cloud/current', str(current)).replace('/opt/olume-cloud/releases/' + name, str(release))
        stage = re.search(r'^stage=(.+)$', script, re.MULTILINE).group(1)
        upload = re.search(r'/home/olume-admin/skillhub-admin-[0-9a-f]+', script).group(0)
        script = script.replace(stage, str(root / 'stage')).replace(upload, str(home))
        for payload, target in sorted(generator.TARGETS.items(), key=lambda pair: -len(pair[1])):
            script = script.replace(target, str(paths[payload]))
        script = script.replace('"$(id -u)" = 0', '"$(id -u)" = ' + str(os.getuid()))
        script = script.replace('"$(uname -s)" = Linux', '"$(uname -s)" = ' + os.uname().sysname)
        script = script.replace('-o root -g root', f'-o {os.getuid()} -g {os.getgid()}')
        script = script.replace('-o root -g olume', f'-o {os.getuid()} -g {os.getgid()}')
        visudo = root / 'visudo'
        visudo.write_text('#!/bin/sh\n' + ('test "$#" -gt 1\n' if fault == 'global-sudoers' else 'exit 0\n'))
        visudo.chmod(0o700)
        script = script.replace('/usr/sbin/visudo', str(visudo))
        if fault == 'bad-payload': (home / 'skillhub-admin-cli.mjs').write_text('SYNTHETIC TAMPER')
        if fault == 'existing-target': paths['skillhub-admin.py'].write_text('SYNTHETIC KEEP')
        if fault == 'old-pin': paths['skillhub-admin-release.json'].write_text('SYNTHETIC WRONG OLD PIN')
        if fault == 'old-symlink':
            target = paths['skillhub-admin-cli.mjs']; target.unlink(); target.symlink_to(home / 'skillhub-admin-cli.mjs')
        installer = root / 'installer.sh'; installer.write_text(script)
        checked = subprocess.run(['/bin/sh', '-n', str(installer)], capture_output=True, timeout=5)
        self.assertEqual(checked.returncode, 0, checked.stderr)
        result = subprocess.run(['/bin/sh', str(installer)], capture_output=True, timeout=10)
        return result, paths, before

    def test_first_install_is_fixed_private_and_repeat_refuses(self):
        bundle = self.prepare(self.release())
        result, paths, _ = self.simulate(bundle)
        self.assertEqual(result.returncode, 0, result.stderr)
        for name, target in paths.items(): self.assertEqual(target.read_bytes(), (bundle / name).read_bytes())
        self.assertEqual(paths['skillhub-admin.py'].stat().st_mode & 0o777, 0o755)
        self.assertEqual(paths['skillhub-admin.sudoers'].stat().st_mode & 0o777, 0o440)
        self.assertEqual(paths['skillhub-admin-release.json'].stat().st_mode & 0o777, 0o640)
        result, paths, _ = self.simulate(bundle, fault='existing-target')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(paths['skillhub-admin.py'].read_text(), 'SYNTHETIC KEEP')

    def test_bad_payload_wrong_current_or_global_failure_leaves_no_targets(self):
        bundle = self.prepare(self.release())
        for fault in ('bad-payload', 'wrong-current', 'global-sudoers'):
            with self.subTest(fault=fault):
                result, paths, _ = self.simulate(bundle, fault=fault)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(any(target.exists() for target in paths.values()))

    def test_fixed_deployment_name_accepts_verified_prefix_only(self):
        release = self.release()
        bundle = self.prepare(release, release_id='0.1.29-aaaaaaaa')
        self.assertEqual(json.loads((bundle / 'artifact.json').read_text())['release'], '0.1.29-aaaaaaaa')
        self.assertEqual(self.simulate(bundle)[0].returncode, 0)
        for invalid in ('0.1.29-aaaaaaa', '0.1.29-aaaaaaab', '0.1.30-aaaaaaaa', '../0.1.29-aaaaaaaa'):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, '部署目录与固定版本或提交不符'):
                generator.read_release(release, invalid)

    def test_update_changes_only_cli_and_pin_preserving_wrapper_and_sudoers(self):
        old = self.prepare(self.release())
        new = self.prepare(self.release('b' * 40), old)
        self.assertEqual(json.loads((new / 'artifact.json').read_text())['mode'], 'update')
        result, paths, inodes = self.simulate(new, old)
        self.assertEqual(result.returncode, 0, result.stderr)
        for name, target in paths.items(): self.assertEqual(target.read_bytes(), (new / name).read_bytes())
        for name in ('skillhub-admin.py', 'skillhub-admin.sudoers'):
            self.assertEqual(paths[name].stat().st_ino, inodes[name])

    def test_failed_update_rolls_back_exact_old_cli_and_approval(self):
        old = self.prepare(self.release())
        new = self.prepare(self.release('b' * 40), old)
        result, paths, _ = self.simulate(new, old, 'global-sudoers')
        self.assertNotEqual(result.returncode, 0)
        for name, target in paths.items(): self.assertEqual(target.read_bytes(), (old / name).read_bytes())

    def test_update_refuses_stale_pin_or_symlink_before_replacing_targets(self):
        old = self.prepare(self.release())
        new = self.prepare(self.release('b' * 40), old)
        for fault in ('old-pin', 'old-symlink'):
            with self.subTest(fault=fault):
                result, paths, _ = self.simulate(new, old, fault)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(paths['skillhub-admin.py'].read_bytes(), (old / 'skillhub-admin.py').read_bytes())
                if fault == 'old-pin': self.assertEqual(paths['skillhub-admin-release.json'].read_text(), 'SYNTHETIC WRONG OLD PIN')
                else: self.assertTrue(paths['skillhub-admin-cli.mjs'].is_symlink())

    def test_generator_rejects_dirty_tampered_or_unreviewed_rules(self):
        for fault in ('dirty', 'bad-hash', 'changed-rules', 'bad-entry'):
            with self.subTest(fault=fault):
                release = self.release()
                manifest = json.loads((release / 'release.json').read_text())
                if fault == 'dirty': manifest['sourceDirty'] = True
                elif fault == 'bad-hash': (release / generator.PAYLOADS['skillhub-admin-cli.mjs']).write_text('SYNTHETIC CHANGE')
                else:
                    name = generator.PAYLOADS['skillhub-admin.sudoers'] if fault == 'changed-rules' else 'skillhub-review.mjs'
                    (release / name).write_text('SYNTHETIC UNREVIEWED')
                    manifest['files'][name] = hashlib.sha256((release / name).read_bytes()).hexdigest()
                (release / 'release.json').write_text(json.dumps(manifest))
                with self.assertRaises(ValueError): generator.read_release(release)

    def test_generator_refuses_rule_changes_hidden_in_previous_bundle(self):
        old = self.prepare(self.release())
        path = old / 'skillhub-admin.sudoers'; path.write_text('SYNTHETIC CHANGED RULE')
        inventory = json.loads((old / 'artifact.json').read_text())
        inventory['files'][path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
        (old / 'artifact.json').write_text(json.dumps(inventory))
        _, payload = generator.read_release(self.release('b' * 40))
        with self.assertRaisesRegex(ValueError, 'wrapper或sudoers变化'):
            generator.read_previous(old, payload)


if __name__ == '__main__':
    unittest.main(verbosity=2)
