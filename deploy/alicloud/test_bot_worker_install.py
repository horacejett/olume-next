import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


HERE = Path(__file__).parent


def load(name, file):
    loader = importlib.machinery.SourceFileLoader(name, str(HERE / file))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


prepare = load('prepare_bot_worker', 'prepare-bot-worker-install.py')
prepare_model = load('prepare_model_gateway', 'prepare-model-worker-install.py')
install = load('install_bot_worker', 'install-bot-worker.py.template')
guard = load('start_bot_worker', 'start-bot-worker.py')
sqlite_transition = load('install_bot_sqlite', 'install-bot-sqlite.py.template')
sqlite_release = load('switch_bot_sqlite_release', 'switch-bot-sqlite-release.py.template')


class SqliteTransitionTest(unittest.TestCase):
    def test_resume_between_directory_renames_preserves_original_and_latest_rollback(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            data = base / 'active'
            work = base / 'work'
            archive = base / 'archive'
            data.mkdir()
            work.mkdir()
            (data / 'state').write_text('old only')
            (work / 'state').write_text('latest write')

            def interruption(_directory):
                raise OSError('injected interruption immediately after archive rename')

            with patch.object(sqlite_transition, 'DATA', data):
                with self.assertRaises(OSError):
                    sqlite_transition.promote(SimpleNamespace(fsync_directory=interruption), archive, work)
                self.assertFalse(data.exists())
                sqlite_transition.promote(SimpleNamespace(fsync_directory=lambda _: None), archive, work)
                sqlite_transition.promote(SimpleNamespace(fsync_directory=lambda _: None), archive, work)
            self.assertEqual((data / 'state').read_text(), 'latest write')
            self.assertEqual((archive / 'state').read_text(), 'old only')
            self.assertFalse(work.exists())


class SqliteVersionSwitchTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.old = self.root / 'old'
        self.new = self.root / 'new'
        self.old.mkdir()
        self.new.mkdir()
        self.current = self.root / 'current'
        self.current.symlink_to(self.old)
        self.record = self.root / 'journal'
        self.data = self.root / 'same-sqlite'
        self.data.write_bytes(b'original data')
        self.active = True
        self.reject_start = False
        self.interrupt = False
        self.events = []
        patches = patch.multiple(sqlite_release, CURRENT=self.current, RECORD=self.record,
                                 read_current=self.current.resolve,
                                 root_file=lambda filename, _limit: filename.read_bytes())
        patches.start()
        self.addCleanup(patches.stop)
        self.ops = SimpleNamespace(service=self.service, stop=self.stop, atomic=self.atomic,
                                   command=self.command, identities=lambda: ('olume', 'olume-bot'),
                                   fsync_directory=lambda _: None, bot_health=lambda: self.events.append('health'))
        self.sqlite = SimpleNamespace(DATA=self.data,
                                      check_layout=lambda data, *_: self.assertEqual(data, self.data),
                                      start=lambda _: self.start())

    def service(self, unit):
        self.assertEqual(unit, sqlite_release.BOT)
        return {'User': 'olume-bot', 'DropInPaths': '',
                'ActiveState': 'active' if self.active else 'inactive'}

    def atomic(self, file, value, _mode):
        file.write_bytes(value)

    def stop(self, unit, user):
        self.assertEqual((unit, user), (sqlite_release.BOT, 'olume-bot'))
        self.events.append('stop')
        self.active = False

    def command(self, args, timeout):
        self.assertEqual(args[:4], ['/usr/sbin/runuser', '-u', 'olume-bot', '--'])
        self.assertEqual(args[-2:], ['check', str(self.data)])
        self.assertEqual(timeout, 90)
        self.assertFalse(self.active)
        self.events.append(Path(args[-3]).parent.name)
        return b'{ "status": "ok", "operation": "check" }'

    def start(self):
        selected = self.current.resolve()
        self.events.append('start:' + selected.name)
        if self.interrupt and selected == self.new:
            raise KeyboardInterrupt()
        if self.reject_start and selected == self.new:
            self.data.write_bytes(b'new write before unhealthy')
            raise ValueError('BOT_NOT_READY')
        self.active = True

    def apply(self):
        sqlite_release.switch('apply', self.old, self.new, self.ops, self.sqlite)

    def test_only_bot_stops_and_old_reads_new_data_after_explicit_rollback(self):
        self.apply()
        self.assertEqual(self.current.resolve(), self.new)
        self.assertEqual(self.events, ['health', 'stop', 'old', 'new', 'start:new'])
        self.data.write_bytes(b'new committed data')
        sqlite_release.switch('rollback', self.new, self.old, self.ops, self.sqlite)
        self.assertEqual(self.current.resolve(), self.old)
        self.assertEqual(self.data.read_bytes(), b'new committed data')
        self.assertEqual(json.loads(self.record.read_bytes()), {'action': 'rollback', 'phase': 'done'})

    def test_candidate_readiness_failure_recovers_current_data_on_old_worker(self):
        self.reject_start = True
        with self.assertRaisesRegex(ValueError, 'BOT_NOT_READY'):
            self.apply()
        self.assertTrue(self.active)
        self.assertEqual(self.current.resolve(), self.old)
        self.assertEqual(self.data.read_bytes(), b'new write before unhealthy')
        self.assertEqual(json.loads(self.record.read_bytes())['phase'], 'recovered')

    def test_retries_same_operation_after_interruption_and_rejects_opposite(self):
        self.interrupt = True
        with self.assertRaises(KeyboardInterrupt):
            self.apply()
        self.assertFalse(self.active)
        self.assertEqual(self.current.resolve(), self.new)
        with self.assertRaisesRegex(ValueError, 'ANOTHER_SWITCH_PENDING'):
            sqlite_release.switch('rollback', self.new, self.old, self.ops, self.sqlite)
        self.interrupt = False
        self.apply()
        self.assertTrue(self.active)
        self.assertEqual(json.loads(self.record.read_bytes())['phase'], 'done')

    def test_inactive_source_is_not_started_without_a_pending_operation(self):
        self.active = False
        with self.assertRaisesRegex(ValueError, 'SOURCE_BOT_NOT_READY'):
            self.apply()
        self.assertEqual(self.events, [])


class PrepareTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.screen = self.root / 'nginx.conf'
        self.original = prepare_model.nginx_candidate((HERE / 'nginx-skillhub-cloud.conf').read_text())
        self.screen.write_text(self.original)
        self.unit = self.root / 'cloud.service'
        self.unit.write_bytes((HERE / 'olume-cloud.service').read_bytes().replace(
            b'[Service]\n', b'[Service]\nEnvironmentFile=/etc/olume-cloud/model-bridge.env\n'))
        self.old_manifest = self.root / 'old.json'
        self.old_manifest.write_text(json.dumps(self.manifest('0.1.46', 'a', {})))
        self.package = self.root / 'package'
        entries = {'bot-worker.mjs': f'import "./{prepare.WORKER_ENTRY}";\n'.encode(),
                   prepare.WORKER_ENTRY: b'// worker bundle\n', 'LICENSE': b'license', 'NOTICE': b'notice',
                   'licenses/ws/LICENSE': b'ws-license'}
        for name, data in entries.items():
            file = self.package / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
        self.package.joinpath('release.json').write_text(json.dumps(self.manifest('0.1.47', 'b',
            {name: prepare.digest(data) for name, data in entries.items()})))

    @staticmethod
    def manifest(version, letter, files):
        return {'name': 'olume-cloud', 'nodeMajor': 22, 'version': version, 'sourceCommit': letter * 40,
                'sourceDirty': False, 'files': files}

    def build(self, name='0.1.46-aaaaaaaa'):
        return prepare.build_candidate(self.package, name, self.old_manifest, self.screen, self.unit, self.root / 'stage')

    def test_sqlite_transition_pins_old_helper_and_both_migration_entries(self):
        self.build()
        manifest_path = self.package / 'release.json'
        entries = json.loads(manifest_path.read_bytes())['files']
        for name in ('bot-storage.mjs', 'apps/account-service/src/bot-storage-cli.mjs'):
            raw = name.encode()
            (self.package / name).write_bytes(raw)
            entries[name] = prepare.digest(raw)
        manifest_path.write_text(json.dumps(self.manifest('0.1.49', 'c', entries)))
        result = prepare.build_sqlite_transition(self.package, self.root / 'stage', self.root / 'sqlite')
        manifest = json.loads((self.root / 'sqlite' / 'artifact.json').read_bytes())
        self.assertEqual(result['release'], '0.1.49-ccccccccc')
        self.assertEqual(manifest['previous'], '0.1.47-bbbbbbbbb')
        self.assertEqual(manifest['previousInstaller'], prepare.digest((self.root / 'stage' / 'install-bot-worker.py').read_bytes()))
        for name in ('bot-storage.mjs', 'apps/account-service/src/bot-storage-cli.mjs'):
            self.assertEqual(manifest['files']['worker/' + name], entries[name])
        manifest_path.write_text(json.dumps(self.manifest('0.1.49', 'd', entries)))
        switched = prepare.build_sqlite_release(self.package, self.root / 'sqlite', self.root / 'sqlite-release')
        switch_manifest = json.loads((self.root / 'sqlite-release' / 'artifact.json').read_bytes())
        self.assertEqual(switched['release'], '0.1.49-ddddddddd')
        self.assertEqual(switch_manifest['previous'], '0.1.49-ccccccccc')
        self.assertEqual(switch_manifest['previousManifest'],
                         prepare.digest((self.root / 'sqlite' / 'artifact.json').read_bytes()))
        self.assertEqual(set(switch_manifest['files']), set(manifest['files']))
        manifest_path.write_text(json.dumps(self.manifest('0.1.49', 'e', entries)))
        prepare.build_sqlite_release(self.package, self.root / 'sqlite-release', self.root / 'next-release')
        next_manifest = json.loads((self.root / 'next-release' / 'artifact.json').read_bytes())
        self.assertEqual(next_manifest['previous'], switched['release'])
        self.assertEqual(next_manifest['previousType'], 'release')
        self.assertEqual(next_manifest['sqliteBaseline'], switch_manifest['sqliteBaseline'])
        (self.package / 'bot-storage.mjs').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'RELEASE_DIGEST_MISMATCH'):
            prepare.build_sqlite_transition(self.package, self.root / 'stage', self.root / 'rejected')

    def test_candidate_pins_old_and_new_and_preserves_other_services(self):
        result = self.build()
        stage = self.root / 'stage'
        deployed = (stage / 'nginx.bot.conf').read_text()
        blocked = (stage / 'nginx.blocked.conf').read_text()
        plan = json.loads((stage / 'artifact.json').read_bytes())
        self.assertEqual(result['release'], '0.1.47-bbbbbbbbb')
        self.assertEqual(plan['oldRelease'], '0.1.46-aaaaaaaa')
        self.assertEqual(plan['oldManifest'], prepare.digest(self.old_manifest.read_bytes()))
        for name, expected in plan['files'].items():
            self.assertEqual(prepare.digest((stage / name).read_bytes()), expected)
        for route in prepare.ROUTES:
            self.assertIn(f'location {route} {{\n        proxy_pass http://127.0.0.1:8793;', deployed)
            self.assertIn(f'location {route} {{\n        return 503;', blocked)
        self.assertIn('location = /v1 {\n        proxy_pass http://127.0.0.1:8787;', deployed)
        self.assertIn('proxy_set_header Upgrade $http_upgrade;', deployed)
        self.assertEqual(deployed.count('proxy_pass http://127.0.0.1:8790'), self.original.count('proxy_pass http://127.0.0.1:8790'))
        self.assertIn('location ^~ /api/device-link/relay/blob/', deployed)
        self.assertIn('EnvironmentFile=/etc/olume-cloud/model-bridge.env', (stage / 'account.bot.service').read_text())
        self.assertIn('EnvironmentFile=/etc/olume-cloud/bot-bridge.env', (stage / 'account.bot.service').read_text())

    def test_rejects_conflicting_bot_location_and_unrecognized_prior_version(self):
        self.screen.write_text(self.original.replace('    location / {', '    location = /v1 { return 200; }\n    location / {', 1))
        with self.assertRaisesRegex(ValueError, 'NGINX_BOT_ROUTE_CONFLICT'):
            self.build()
        with self.assertRaisesRegex(ValueError, 'RELEASE_ID_MISMATCH'):
            self.build('0.1.46-ffffffff')
        self.assertFalse((self.root / 'stage').exists())

    def test_rejects_bundle_tampering_and_symlink(self):
        path = self.package / prepare.WORKER_ENTRY
        path.write_text('other bytes')
        with self.assertRaisesRegex(ValueError, 'RELEASE_DIGEST_MISMATCH'):
            self.build()
        path.unlink()
        path.symlink_to(self.package / 'LICENSE')
        with self.assertRaisesRegex(ValueError, 'RELEASE_SYMLINK'):
            self.build()


class TransferAndRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.embedded = self.root / 'old' / 'companions'
        self.isolated = self.root / 'new' / 'companions'
        self.embedded.joinpath('objects').mkdir(mode=0o700, parents=True)
        self.embedded.chmod(0o700)
        self.isolated.parent.mkdir()
        self.embedded.joinpath('state.json').write_bytes(b'old')
        self.embedded.joinpath('state.json').chmod(0o600)
        self.account = self.bot = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())
        for name, path in (('EMBEDDED', self.embedded), ('ISOLATED', self.isolated)):
            mock = patch.object(install, name, path)
            mock.start()
            self.addCleanup(mock.stop)

    def test_same_inode_and_new_bytes_survive_rollback(self):
        old = (self.embedded / 'state.json').stat().st_ino
        install.transfer(self.isolated, self.account, self.bot)
        self.assertFalse(self.embedded.exists())
        self.assertEqual((self.isolated / 'state.json').stat().st_ino, old)
        (self.isolated / 'state.json').write_bytes(b'committed after cutover')
        install.transfer(self.embedded, self.account, self.bot)
        self.assertFalse(self.isolated.exists())
        self.assertEqual((self.embedded / 'state.json').stat().st_ino, old)
        self.assertEqual((self.embedded / 'state.json').read_bytes(), b'committed after cutover')

    def test_two_copies_and_linked_members_fail_without_moving_data(self):
        self.isolated.mkdir()
        with self.assertRaisesRegex(ValueError, 'BOT_DATA_NOT_SINGLE_COPY'):
            install.transfer(self.isolated, self.account, self.bot)
        self.isolated.rmdir()
        (self.embedded / 'linked').symlink_to(self.embedded / 'state.json')
        with self.assertRaisesRegex(ValueError, 'BOT_DATA_OBJECT_UNTRUSTED'):
            install.transfer(self.isolated, self.account, self.bot)
        self.assertTrue(self.embedded.is_dir())

    def write_lock(self, path, content):
        path.write_bytes(content)
        path.chmod(0o600)

    def test_recovers_both_dead_locks_without_touching_data_or_live_writer(self):
        first = self.embedded / '.writer.lock'
        second = self.embedded / 'objects/.writer.lock'
        # PID is collected before the process exits so the test checks a real reaped writer.
        with subprocess.Popen([sys.executable, '-c', 'pass']) as child:
            child.wait(timeout=5)
        self.write_lock(first, str(child.pid).encode())
        self.write_lock(second, str(os.getpid()).encode() + b'\n')
        with self.assertRaisesRegex(RuntimeError, 'BOT_WRITER_ACTIVE'):
            guard.clear_dead_locks(self.embedded, os.getuid())
        self.assertTrue(first.exists())
        self.write_lock(second, str(child.pid).encode() + b'\n')
        self.assertEqual(guard.clear_dead_locks(self.embedded, os.getuid()), 2)
        self.assertFalse(first.exists())
        self.assertFalse(second.exists())
        self.assertEqual((self.embedded / 'state.json').read_bytes(), b'old')

    def test_process_lock_survives_exec_and_releases_on_crash(self):
        runtime = self.root / 'runtime'
        runtime.mkdir(mode=0o700)
        code = ('import fcntl, os, sys; fd=os.open(sys.argv[1], os.O_RDWR|os.O_CREAT,0o600); '
                'fcntl.flock(fd, fcntl.LOCK_EX|fcntl.LOCK_NB); os.set_inheritable(fd,True); '
                'os.execv(sys.executable,[sys.executable,"-c","import time; print(1,flush=True); time.sleep(15)"])')
        with subprocess.Popen([sys.executable, '-c', code, str(runtime / 'process.lock')], stdout=subprocess.PIPE) as child:
            try:
                self.assertEqual(child.stdout.readline(), b'1\n')
                with self.assertRaises(BlockingIOError):
                    guard.process_lock(runtime, os.getuid())
            finally:
                child.kill()
                child.wait(timeout=5)
        os.close(guard.process_lock(runtime, os.getuid()))


class RolloutOrderTest(unittest.TestCase):
    def test_legacy_lifecycle_refuses_either_sqlite_store_before_touching_the_edge(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            embedded, isolated = root / 'embedded', root / 'isolated'
            with patch.object(install, 'EMBEDDED', embedded), patch.object(install, 'ISOLATED', isolated), \
                    patch.object(install, 'edge') as edge, patch.object(install, 'ctl') as ctl:
                for storage in (embedded, isolated):
                    for file in ('state.sqlite', 'objects/state.sqlite', 'objects/state.sqlite-journal'):
                        target = storage / file
                        target.parent.mkdir(parents=True, exist_ok=True)
                        target.symlink_to(root / 'missing')
                        for operation in (install.install, install.rollback, install.backup):
                            with self.subTest(storage=storage.name, file=file, operation=operation.__name__):
                                with self.assertRaisesRegex(ValueError, 'BOT_SQLITE_REQUIRES_PINNED_LIFECYCLE'):
                                    operation(root, {})
                        target.unlink()
                edge.assert_not_called()
                ctl.assert_not_called()

    def test_edge_probes_wait_for_reloaded_workers_to_replace_blocked_routes(self):
        with patch.object(install, 'command', side_effect=[b'200', b'200', b'503',
                                                           b'200', b'200', b'401', b'200']) as command, \
                patch.object(install.time, 'sleep') as pause:
            install.public_health()
        self.assertEqual(command.call_count, 7)
        pause.assert_called_once_with(0.1)

    def test_stopped_service_requires_explicit_empty_systemd_properties(self):
        properties = (b'User=olume\nMainPID=0\nControlPID=0\nActiveState=inactive\n'
                      b'Job=0\nDropInPaths=\n')
        with patch.object(install, 'ctl', return_value=properties) as ctl:
            install.stopped(install.CLOUD_UNIT, 'olume')
        self.assertEqual(ctl.call_args.args[:2], ('show', '--all'))
        with patch.object(install, 'ctl', return_value=properties.replace(b'DropInPaths=\n', b'')):
            with self.assertRaisesRegex(ValueError, 'SERVICE_NOT_STOPPED'):
                install.stopped(install.CLOUD_UNIT, 'olume')

    def test_administrative_start_resets_rate_limit_only_after_stopped_writer_checks(self):
        for state in ('active', 'inactive', 'failed', 'activating'):
            with self.subTest(state=state):
                calls = []
                service = {'User': 'olume-bot', 'MainPID': '0', 'ControlPID': '0',
                           'ActiveState': state, 'Job': '', 'DropInPaths': ''}
                with patch.object(install, 'service', return_value=service), \
                        patch.object(install, 'ctl', side_effect=lambda *args: calls.append(args)), \
                        patch.object(install, 'account_health', side_effect=lambda: calls.append(('account ready',))), \
                        patch.object(install, 'no_writer', side_effect=lambda user: calls.append(('no writer', user))), \
                        patch.object(install, 'reset_bot_start_limit', side_effect=lambda: calls.append(('reset-failed',))), \
                        patch.object(install, 'bot_health', side_effect=lambda: calls.append(('bot ready',))):
                    if state == 'activating':
                        with self.assertRaisesRegex(ValueError, 'SERVICE_NOT_STOPPED'):
                            install.start_external()
                    else:
                        install.start_external()
                expected = [('start', install.CLOUD_UNIT), ('account ready',)]
                if state in ('inactive', 'failed'):
                    expected += [('no writer', 'olume-bot'), ('reset-failed',)]
                if state != 'activating':
                    expected += [('start', install.BOT_UNIT), ('bot ready',)]
                self.assertEqual(calls, expected)

    def test_reset_allows_only_exact_unloaded_unit_response(self):
        unloaded = b'Failed to reset failed state of unit olume-bot.service: Unit olume-bot.service not loaded.\n'
        for code, error in ((0, b''), (1, unloaded), (1, b'Access denied\n'), (2, unloaded),
                            (1, unloaded.replace(b'olume-bot', b'olume-cloud'))):
            with self.subTest(code=code, error=error), \
                    patch.object(install.subprocess, 'run', return_value=SimpleNamespace(returncode=code, stderr=error)) as run:
                if code == 0 or (code == 1 and error == unloaded):
                    install.reset_bot_start_limit()
                else:
                    with self.assertRaisesRegex(ValueError, 'BOT_START_LIMIT_RESET_FAILED'):
                        install.reset_bot_start_limit()
                self.assertEqual(run.call_args.args[0], ['/usr/bin/systemctl', 'reset-failed', install.BOT_UNIT])
                self.assertEqual(run.call_args.kwargs['env']['LC_ALL'], 'C')

    def test_rollback_blocks_writes_stops_both_then_returns_latest_data(self):
        steps = []
        stage = Path('/verified-stage')
        plan = {}
        baseline = Path('/verified-account')
        with patch.object(install, 'installed_preflight', return_value=(baseline, Path('/candidate'))), \
                patch.object(install, 'require_legacy_storage'), \
                patch.object(install, 'identities', return_value=(SimpleNamespace(pw_uid=1), SimpleNamespace(pw_uid=2))), \
                patch.object(install, 'edge', side_effect=lambda _s, name, _p: steps.append(name)), \
                patch.object(install, 'stop', side_effect=lambda unit, _user: steps.append('stop:' + unit)), \
                patch.object(install, 'archive_dead_bot_locks', side_effect=lambda *_: steps.append('archive')), \
                patch.object(install, 'transfer', side_effect=lambda target, *_: steps.append(('transfer', target))), \
                patch.object(install, 'atomic'), patch.object(install, 'regular', return_value=b'old unit'), \
                patch.object(install, 'point_at', side_effect=lambda path: steps.append(('current', path))), \
                patch.object(install, 'ctl', side_effect=lambda *args: steps.append(args)), \
                patch.object(install, 'account_health', side_effect=lambda: steps.append('account ready')), \
                patch.object(install, 'status'), patch.object(install, 'public_health'), patch('builtins.print'):
            install.rollback(stage, plan)
        self.assertEqual(steps, ['blocked', 'stop:olume-bot.service', 'stop:olume-cloud.service', 'archive',
                                ('transfer', install.EMBEDDED), ('current', baseline), ('daemon-reload',),
                                ('start', 'olume-cloud.service'), 'account ready', 'original',
                                ('disable', 'olume-bot.service')])

    def test_readiness_requires_authenticated_bridge_probe(self):
        calls = []
        with patch.object(install, 'status', side_effect=lambda *args: calls.append(args)):
            install.bot_health()
        self.assertIn(('http://127.0.0.1:8793/readyz', 200), calls)

    def test_verified_backup_reads_latest_tree_and_restarts_isolation(self):
        steps = []
        candidate = Path('/verified-candidate')
        current = Path('/verified-stage')
        plan = {'files': {'nginx.bot.conf': install.digest(b'bot live')}}
        with patch.object(install, 'installed_preflight', return_value=(Path('/original'), candidate)), \
                patch.object(install, 'require_legacy_storage'), \
                patch.object(install, 'current_path', return_value=candidate), \
                patch.object(install, 'regular', return_value=b'bot live'), \
                patch.object(install, 'identities', return_value=(SimpleNamespace(pw_uid=1), SimpleNamespace(pw_uid=2))), \
                patch.object(install, 'edge', side_effect=lambda _s, name, _p, **_kw: steps.append(name)), \
                patch.object(install, 'stop', side_effect=lambda unit, _user: steps.append('stop:' + unit)), \
                patch.object(install, 'archive_dead_bot_locks'), \
                patch.object(install, 'transfer', side_effect=lambda target, *_: steps.append(target)), \
                patch.object(install, 'cold_backup', side_effect=RuntimeError('test backup interrupted')), \
                patch.object(install, 'start_external', side_effect=lambda: steps.append('external ready')), \
                patch.object(install, 'public_health'):
            with self.assertRaisesRegex(RuntimeError, 'test backup interrupted'):
                install.backup(current, plan)
        self.assertEqual(steps, ['blocked', 'stop:olume-bot.service', 'stop:olume-cloud.service',
                                install.EMBEDDED, install.ISOLATED, 'external ready', 'bot'])


if __name__ == '__main__':
    unittest.main()
