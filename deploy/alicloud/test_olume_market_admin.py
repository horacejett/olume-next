"""市场委派 BDD：主机身份模拟；文件、进程、限额和已构建 CLI 协议真实执行。"""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import select
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('olume-market-admin.py')
spec = importlib.util.spec_from_file_location('olume_market_admin', SCRIPT)
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)
PLUGIN = 'c' + 'a' * 24
RELEASE = '12345678-1234-4234-8234-123456789abc'
ACCOUNT = '22345678-1234-4234-8234-123456789abc'
REVISION = {'releaseId': RELEASE, 'sha256': 'a' * 64, 'displayUpdatedAt': '2026-11-03T00:00:00.000Z'}
CLI = os.environ.get('OLUME_MARKET_TEST_CLI')
SERVER = os.environ.get('OLUME_MARKET_TEST_SERVER')
NODE = os.environ.get('OLUME_MARKET_TEST_NODE')


def payload(command):
    if command == 'pending': return {'limit': 2}
    if command == 'inspect': return {'pluginId': PLUGIN, 'releaseId': RELEASE}
    if command in ('grant-submit', 'revoke-submit'): return {'pluginId': PLUGIN, 'accountId': ACCOUNT}
    value = {'pluginId': PLUGIN, 'reason': '合成审核说明'}
    if command != 'unlist': value['releaseId'] = RELEASE
    if command in ('approve', 'reject', 'revoke'): value['expectedRelease'] = REVISION
    return value


def pipe_input(value):
    raw = json.dumps(value, ensure_ascii=False).encode() if not isinstance(value, bytes) else value
    reader, writer = os.pipe()
    os.write(writer, raw)
    os.close(writer)
    return os.fdopen(reader, 'rb')


class ProtocolTests(unittest.TestCase):
    def test_nine_commands_map_to_six_strict_protocol_actions(self):
        expected = {'pending': 'pending', 'inspect': 'inspect', 'approve': 'review', 'reject': 'review',
                    'list': 'listing', 'unlist': 'listing', 'revoke': 'revoke', 'grant-submit': 'submit-permission', 'revoke-submit': 'submit-permission'}
        for command, action in expected.items():
            request = admin.parse_input(command, json.dumps(payload(command)).encode())
            self.assertEqual(request['action'], action)
            if command in admin.WRITE_COMMANDS: self.assertEqual(request['actor'], 'olume-admin')
            else: self.assertNotIn('actor', request)
        self.assertIsNone(admin.parse_input('unlist', json.dumps(payload('unlist')).encode())['releaseId'])
        self.assertFalse(admin.parse_input('revoke-submit', json.dumps(payload('revoke-submit')).encode())['allowed'])

    def test_reject_paths_actor_overrides_extra_keys_and_duplicate_json(self):
        for field in ('actor', 'action', 'dataDir', 'commandFile', 'script', 'socketPath', 'ownerId'):
            value = {**payload('inspect'), field: '/SYNTHETIC_SECRET'}
            with self.assertRaises(admin.MarketAdminError): admin.parse_input('inspect', json.dumps(value).encode())
        for raw in (b'{"limit":1,"limit":2}', b'{"limit":NaN}', b'{"limit":true}', b'{"limit":0}', b'{"limit":11}', b'[]', b'null'):
            with self.assertRaises(admin.MarketAdminError): admin.parse_input('pending', raw)
        with self.assertRaises(admin.MarketAdminError): admin.parse_input('restore', b'{}')

    def test_only_listing_accepts_the_public_category_vocabulary(self):
        for category in admin.MARKET_CATEGORIES:
            value = {**payload('list'), 'marketCategory': category}
            request = admin.parse_input('list', json.dumps(value).encode())
            self.assertEqual(request['marketCategory'], category)
        for category in ('all', 'CREATIVE', 'unknown', None, []):
            with self.assertRaisesRegex(admin.MarketAdminError, 'INVALID_MARKET_CATEGORY'):
                admin.parse_input('list', json.dumps({**payload('list'), 'marketCategory': category}).encode())
        for command in ('pending', 'inspect', 'approve', 'unlist'):
            with self.assertRaisesRegex(admin.MarketAdminError, 'INVALID_MARKET_INPUT'):
                admin.parse_input(command, json.dumps({**payload(command), 'marketCategory': 'creative'}).encode())

    def test_exact_revision_and_valid_utc_timestamp_required(self):
        for change in ({'releaseId': ACCOUNT}, {'sha256': 'x' * 64}, {'displayUpdatedAt': '2026-02-31T00:00:00.000Z'}, {'extra': 'x'}):
            value = {**payload('approve'), 'expectedRelease': {**REVISION, **change}}
            with self.assertRaises(admin.MarketAdminError): admin.parse_input('approve', json.dumps(value).encode())
        for command in ('reject', 'unlist', 'revoke'):
            for reason in (None, '', '   ', 'x' * 10001):
                with self.assertRaises(admin.MarketAdminError): admin.parse_input(command, json.dumps({**payload(command), 'reason': reason}).encode())

    def test_account_uuid_cannot_be_replaced_with_membership_or_path(self):
        for value in ('membership-alice', '/etc/passwd', ACCOUNT + '/x', True, 42):
            with self.assertRaises(admin.MarketAdminError): admin.parse_input('grant-submit', json.dumps({'pluginId': PLUGIN, 'accountId': value}).encode())

    def test_write_results_only_return_verified_summary(self):
        request = admin.parse_input('approve', json.dumps(payload('approve')).encode())
        result = {'releaseId': RELEASE, 'revision': REVISION, 'reviewStatus': 'approved', 'unexpected': 'SYNTHETIC_SECRET'}
        self.assertEqual(admin.safe_result(json.dumps(result).encode(), 'approve', request), {'command': 'approve', 'status': 'ok', 'pluginId': PLUGIN})
        for change in ({'releaseId': ACCOUNT}, {'reviewStatus': 'pending'}, {'revision': {**REVISION, 'sha256': 'b' * 64}}):
            with self.assertRaises(admin.MarketAdminError): admin.safe_result(json.dumps({**result, **change}).encode(), 'approve', request)
        with self.assertRaises(admin.MarketAdminError): admin.safe_result(b'{"unexpected":"SYNTHETIC_SECRET"}', 'list', payload('list'))

    def test_review_inspection_accepts_only_current_and_legacy_package_paths(self):
        package = admin.DATA / 'objects' / RELEASE
        inspection = {
            'pluginId': PLUGIN, 'releaseId': RELEASE, 'revision': REVISION,
            'submittedAt': REVISION['displayUpdatedAt'], 'subject': {
                'authority': 'https://auth.synthetic.invalid',
                'membershipId': 'SYNTHETIC_MEMBERSHIP',
            }, 'accountId': ACCOUNT, 'source': 'manual',
            'manifest': {'id': 'synthetic-plugin'}, 'displayAuthorSnapshot': '合成作者',
            'reviewStatus': 'pending', 'reason': None, 'sha256': REVISION['sha256'],
            'sizeBytes': 100,
        }
        for suffix in ('.olume', '.cindy'):
            with self.subTest(suffix=suffix):
                admin.safe_inspection({**inspection, 'packageFile': str(package.with_suffix(suffix))})
        for invalid in (
            package.with_suffix('.zip'),
            package.with_name('invalid.olume'),
            admin.DATA / package.with_suffix('.olume').name,
        ):
            with self.subTest(filename=invalid):
                with self.assertRaisesRegex(admin.MarketAdminError, 'INVALID_MARKET_RESULT'):
                    admin.safe_inspection({**inspection, 'packageFile': str(invalid)})

    def test_actual_cli_extra_argv_fails_without_echoing_input(self):
        result = subprocess.run([sys.executable, '-I', str(SCRIPT), 'inspect', 'SYNTHETIC_SECRET'], capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertEqual(json.loads(result.stderr), {'status': 'error', 'code': 'INVALID_COMMAND'})

    def test_sudoers_only_nine_exact_actions_as_service_user(self):
        file = SCRIPT.with_name('olume-market-admin.sudoers.example')
        content = file.read_text()
        self.assertEqual(content.count('/usr/local/libexec/olume-market-admin '), 9)
        for action in admin.COMMANDS: self.assertIn('/usr/local/libexec/olume-market-admin ' + action, content)
        self.assertIn('olume-admin ALL=(olume) NOPASSWD: NOSETENV: NOLOG_INPUT:', content)
        self.assertNotIn('ALL=(root)', content)
        self.assertNotIn('*', content)
        result = subprocess.run(['/usr/sbin/visudo', '-c', '-f', str(file)], capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)


class FilesystemTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='omk-', dir='/tmp')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()

    def test_real_reads_reject_symlink_hardlink_and_writable_file(self):
        file = self.base / 'entry'; file.write_bytes(b'safe'); file.chmod(0o600)
        # 父目录是合成 /tmp；本项只隔离验证 open/fstat，不模拟真实可信部署父目录。
        with patch.object(admin, 'trusted_path'):
            self.assertEqual(admin.read_checked(file, (os.getuid(),), 100), b'safe')
            link = self.base / 'link'; link.symlink_to(file)
            with self.assertRaises(OSError): admin.read_checked(link, (os.getuid(),), 100)
            os.link(file, self.base / 'hardlink')
            with self.assertRaises(admin.MarketAdminError): admin.read_checked(file, (os.getuid(),), 100)
            (self.base / 'hardlink').unlink(); file.chmod(0o666)
            with self.assertRaises(admin.MarketAdminError): admin.read_checked(file, (os.getuid(),), 100)

    def test_trusted_ancestor_rejects_owner_special_mode_and_link(self):
        for mode, owner, links in ((stat.S_IFDIR | 0o775, 0, 1), (stat.S_IFDIR | 0o755, 123, 1),
                                   (stat.S_IFLNK | 0o777, 0, 1), (stat.S_IFREG | 0o644, 0, 2), (stat.S_IFREG | 0o4644, 0, 1)):
            with patch.object(Path, 'lstat', return_value=SimpleNamespace(st_mode=mode, st_uid=owner, st_nlink=links)):
                with self.assertRaises(admin.MarketAdminError): admin.trusted_path(Path('/fixed/file'))

    def test_root_approval_pins_manifest_and_installed_cli_not_self_reported_hash(self):
        root = self.base / 'root'; release = root / 'releases' / 'synthetic-25'; release.mkdir(parents=True)
        current = root / 'current'; current.symlink_to(release)
        approval_file = self.base / 'approval.json'; installed = self.base / 'sealed-cli.mjs'
        entry = release / admin.ENTRY; bundle = release / admin.BUNDLE; bundle.parent.mkdir(parents=True)
        entry.write_text('import "./' + admin.BUNDLE + '";\n'); bundle.write_text('// 合成已批准 bundle\n'); installed.write_bytes(bundle.read_bytes())
        # 合成产物使用明确权限，不继承宿主 umask 002 的组写权限。
        for file in (entry, bundle, installed): file.chmod(0o600)
        manifest_file = release / 'release.json'
        def publish_pin():
            manifest = {'name': 'olume-cloud', 'nodeMajor': 22, 'sourceDirty': False, 'sourceCommit': 'a' * 40,
                        'files': {admin.ENTRY: hashlib.sha256(entry.read_bytes()).hexdigest(), admin.BUNDLE: hashlib.sha256(bundle.read_bytes()).hexdigest()}}
            manifest_file.write_text(json.dumps(manifest))
            manifest_file.chmod(0o600)
            approval_file.write_text(json.dumps({'schemaVersion': 1, 'release': release.name, 'sourceCommit': 'a' * 40,
                                                'manifestSha256': hashlib.sha256(manifest_file.read_bytes()).hexdigest()}))
            approval_file.chmod(0o640)
        publish_pin()
        original_lstat = Path.lstat
        original_read = admin.read_checked
        def installed_metadata(file):
            info = original_lstat(file)
            if file in (approval_file, current):
                values = list(info); values[4] = 0; values[5] = os.getgid(); return os.stat_result(values)
            return info
        with patch.multiple(admin, ROOT=root, APPROVAL=approval_file, CLI=installed), patch.object(Path, 'lstat', installed_metadata), patch.object(admin, 'trusted_path'), patch.object(admin, 'read_checked', side_effect=lambda p, owners, maximum: original_read(p, (os.getuid(),), maximum)):
            self.assertEqual(admin.approved_release(os.getuid(), os.getgid()), release)
            manifest_file.write_text(manifest_file.read_text() + ' ')
            with self.assertRaisesRegex(admin.MarketAdminError, 'MANIFEST_DIGEST_MISMATCH'): admin.approved_release(os.getuid(), os.getgid())
            publish_pin(); bundle.write_text('// 管理员可写目录中被替换的代码\n')
            with self.assertRaisesRegex(admin.MarketAdminError, 'CLI_DIGEST_MISMATCH'): admin.approved_release(os.getuid(), os.getgid())
            publish_pin()
            with self.assertRaisesRegex(admin.MarketAdminError, 'INSTALLED_CLI_DIGEST_MISMATCH'): admin.approved_release(os.getuid(), os.getgid())
            installed.write_bytes(bundle.read_bytes()); entry.write_text('import "/arbitrary.mjs";\n'); publish_pin()
            with self.assertRaisesRegex(admin.MarketAdminError, 'INVALID_CLI_ENTRY'): admin.approved_release(os.getuid(), os.getgid())


class HostBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='omk-', dir='/tmp'); self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.data_root = self.root / 'data-root'; self.data = self.data_root / 'data' / 'plugin-market'
        self.data.mkdir(parents=True, mode=0o700)
        for directory in (self.data_root, self.data_root / 'data', self.data):
            directory.chmod(0o700)
        self.socket_path = self.data / 'review.sock'
        self.socket = socket.socket(socket.AF_UNIX); self.socket.bind(str(self.socket_path)); self.socket.listen(1)
        self.addCleanup(self.socket.close); self.socket_path.chmod(0o600)
        self.executable = self.root / 'executable'; self.executable.write_text('#!/bin/sh\nexit 1\n'); self.executable.chmod(0o755)
        self.uid, self.gid = os.getuid(), os.getgid()
        # macOS /private/tmp 会继承 wheel；合成安装须显式使用模拟服务的实际主组。
        for filename in (self.data_root, self.data_root / 'data', self.data, self.socket_path):
            os.chown(filename, -1, self.gid)
        self.release = self.root / 'approved-release'
        patches = [
            patch.multiple(admin, DATA_ROOT=self.data_root, DATA=self.data, WRAPPER=self.executable, NODE=self.executable, SYSTEMCTL=self.executable),
            patch.object(admin, 'trusted_path'), patch.object(admin, 'approved_release', return_value=self.release),
            patch.object(admin, 'require_running'), patch.object(admin.sys, 'platform', 'linux'),
            patch.object(admin.sys, 'flags', SimpleNamespace(isolated=1)),
            patch.object(admin.pwd, 'getpwnam', side_effect=lambda name: SimpleNamespace(pw_uid=self.uid if name == 'olume' else self.uid + 1)),
            patch.object(admin.grp, 'getgrnam', return_value=SimpleNamespace(gr_gid=self.gid)),
            patch.dict(os.environ, {'SUDO_USER': 'olume-admin', 'SUDO_UID': str(self.uid + 1)}, clear=True),
        ]
        for patcher in patches: patcher.start(); self.addCleanup(patcher.stop)

    def test_expected_identity_private_socket_and_fixed_actions_pass_host_checks(self):
        for command in admin.COMMANDS: self.assertEqual(admin.preflight([command]), self.release)

    def test_wrong_uid_platform_sudo_caller_and_environment_fail_closed(self):
        with patch.object(admin.os, 'geteuid', return_value=0):
            with self.assertRaisesRegex(admin.MarketAdminError, 'OLUME_IDENTITY_REQUIRED'): admin.preflight(['pending'])
        with patch.object(admin.sys, 'platform', 'darwin'):
            with self.assertRaisesRegex(admin.MarketAdminError, 'OLUME_IDENTITY_REQUIRED'): admin.preflight(['pending'])
        with patch.dict(os.environ, {'SUDO_USER': 'other'}):
            with self.assertRaisesRegex(admin.MarketAdminError, 'ADMIN_CALLER_REQUIRED'): admin.preflight(['pending'])
        for name in ('NODE_OPTIONS', 'LD_PRELOAD', 'PYTHONPATH', 'OLUME_ACCOUNT_DATA_DIR'):
            with patch.dict(os.environ, {name: 'SYNTHETIC_OVERRIDE'}):
                with self.assertRaisesRegex(admin.MarketAdminError, 'ENV_OVERRIDE_FORBIDDEN'): admin.preflight(['pending'])

    def test_socket_permissions_and_symlinked_data_are_rejected(self):
        self.socket_path.chmod(0o644)
        with self.assertRaisesRegex(admin.MarketAdminError, 'REVIEW_SOCKET_NOT_APPROVED'): admin.preflight(['pending'])
        self.socket_path.chmod(0o600)
        real = self.data.with_name('real-market'); self.data.rename(real); self.data.symlink_to(real)
        with self.assertRaisesRegex(admin.MarketAdminError, 'DATA_DIRECTORY_NOT_APPROVED'): admin.preflight(['pending'])


class RunningServiceTests(unittest.TestCase):
    def test_running_service_must_match_approved_release_node_and_uid(self):
        release = Path('/approved/release')
        raw = b'LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=123\n'
        status = 'Uid:\t1001\t1001\t1001\t1001\nGid:\t1002\t1002\t1002\t1002\n'
        def resolved(filename, **_kwargs): return release if filename.name == 'cwd' else admin.NODE
        with patch.object(admin, 'invoke', return_value=raw), patch.object(Path, 'resolve', resolved), patch.object(Path, 'read_text', return_value=status):
            admin.require_running(release, 1001, 1002)
            with self.assertRaisesRegex(admin.MarketAdminError, 'RUNNING_IDENTITY_MISMATCH'): admin.require_running(release, 1003, 1002)
            with patch.object(Path, 'resolve', return_value=Path('/wrong/release')):
                with self.assertRaisesRegex(admin.MarketAdminError, 'RUNNING_RELEASE_MISMATCH'): admin.require_running(release, 1001, 1002)
        with patch.object(admin, 'invoke', return_value=raw.replace(b'active', b'inactive')):
            with self.assertRaisesRegex(admin.MarketAdminError, 'SERVICE_MUST_BE_RUNNING'): admin.require_running(release, 1001, 1002)


class ProcessTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='omk-', dir='/tmp'); self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        patcher = patch.object(admin, 'DATA_ROOT', self.root); patcher.start(); self.addCleanup(patcher.stop)

    def test_input_uses_regular_private_stdin_and_clean_environment(self):
        script = 'import os,stat,sys,json; print(json.dumps({"payload":sys.stdin.read(),"env":dict(os.environ),"regular":stat.S_ISREG(os.fstat(0).st_mode),"cwd":os.getcwd()}))'
        result = json.loads(admin.invoke([sys.executable, '-I', '-c', script], b'SYNTHETIC'))
        self.assertTrue(result['regular']); self.assertEqual(result['payload'], 'SYNTHETIC'); self.assertEqual(result['cwd'], '/')
        self.assertNotIn('NODE_OPTIONS', result['env']); self.assertNotIn('SUDO_USER', result['env'])
        self.assertEqual(result['env']['PATH'], '/usr/bin:/bin')
        self.assertEqual(list(self.root.iterdir()), [])

    def test_timeout_kills_only_owned_group(self):
        pidfile = self.root / 'pid'
        script = 'import os,time,signal,pathlib; pathlib.Path(' + repr(str(pidfile)) + ').write_text(str(os.getpid())); signal.signal(signal.SIGTERM,signal.SIG_IGN); time.sleep(30)'
        with patch.object(admin, 'TIMEOUT', 0.15):
            with self.assertRaisesRegex(admin.MarketAdminError, 'MARKET_COMMAND_TIMEOUT'): admin.invoke([sys.executable, '-I', '-c', script])
        with self.assertRaises(ProcessLookupError): os.kill(int(pidfile.read_text()), 0)

    def test_huge_or_failed_child_does_not_forward_raw_data(self):
        with patch.object(admin, 'OUTPUT_LIMIT', 16):
            with self.assertRaisesRegex(admin.MarketAdminError, 'INPUT_OR_OUTPUT_TOO_LARGE'):
                admin.invoke([sys.executable, '-I', '-c', 'print("SYNTHETIC_SECRET" * 100)'])
        with self.assertRaisesRegex(admin.MarketAdminError, '^MARKET_COMMAND_FAILED$'):
            admin.invoke([sys.executable, '-I', '-c', 'import sys; print("SYNTHETIC_SECRET"); print("SYNTHETIC_SECRET",file=sys.stderr);sys.exit(7)'])

    def test_input_timeout_and_limit_are_real_pipe_boundaries(self):
        reader, writer = os.pipe()
        try:
            with self.assertRaisesRegex(admin.MarketAdminError, 'MARKET_COMMAND_TIMEOUT'): admin.read_bounded(reader, admin.time.monotonic() + 0.02, 10)
            os.write(writer, b'12345678901'); os.close(writer); writer = None
            with self.assertRaisesRegex(admin.MarketAdminError, 'INPUT_OR_OUTPUT_TOO_LARGE'): admin.read_bounded(reader, admin.time.monotonic() + 1, 10)
        finally:
            os.close(reader)
            if writer is not None: os.close(writer)

    def test_dispatch_never_uses_caller_paths_or_auto_retries_writes(self):
        expected_release = self.root / 'release'
        with patch.object(admin, 'preflight', return_value=expected_release), patch.object(admin, 'invoke', return_value=b'null') as invoke:
            with pipe_input(payload('revoke-submit')) as stream: result = admin.run(['revoke-submit'], stream)
            self.assertEqual(result['status'], 'ok'); self.assertEqual(invoke.call_count, 1)
            args, body = invoke.call_args.args
            self.assertEqual(args, [str(admin.NODE), str(admin.CLI), str(admin.DATA), '/dev/stdin'])
            self.assertEqual(json.loads(body)['ownerId'], ACCOUNT)
        with patch.object(admin, 'preflight', side_effect=[expected_release, self.root / 'other']), patch.object(admin, 'invoke') as invoke:
            with pipe_input(payload('inspect')) as stream:
                with self.assertRaisesRegex(admin.MarketAdminError, 'CURRENT_CHANGED'): admin.run(['inspect'], stream)
            invoke.assert_not_called()

    @unittest.skipUnless(CLI and SERVER and NODE, '需显式指定已构建合成 CLI/server/Node；不自动构建或安装')
    def test_real_cli_and_control_socket_accept_nine_bounded_actions(self):
        directory = self.root / 'market'; directory.mkdir(mode=0o700)
        server = subprocess.Popen([NODE, SERVER, str(directory)], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  env=admin.CLEAN_ENV, close_fds=True, start_new_session=True)
        try:
            self.assertTrue(select.select([server.stdout], [], [], 5)[0]); self.assertTrue(json.loads(server.stdout.readline())['ready'])
            with patch.multiple(admin, NODE=Path(NODE), CLI=Path(CLI), DATA=directory), patch.object(admin, 'preflight', return_value=self.root / 'release'):
                for command in admin.COMMANDS:
                    value = payload(command)
                    if command == 'list': value['marketCategory'] = 'creative'
                    with pipe_input(value) as stream: result = admin.run([command], stream)
                    if command in admin.WRITE_COMMANDS: self.assertEqual(result['status'], 'ok')
                commands = [json.loads(line) for line in (directory / 'commands.jsonl').read_text().splitlines()]
                self.assertEqual(len(commands), 9)
                for value in commands[2:]: self.assertEqual(value['actor'], f'local-uid-{os.getuid()}:olume-admin')
                self.assertEqual(commands[-1]['allowed'], False)
                self.assertEqual(commands[-1]['ownerId'], ACCOUNT)
                listing = next(item for item in commands if item.get('action') == 'listing' and item['releaseId'] == RELEASE)
                self.assertEqual(listing['marketCategory'], 'creative')
        finally:
            admin.stop_child(server); server.stdout.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
