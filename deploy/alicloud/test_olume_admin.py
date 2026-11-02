"""合成文件树和模拟 systemd；不连接服务器、不运行 sudo、不启动真实服务。"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('olume-admin.py')
spec = importlib.util.spec_from_file_location('olume_admin', SCRIPT)
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)


class AdminTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='olume-admin-synthetic-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve() / 'cloud'
        self.releases = self.root / 'releases'
        self.releases.mkdir(parents=True)
        self.unitdir = self.root.parent / 'units'
        self.unitdir.mkdir()
        self.uid = os.getuid()
        self.calls = []
        self.state = 'active'
        self.failures = []
        self.new_release('old')
        self.new_release('next')
        (self.root / 'current').symlink_to(self.releases / 'old')
        # 仅模拟 root 安装边界及 systemd；发布树校验/哈希/原子链接用真实临时文件。
        for name, value in [('ROOT', self.root), ('RELEASES', self.releases), ('UNIT_DIRECTORY', self.unitdir)]:
            self.enter(patch.object(admin, name, value))
        self.enter(patch.object(admin, 'trusted_path'))
        self.enter(patch.object(admin.pwd, 'getpwnam', return_value=SimpleNamespace(pw_uid=1001)))
        self.enter(patch.object(admin.grp, 'getgrnam', return_value=SimpleNamespace(gr_gid=1001)))
        self.enter(patch.object(admin, 'run', side_effect=self.fake_run))
        self.enter(patch.object(admin, 'healthy_cloud'))
        current = admin.current_release
        self.enter(patch.object(admin, 'current_release', side_effect=self.current))
        self.real_current = current
        self.write_unit()

    def enter(self, context):
        value = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        return value

    def new_release(self, name):
        root = self.releases / name
        root.mkdir()
        files = {
            'start.mjs': 'import "./apps/account-service/src/cloud-server.mjs";\n',
            'operations.mjs': '// synthetic operations; never executed\n',
            'apps/account-service/src/cloud-server.mjs': '// synthetic app; never executed\n',
            'apps/account-service/src/operations-cli.mjs': '// synthetic CLI; never executed\n',
        }
        for filename, text in files.items():
            target = root / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
            target.chmod(0o644)
        manifest = {'name': 'olume-cloud', 'nodeMajor': 22, 'version': '0.1.7', 'sourceCommit': 'a' * 40,
                    'sourceDirty': False, 'files': {key: hashlib.sha256(value.encode()).hexdigest() for key, value in files.items()}}
        (root / 'release.json').write_text(json.dumps(manifest))
        return root

    def change_manifest(self, change):
        filename = self.releases / 'next/release.json'
        value = json.loads(filename.read_text())
        change(value)
        filename.write_text(json.dumps(value))

    def write_unit(self, extra=''):
        (self.unitdir / admin.CLOUD).write_text('[Service]\nUser=olume\nGroup=olume\n'
            f'WorkingDirectory={self.root}/current\nExecStart={admin.NODE} '
            f'--env-file=/etc/olume-cloud/cloud.env {self.root}/current/start.mjs\nNoNewPrivileges=true\n' + extra)

    def properties(self, unit):
        name = unit.removesuffix('.service')
        user, group = admin.UNITS[name]
        return {'LoadState': 'loaded', 'ActiveState': self.state, 'SubState': 'running', 'User': user, 'Group': group,
                'FragmentPath': str(self.unitdir / unit), 'DropInPaths': '', 'NeedDaemonReload': 'no'}

    def fake_run(self, argv, *, output=False):
        self.calls.append(argv)
        if argv[0] == admin.SYSTEMCTL and argv[1] == '--no-pager':
            return '\n'.join(key + '=' + value for key, value in self.properties(argv[-1]).items())
        if self.failures and argv[1] == self.failures[0]:
            self.failures.pop(0)
            raise admin.AdminError('COMMAND_FAILED')
        if argv[1] == 'stop':
            self.state = 'inactive'
        if argv[1] in ('start', 'restart'):
            self.state = 'active'
        return ''

    def current(self):
        # 本机测试用户不是 root，因此只模拟 current 的 root ownership，保留目标边界检查。
        target = Path(os.readlink(self.root / 'current'))
        admin.require(target.parent == self.releases and admin.RELEASE_ID.fullmatch(target.name), 'CURRENT_NOT_APPROVED')
        return target.name

    def test_command_allowlist_and_injection(self):
        for action in ('status', 'start', 'restart', 'stop'):
            for unit in admin.UNITS:
                self.assertEqual(admin.parse_command([action, unit]), (action, unit))
        self.assertEqual(admin.parse_command(['status', 'olume-turn-firewall']), ('status', 'olume-turn-firewall'))
        for action in ('start', 'stop', 'restart'):
            with self.assertRaises(admin.AdminError):
                admin.parse_command([action, 'olume-turn-firewall'])
        for value in ('v0.1.7-abc', '20261102_001', 'a' * 96):
            self.assertEqual(admin.parse_command(['activate-cloud', value]), ('activate-cloud', value))
        bad = [[], ['sh'], ['restart', 'nginx'], ['stop', 'olume-cloud.service'], ['status', 'olume-cloud', '--root=/tmp'],
               ['nginx-test', '-c', '/tmp/evil'], ['activate-cloud', '../evil'], ['activate-cloud', '/tmp/x'],
               ['activate-cloud', 'x;id'], ['activate-cloud', '$(id)'], ['activate-cloud', '--help'],
               ['activate-cloud', 'x\ny'], ['activate-cloud', 'a/b'], ['activate-cloud', 'a' * 97],
               ['activate-cloud', '中文'], ['activate-cloud', 'x', 'extra']]
        for args in bad:
            with self.subTest(args=args), self.assertRaises(admin.AdminError):
                admin.parse_command(args)
        self.assertEqual(self.calls, [])

    def test_valid_release_hashes_and_no_code_execution(self):
        self.assertEqual(admin.check_release('next', self.uid), {'version': '0.1.7', 'sourceCommit': 'a' * 40})
        self.assertEqual(self.calls, [])

    def test_bad_manifest_rejected_before_stop(self):
        mutations = [lambda m: m.update(sourceDirty=True), lambda m: m.update(name='other'),
                     lambda m: m.update(nodeMajor=20), lambda m: m.update(sourceCommit='not-a-sha'),
                     lambda m: m.update(files={'../escape': 'a' * 64}), lambda m: m.update(files=[])]
        original = (self.releases / 'next/release.json').read_bytes()
        for change in mutations:
            with self.subTest(change=change):
                (self.releases / 'next/release.json').write_bytes(original)
                self.change_manifest(change)
                with self.assertRaises(admin.AdminError):
                    admin.activate('next', self.uid)
                self.assertFalse(any(call[1] == 'stop' for call in self.calls))
                self.assertEqual(self.current(), 'old')

    def test_duplicate_manifest_key(self):
        filename = self.releases / 'next/release.json'
        filename.write_text('{"name":"x","name":"olume-cloud"}')
        with self.assertRaisesRegex(admin.AdminError, 'DUPLICATE_MANIFEST_KEY'):
            admin.check_release('next', self.uid)

    def test_corrupt_missing_and_extra_files(self):
        entry = self.releases / 'next/operations.mjs'
        for alteration in ('corrupt', 'missing', 'extra'):
            with self.subTest(alteration=alteration):
                original = entry.read_bytes()
                if alteration == 'corrupt':
                    entry.write_text('changed')
                elif alteration == 'missing':
                    entry.unlink()
                else:
                    (self.releases / 'next/extra').write_text('extra')
                with self.assertRaises(admin.AdminError):
                    admin.check_release('next', self.uid)
                entry.write_bytes(original)

    def test_symlink_file_directory_and_root(self):
        outside = self.root.parent / 'outside'
        outside.mkdir()
        secret = outside / 'secret'
        secret.write_text('SYNTHETIC outside secret')
        for name, target in [('escape', secret), ('directory', outside)]:
            link = self.releases / 'next' / name
            link.symlink_to(target)
            with self.assertRaises(admin.AdminError):
                admin.check_release('next', self.uid)
            link.unlink()
        (self.releases / 'linked').symlink_to(outside)
        with self.assertRaises(OSError):
            admin.check_release('linked', self.uid)
        self.assertEqual(secret.read_text(), 'SYNTHETIC outside secret')

    def test_file_swapped_to_symlink_between_stat_and_open_is_rejected(self):
        target = self.releases / 'next/operations.mjs'
        outside = self.root.parent / 'outside-secret'
        outside.write_text('SYNTHETIC_SECRET')
        original = admin.os.open
        def raced_open(filename, flags, *args, **kwargs):
            if filename == 'operations.mjs' and not target.is_symlink():
                target.unlink()
                target.symlink_to(outside)
            return original(filename, flags, *args, **kwargs)
        with patch.object(admin.os, 'open', side_effect=raced_open):
            with self.assertRaises(OSError):
                admin.check_release('next', self.uid)
        self.assertEqual(outside.read_text(), 'SYNTHETIC_SECRET')
        self.assertEqual(self.calls, [])

    def test_hardlink_and_fifo_rejected(self):
        outside = self.root.parent / 'outside'
        outside.write_text('SYNTHETIC')
        target = self.releases / 'next/linked'
        os.link(outside, target)
        with self.assertRaisesRegex(admin.AdminError, 'RELEASE_FILE'):
            admin.check_release('next', self.uid)
        target.unlink()
        os.mkfifo(target)
        with self.assertRaisesRegex(admin.AdminError, 'RELEASE_FILE_TYPE'):
            admin.check_release('next', self.uid)

    def test_group_writable_or_setuid_payload_rejected(self):
        target = self.releases / 'next/operations.mjs'
        for mode in (0o666, 0o4755):
            target.chmod(mode)
            with self.assertRaisesRegex(admin.AdminError, 'RELEASE_FILE'):
                admin.check_release('next', self.uid)

    def test_unlisted_start_code_rejected_even_with_updated_digest(self):
        target = self.releases / 'next/start.mjs'
        target.write_text('import "node:child_process";\n')
        self.change_manifest(lambda m: m['files'].update({'start.mjs': hashlib.sha256(target.read_bytes()).hexdigest()}))
        with self.assertRaisesRegex(admin.AdminError, 'INVALID_START_ENTRY'):
            admin.check_release('next', self.uid)

    def test_activation_switches_and_starts_only_fixed_unit(self):
        result = admin.activate('next', self.uid)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(self.current(), 'next')
        commands = [call for call in self.calls if call[1] != '--no-pager']
        self.assertEqual(commands, [[admin.SYSTEMCTL, 'stop', admin.CLOUD], [admin.SYSTEMCTL, 'start', admin.CLOUD]])
        self.assertFalse(list(self.root.glob('.current-*')))

    def test_start_failure_stops_and_keeps_failed_release_for_review(self):
        self.failures = ['start']
        with self.assertRaisesRegex(admin.AdminError, 'ACTIVATION_FAILED_REVIEW_REQUIRED') as caught:
            admin.activate('next', self.uid)
        self.assertEqual(self.current(), 'next')
        self.assertEqual(self.state, 'inactive')
        self.assertEqual(caught.exception.details['previousRelease'], 'old')
        receipt = json.loads((self.root / 'activation-state.json').read_text())
        self.assertEqual(receipt, caught.exception.details)
        self.assertEqual(receipt['phase'], 'review-required')
        self.assertTrue(receipt['stopConfirmed'])
        self.assertEqual([call[1] for call in self.calls if call[1] != '--no-pager'], ['stop', 'start', 'stop'])
        self.assertEqual((self.root / 'activation-state.json').stat().st_mode & 0o777, 0o600)
        self.assertFalse(list(self.root.glob('.activation-*')))
        self.assertFalse(list(self.root.glob('.current-*')))

    def test_health_failure_stops_without_starting_old_loader(self):
        admin.healthy_cloud.side_effect = admin.AdminError('HEALTH_CHECK_FAILED')
        with self.assertRaisesRegex(admin.AdminError, 'ACTIVATION_FAILED_REVIEW_REQUIRED'):
            admin.activate('next', self.uid)
        self.assertEqual(self.current(), 'next')
        self.assertEqual(self.state, 'inactive')
        admin.healthy_cloud.assert_called_once_with()

    def test_previously_inactive_service_stays_stopped_on_failure(self):
        self.state = 'inactive'
        self.failures = ['start']
        with self.assertRaisesRegex(admin.AdminError, 'ACTIVATION_FAILED_REVIEW_REQUIRED'):
            admin.activate('next', self.uid)
        self.assertEqual(self.current(), 'next')
        self.assertEqual(self.state, 'inactive')

    def test_stop_failure_does_not_switch(self):
        self.failures = ['stop', 'stop']
        with self.assertRaisesRegex(admin.AdminError, 'ACTIVATION_FAILED_STOP_UNCONFIRMED'):
            admin.activate('next', self.uid)
        self.assertEqual(self.current(), 'old')
        self.assertFalse(any(call[1] == 'start' for call in self.calls))

    def test_failed_stop_reports_unconfirmed_and_never_starts_old_loader(self):
        self.failures = ['start', 'stop']
        with self.assertRaisesRegex(admin.AdminError, 'ACTIVATION_FAILED_STOP_UNCONFIRMED') as caught:
            admin.activate('next', self.uid)
        self.assertEqual(self.current(), 'next')
        self.assertFalse(caught.exception.details['stopConfirmed'])
        self.assertEqual(sum(call[1] == 'start' for call in self.calls), 1)

    def test_failed_atomic_switch_keeps_old_pointer_but_does_not_start_it(self):
        with patch.object(admin, 'switch_current', side_effect=OSError('SYNTHETIC I/O error')) as switch:
            with self.assertRaisesRegex(admin.AdminError, 'ACTIVATION_FAILED_REVIEW_REQUIRED'):
                admin.activate('next', self.uid)
            switch.assert_called_once_with('next')
        self.assertEqual(self.current(), 'old')
        self.assertEqual(self.state, 'inactive')
        self.assertFalse(any(call[1] == 'start' for call in self.calls))

    def test_failed_receipt_write_preserves_prepared_evidence_and_stops(self):
        original = admin.record_activation
        def fail_final_record(receipt):
            if receipt['phase'] != 'prepared':
                raise OSError('SYNTHETIC storage failure')
            original(receipt)
        with patch.object(admin, 'record_activation', side_effect=fail_final_record):
            with self.assertRaisesRegex(admin.AdminError, 'ACTIVATION_FAILED_REVIEW_REQUIRED') as caught:
                admin.activate('next', self.uid)
        self.assertTrue(caught.exception.details['recordWriteFailed'])
        self.assertEqual(self.state, 'inactive')
        prepared = json.loads((self.root / 'activation-state.json').read_text())
        self.assertEqual(prepared['phase'], 'prepared')
        self.assertEqual(prepared['previousRelease'], 'old')
        self.assertEqual(self.current(), 'next')
        self.assertEqual(sum(call[1] == 'start' for call in self.calls), 1)

    def test_foreign_current_refused(self):
        (self.root / 'current').unlink()
        (self.root / 'current').symlink_to(self.root.parent / 'outside')
        with self.assertRaisesRegex(admin.AdminError, 'CURRENT_NOT_APPROVED'):
            admin.activate('next', self.uid)
        self.assertFalse(any(call[1] == 'stop' for call in self.calls))

    def test_unit_identity_dropins_and_root_exec_prefixes_rejected(self):
        good = self.properties
        with patch.object(admin.pwd, 'getpwnam', return_value=SimpleNamespace(pw_uid=0)):
            with self.assertRaisesRegex(admin.AdminError, 'UNIT_IDENTITY_MISMATCH'):
                admin.check_unit('olume-cloud')
        for overrides in ({'User': 'root'}, {'DropInPaths': '/tmp/evil.conf'}, {'NeedDaemonReload': 'yes'}):
            with patch.object(self, 'properties', side_effect=lambda unit: {**good(unit), **overrides}):
                with self.assertRaises(admin.AdminError):
                    admin.check_unit('olume-cloud')
        self.write_unit('AmbientCapabilities=CAP_SETUID\n')
        with self.assertRaisesRegex(admin.AdminError, 'UNIT_PRIVILEGES_NOT_APPROVED'):
            admin.check_unit('olume-cloud')
        self.write_unit('ExecStartPre=/bin/sh /tmp/evil\n')
        with self.assertRaisesRegex(admin.AdminError, 'UNIT_EXEC_NOT_APPROVED'):
            admin.check_unit('olume-cloud')
        self.write_unit()
        unit = self.unitdir / admin.CLOUD
        unit.write_text(unit.read_text().replace('ExecStart=/', 'ExecStart=+/'))
        with self.assertRaisesRegex(admin.AdminError, 'UNIT_EXEC_NOT_APPROVED'):
            admin.check_unit('olume-cloud')

    def test_status_and_service_dispatch_cannot_select_other_unit(self):
        self.assertEqual(admin.dispatch('status', 'olume-cloud', self.uid)['ActiveState'], 'active')
        admin.dispatch('start', 'olume-cloud', self.uid)
        admin.dispatch('stop', 'olume-cloud', self.uid)
        admin.dispatch('restart', 'olume-cloud', self.uid)
        self.assertTrue(all(call[-1] == admin.CLOUD for call in self.calls))

    def test_turn_start_stop_restart_use_nonroot_fixed_unit(self):
        unit = 'olume-turnserver.service'
        (self.unitdir / unit).write_text('[Service]\nUser=olume-turn\nGroup=olume-turn\n'
            'ExecStart=/opt/olume-turnserver/current/bin/turnserver -c /etc/olume-turnserver/turnserver.conf\nNoNewPrivileges=true\n')
        for action in ('start', 'stop', 'restart'):
            self.assertEqual(admin.dispatch(action, 'olume-turnserver', self.uid), {'status': 'ok'})
        self.assertTrue(all(call[-1] == unit for call in self.calls))
        self.assertEqual([call[1] for call in self.calls if call[1] != '--no-pager'], ['start', 'stop', 'restart'])
        filename = self.unitdir / unit
        filename.write_text(filename.read_text().replace('User=olume-turn', 'User=turnserver').replace('Group=olume-turn', 'Group=turnserver'))
        with self.assertRaisesRegex(admin.AdminError, 'UNIT_IDENTITY_MISMATCH'):
            admin.check_unit('olume-turnserver')

    def test_firewall_can_only_be_queried(self):
        with patch.object(admin, 'run', return_value='LoadState=loaded\nActiveState=active\nSubState=exited\n') as run:
            result = admin.dispatch(*admin.parse_command(['status', 'olume-turn-firewall']), self.uid)
            self.assertEqual(result['SubState'], 'exited')
            self.assertEqual(run.call_args.args[0][-1], 'olume-turn-firewall.service')
            self.assertIn('show', run.call_args.args[0])
        for action in ('start', 'stop', 'restart', 'reload', 'enable'):
            with self.assertRaises(admin.AdminError):
                admin.parse_command([action, 'olume-turn-firewall'])

    def test_nginx_reload_requires_successful_config_test(self):
        with patch.object(admin, 'nginx_check', side_effect=admin.AdminError('COMMAND_FAILED')):
            with self.assertRaises(admin.AdminError):
                admin.dispatch('nginx-reload', '', self.uid)
        self.assertEqual(self.calls, [])
        with patch.object(admin, 'nginx_check') as check:
            admin.dispatch('nginx-reload', '', self.uid)
            check.assert_called_once_with()
        self.assertEqual(self.calls, [[admin.SYSTEMCTL, 'reload', 'nginx.service']])


class BoundaryTests(unittest.TestCase):
    def test_root_subprocess_allowlist_fixed_environment_and_no_shell(self):
        with patch.object(admin, 'trusted_path'), patch.object(admin.subprocess, 'run') as run:
            run.return_value = subprocess.CompletedProcess([], 0, stdout='ActiveState=active\n')
            admin.run([admin.SYSTEMCTL, '--no-pager', 'show', admin.CLOUD], output=True)
            kwargs = run.call_args.kwargs
            self.assertIs(kwargs['shell'], False)
            self.assertEqual(kwargs['env'], admin.CLEAN_ENV)
            self.assertEqual(kwargs['cwd'], '/')
            self.assertNotIn('LD_PRELOAD', kwargs['env'])
            self.assertNotIn('PYTHONPATH', kwargs['env'])
            for executable in ('/bin/sh', '/usr/bin/python3', admin.NODE, '/tmp/script'):
                with self.assertRaisesRegex(admin.AdminError, 'EXECUTABLE_DENIED'):
                    admin.run([executable])
            self.assertEqual(run.call_count, 1)

    def test_root_path_ownership_mode_and_symlinks(self):
        def info(mode, uid):
            return os.stat_result((mode, 1, 1, 1, uid, 0, 0, 0, 0, 0))
        for attributes in (info(stat.S_IFREG | 0o644, 501), info(stat.S_IFREG | 0o666, 0), info(stat.S_IFLNK | 0o777, 0)):
            with patch.object(Path, 'lstat', return_value=attributes), self.assertRaises(admin.AdminError):
                admin.trusted_path(Path('/fixed/helper'))
        with patch.object(Path, 'lstat', return_value=info(stat.S_IFDIR | 0o755, 0)):
            admin.trusted_path(Path('/fixed/helper'))

    def test_real_current_boundary_rejects_foreign_links_and_nonroot_owner(self):
        with tempfile.TemporaryDirectory(prefix='olume-admin-current-') as directory:
            root = Path(directory)
            current = root / 'current'
            current.symlink_to('/tmp/outside')
            original = Path.lstat
            def root_link(filename):
                values = list(original(filename))
                if filename == current:
                    values[4] = 0
                return os.stat_result(values)
            with patch.object(admin, 'ROOT', root), patch.object(admin, 'RELEASES', root / 'releases'), patch.object(admin, 'trusted_path'):
                with patch.object(Path, 'lstat', root_link), self.assertRaisesRegex(admin.AdminError, 'CURRENT_NOT_APPROVED'):
                    admin.current_release()
                current.unlink()
                current.symlink_to(root / 'releases/valid')
                with patch.object(Path, 'lstat', root_link):
                    self.assertEqual(admin.current_release(), 'valid')
                with self.assertRaisesRegex(admin.AdminError, 'CURRENT_NOT_APPROVED'):
                    admin.current_release()

    def test_invalid_cli_does_not_leak_argument(self):
        result = subprocess.run(['python3', '-I', str(SCRIPT), 'activate-cloud', 'SYNTHETIC_SECRET;id'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertEqual(json.loads(result.stderr), {'status': 'error', 'code': 'INVALID_COMMAND'})

    def test_sudoers_syntax_and_no_generic_root_rule(self):
        filename = SCRIPT.with_name('olume-admin.sudoers.example')
        content = filename.read_text()
        self.assertNotIn('NOPASSWD: ALL', content)
        self.assertIn('NOSETENV:', content)
        self.assertIn('^activate-cloud [A-Za-z0-9][A-Za-z0-9._-]{0,95}$', content)
        visudo = shutil.which('visudo') or '/usr/sbin/visudo'
        result = subprocess.run([visudo, '-c', '-f', str(filename)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_real_release_builder_contract(self):
        repository = SCRIPT.parents[2]
        node = shutil.which('node')
        self.assertIsNotNone(node)
        with tempfile.TemporaryDirectory(prefix='olume-admin-artifact-') as directory:
            root = Path(directory).resolve()
            releases = root / 'releases'
            releases.mkdir()
            release = releases / 'built'
            result = subprocess.run([node, 'scripts/build-release.mjs', str(release)], cwd=repository,
                                    capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            # 本地候选为 dirty，仅此合成副本改元数据以检查真实 bundle 的文件/散列合同。
            filename = release / 'release.json'
            manifest = json.loads(filename.read_text())
            manifest['sourceDirty'] = False
            filename.write_text(json.dumps(manifest))
            with patch.object(admin, 'ROOT', root), patch.object(admin, 'RELEASES', releases), patch.object(admin, 'trusted_path'):
                checked = admin.check_release('built', os.getuid())
            self.assertEqual(checked['version'], manifest['version'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
