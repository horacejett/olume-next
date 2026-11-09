"""账户委派 BDD；安装身份模拟，管道、进程、超时和文件校验使用真实 OS。"""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import signal
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from types import SimpleNamespace
from unittest.mock import patch

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('olume-account-admin.py')
spec = importlib.util.spec_from_file_location('olume_account_admin', SCRIPT)
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)
ACCOUNT_ID = '12345678-1234-4234-8234-123456789abc'
CREATE = {'login': 'second.local', 'password': 'SYNTHETIC private password 2026', 'displayName': '合成用户'}
REAL_NODE = shutil.which('node')
REAL_CLOUD_RELEASE = os.environ.get('OLUME_ACCOUNT_TEST_RELEASE')
REAL_KEY_RELEASE = os.environ.get('OLUME_IDENTITY_TEST_RELEASE')

FAKE_EXECUTABLE = '''#!/usr/bin/python3 -I
import json, os, signal, sys, time
from pathlib import Path
root = Path(__file__).parent
mode = (root / 'mode').read_text()
args = sys.argv[1:]
kind = Path(__file__).name
operation = args[1] if kind == 'node' else 'show'
with (root / 'trace').open('a') as trace:
    trace.write(json.dumps({'args':args,'env':dict(os.environ),'cwd':os.getcwd(),'pid':os.getpid(),'kind':kind}) + '\\n')
if kind == 'systemctl':
    if mode == 'unit-fail': raise SystemExit(1)
    state = {'LoadState':'loaded','ActiveState':'inactive','SubState':'dead','MainPID':'0'}
    if mode in ('active','activating','failed'): state.update(ActiveState=mode,SubState='running',MainPID='123')
    if mode == 'unit-unknown': state['LoadState'] = 'not-found'
    print('\\n'.join(key+'='+value for key,value in state.items()))
    raise SystemExit(0)
if operation == 'preflight':
    result = {'operation':'preflight','status':'checked','stateCheck':'checked','schemaVersion':6,'migrationRequired':False,'blockingIssues':[],'region':'cn'}
    if mode == 'v5': result.update(schemaVersion=5,migrationRequired=True)
    if mode == 'blocked': result.update(status='blocked',stateCheck='skipped',blockingIssues=['SYNTHETIC'])
    if mode == 'lock-race': (root / 'var/lib/olume-cloud/data/service.lock').write_text('SYNTHETIC lock')
    print(json.dumps(result))
    raise SystemExit(0)
raw = sys.stdin.read()
if operation in ('init', 'check', 'rotate'):
    assert raw == ''
    payload = {}
else:
    payload = json.loads(raw)
if mode in ('timeout', 'key-timeout'):
    if mode == 'key-timeout': (root / 'var/lib/olume-cloud/data/service.lock').write_text('SYNTHETIC interrupted operation lock')
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    time.sleep(30)
if mode == 'interrupt':
    os.kill(os.getppid(), signal.SIGTERM)
    time.sleep(30)
if mode == 'fail':
    print('SYNTHETIC_RAW_SECRET_STDOUT')
    print('SYNTHETIC_RAW_SECRET_STDERR', file=sys.stderr)
    raise SystemExit(7)
if mode == 'empty': raise SystemExit(0)
if mode == 'malformed':
    print('not-json SYNTHETIC_RAW_SECRET')
    raise SystemExit(0)
if mode == 'huge':
    print('x' * 20000)
    raise SystemExit(0)
result = {'operation':operation,'status':'ok','accountId':payload.get('accountId','12345678-1234-4234-8234-123456789abc'),'region':'cn'}
if operation != 'account-create': result['revokedSessionCount'] = 2
if operation in ('account-disable','account-enable'): result['accountStatus'] = 'disabled' if operation == 'account-disable' else 'active'
if operation in ('init', 'check', 'rotate'):
    result = {'operation':operation,'status':'ready','kid':'12345678-1234-4234-8234-123456789abc','revision':1,'previousKeys':0}
    if mode == 'disabled': result = {'operation':operation,'status':'disabled'}
if mode == 'extra': result['secret'] = 'SYNTHETIC_RAW_SECRET'
if mode == 'wrong-owner': result['accountId'] = '22345678-1234-4234-8234-123456789abc'
if mode == 'wrong-region': result['region'] = 'global'
if mode == 'wrong-operation': result['operation'] = 'restore'
if mode == 'wrong-status': result['accountStatus'] = 'active'
if mode == 'boolean': result['revokedSessionCount'] = True
print(json.dumps(result))
'''


class AdminTests(unittest.TestCase):
    def setUp(self):
        # 夹具模拟私有发布文件，不继承交互SSH常见的002 umask。
        previous_umask = os.umask(0o077)
        self.addCleanup(os.umask, previous_umask)
        self.temporary = tempfile.TemporaryDirectory(prefix='olume-account-wrapper-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.cloud = self.root / 'cloud'
        self.release = self.cloud / 'releases' / 'synthetic-v6'
        (self.release / 'apps/account-service/src').mkdir(parents=True)
        self.entry = self.release / 'operations.mjs'
        self.entry.write_text('import "./apps/account-service/src/operations-cli.mjs";\n')
        self.bundle = self.release / admin.OPERATIONS
        self.bundle.write_text('// 合成候选，由假 Node 返回测试合同\n')
        self.key_entry = self.release / 'identity-keys.mjs'
        self.key_entry.write_text('import "./apps/account-service/src/identity-keys-cli.mjs";\n')
        self.key_bundle = self.release / admin.IDENTITY_KEYS
        self.key_bundle.write_text('// 合成名片 CLI\n')
        self.manifest = self.release / 'release.json'
        self.write_manifest()
        self.current = self.cloud / 'current'
        self.current.symlink_to(self.release)
        self.data_root = self.root / 'var/lib/olume-cloud'
        self.data_root.mkdir(parents=True, mode=0o700)
        self.data = self.data_root / 'data'
        self.data.mkdir(mode=0o700)
        self.state = self.data / 'state.enc'
        self.state.write_bytes(b'SYNTHETIC_ENCRYPTED_STATE_NOT_READ_BY_WRAPPER')
        self.state.chmod(0o600)
        self.config = self.root / 'cloud.env'
        self.config.write_text('SYNTHETIC_CONFIG_NOT_READ_BY_WRAPPER')
        self.config.chmod(0o640)
        self.node = self.root / 'node'
        self.systemctl = self.root / 'systemctl'
        self.wrapper = self.root / 'wrapper'
        for filename in (self.node, self.systemctl, self.wrapper):
            filename.write_text(FAKE_EXECUTABLE)
            filename.chmod(0o755)
        self.mode = self.root / 'mode'
        self.mode.write_text('ok')
        self.admin_uid = os.getuid()
        self.uid = self.admin_uid + 100
        self.gid = os.getgid() + 100
        for name, value in [('ROOT', self.cloud), ('NODE', self.node), ('CONFIG', self.config),
                            ('DATA_ROOT', self.data_root), ('DATA', self.data),
                            ('SYSTEMCTL', self.systemctl), ('WRAPPER', self.wrapper)]:
            self.enter(patch.object(admin, name, value))
        self.real_trusted = admin.trusted_path
        self.trusted = self.enter(patch.object(admin, 'trusted_path'))
        self.enter(patch.dict(os.environ, {}, clear=True))
        self.enter(patch.object(admin.pwd, 'getpwnam', side_effect=lambda name: SimpleNamespace(pw_uid=self.uid if name == 'olume' else self.admin_uid)))
        self.enter(patch.object(admin.grp, 'getgrnam', return_value=SimpleNamespace(gr_gid=self.gid)))
        for name, value in [('getuid', self.uid), ('geteuid', self.uid), ('getgid', self.gid), ('getegid', self.gid)]:
            self.enter(patch.object(admin.os, name, return_value=value))
        self.enter(patch.object(admin.sys, 'platform', 'linux'))
        original = Path.lstat
        def installed(filename):
            info = original(filename)
            values = {name: getattr(info, name) for name in dir(info) if name.startswith('st_')}
            if filename in (self.current, self.config):
                values.update(st_uid=0, st_gid=self.gid)
            if filename in (self.data_root, self.data, self.state):
                values.update(st_uid=self.uid, st_gid=self.gid)
            return SimpleNamespace(**values)
        self.enter(patch.object(Path, 'lstat', installed))

    def enter(self, context):
        value = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        return value

    def write_manifest(self, **changes):
        value = {'name': 'olume-cloud', 'nodeMajor': 22, 'sourceDirty': False, 'sourceCommit': 'a' * 40,
                 'files': {str(file.relative_to(self.release)): hashlib.sha256(file.read_bytes()).hexdigest() for file in (self.entry, self.bundle, self.key_entry, self.key_bundle) if file.exists()}}
        value.update(changes)
        self.manifest.write_text(json.dumps(value))

    def traces(self):
        filename = self.root / 'trace'
        return [json.loads(line) for line in filename.read_text().splitlines()] if filename.exists() else []

    def execute(self, command='account-disable', value=None, raw=None):
        if command in admin.KEY_OPERATIONS and raw is None:
            raw = b''
        if value is None:
            value = CREATE if command == 'account-create' else {'accountId': ACCOUNT_ID}
        read_fd, write_fd = os.pipe()
        os.write(write_fd, raw if raw is not None else json.dumps(value).encode())
        os.close(write_fd)
        with os.fdopen(read_fd, 'rb') as stream:
            return admin.run([command], stream)

    def test_four_commands_use_same_release_fixed_config_and_clean_environment(self):
        with patch.dict(os.environ, {'HOME': '/SYNTHETIC', 'PATH': '/SYNTHETIC', 'SYNTHETIC_SECRET': 'never-inherit'}):
            for command in admin.ACCOUNT_COMMANDS:
                result = self.execute(command)
                self.assertEqual(result['operation'], command)
                self.assertEqual(result['accountId'], ACCOUNT_ID)
                self.assertNotIn(CREATE['password'], json.dumps(result))
        traces = self.traces()
        self.assertEqual(len(traces), 16)
        for trace in traces:
            self.assertEqual(trace['cwd'], '/')
            self.assertNotIn('HOME', trace['env'])
            self.assertNotIn('SYNTHETIC_SECRET', trace['env'])
            self.assertEqual(trace['env']['PATH'], '/usr/bin:/bin')
            if trace['kind'] == 'node':
                self.assertEqual(trace['args'][0], str(self.entry))
                self.assertEqual(trace['args'][2:], [str(self.config)])
                self.assertNotIn(CREATE['password'], json.dumps(trace))
            else:
                self.assertEqual(trace['args'], ['show', 'olume-cloud.service', '--no-pager', '--property=LoadState,ActiveState,SubState,MainPID'])

    def test_three_key_commands_use_fixed_entry_config_and_empty_child_input(self):
        for command, operation in admin.KEY_OPERATIONS.items():
            result = self.execute(command)
            self.assertEqual(result, {'operation': operation, 'status': 'ready', 'kid': ACCOUNT_ID,
                                      'revision': 1, 'previousKeys': 0})
        traces = self.traces()
        self.assertEqual(len(traces), 12)
        for trace in traces:
            self.assertEqual(trace['cwd'], '/')
            self.assertEqual(trace['env']['PATH'], '/usr/bin:/bin')
            if trace['kind'] == 'node':
                expected = self.entry if trace['args'][1] == 'preflight' else self.key_entry
                self.assertEqual(trace['args'][0], str(expected))
                self.assertEqual(trace['args'][2:], [str(self.config)])
        # 直接在终端调用无需输入；真实 CLI 的 stdin 仍由 invoke 固定为 /dev/null。
        result = admin.run(['identity-key-check'], SimpleNamespace(isatty=lambda: True))
        self.assertEqual(result['operation'], 'check')

    def test_key_payload_extra_paths_identity_and_environment_are_rejected(self):
        for command in admin.KEY_OPERATIONS:
            for raw in (b'{}', b'/arbitrary/config', b' ', b'x' * 4097):
                with self.assertRaises(admin.AccountAdminError):
                    self.execute(command, raw=raw)
            with patch.object(admin.os, 'geteuid', return_value=0):
                with self.assertRaisesRegex(admin.AccountAdminError, 'OLUME_IDENTITY_REQUIRED'):
                    self.execute(command)
            with patch.dict(os.environ, {'NODE_OPTIONS': '--import=/arbitrary/file'}):
                with self.assertRaisesRegex(admin.AccountAdminError, 'ENV_OVERRIDE_FORBIDDEN'):
                    self.execute(command)
        self.assertEqual(self.traces(), [])

    def test_key_commands_require_stopped_v6_and_preserve_racing_lock(self):
        for command in admin.KEY_OPERATIONS:
            for mode in ('active', 'activating', 'failed', 'unit-unknown', 'unit-fail', 'v5', 'blocked'):
                self.mode.write_text(mode)
                with self.assertRaises(admin.AccountAdminError):
                    self.execute(command)
        self.assertTrue(all(trace['args'][1] == 'preflight' for trace in self.traces() if trace['kind'] == 'node'))
        self.mode.write_text('lock-race')
        with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_LOCK_PRESENT'):
            self.execute('identity-key-init')
        lock = self.data / 'service.lock'
        self.assertEqual(lock.read_text(), 'SYNTHETIC lock')
        self.mode.write_text('ok')
        for command in admin.KEY_OPERATIONS:
            with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_LOCK_PRESENT'):
                self.execute(command)
        self.assertEqual(lock.read_text(), 'SYNTHETIC lock')

    def test_key_entry_and_bundle_hashes_are_required_without_breaking_account_only_release(self):
        for filename in (self.key_entry, self.key_bundle):
            before = filename.read_bytes()
            filename.write_bytes(before + b'changed')
            with self.assertRaisesRegex(admin.AccountAdminError, 'IDENTITY_KEYS_DIGEST_MISMATCH'):
                self.execute('identity-key-init')
            filename.write_bytes(before)
        self.key_entry.write_text('import "/arbitrary/file.mjs";\n')
        self.write_manifest()
        with self.assertRaisesRegex(admin.AccountAdminError, 'INVALID_IDENTITY_KEYS_ENTRY'):
            self.execute('identity-key-check')
        self.key_entry.unlink()
        self.key_bundle.unlink()
        self.write_manifest()
        with self.assertRaises(FileNotFoundError):
            self.execute('identity-key-rotate')
        self.assertEqual(self.traces(), [])
        self.assertEqual(self.execute()['status'], 'ok')

    def test_key_output_accepts_only_bounded_metadata_and_disabled_check(self):
        self.mode.write_text('disabled')
        self.assertEqual(self.execute('identity-key-check'), {'operation': 'check', 'status': 'disabled'})
        for command in ('identity-key-init', 'identity-key-rotate'):
            with self.assertRaisesRegex(admin.AccountAdminError, 'INVALID_IDENTITY_KEY_RESULT'):
                self.execute(command)
        base = {'operation': 'check', 'status': 'ready', 'kid': ACCOUNT_ID, 'revision': 1, 'previousKeys': 0}
        changes = ({'kid': 'private-key'}, {'revision': True}, {'revision': 0}, {'revision': 9007199254740992},
                   {'previousKeys': -1}, {'previousKeys': 9}, {'previousKeys': False}, {'secret': 'SYNTHETIC'},
                   {'status': 'ok'}, {'operation': 'rotate'})
        for change in changes:
            with self.assertRaisesRegex(admin.AccountAdminError, 'INVALID_IDENTITY_KEY_RESULT'):
                admin.safe_key_result(json.dumps({**base, **change}).encode(), 'check')
        for mode in ('fail', 'empty', 'malformed', 'huge', 'extra', 'wrong-operation'):
            self.mode.write_text(mode)
            with self.assertRaises(admin.AccountAdminError) as caught:
                self.execute('identity-key-check')
            self.assertNotIn('SYNTHETIC', str(caught.exception))

    def test_key_timeout_does_not_retry_clear_lock_or_change_account_state(self):
        self.mode.write_text('key-timeout')
        before = self.state.read_bytes()
        with patch.object(admin, 'TIMEOUT', 0.5):
            with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_COMMAND_TIMEOUT'):
                self.execute('identity-key-rotate')
        self.assertEqual((self.data / 'service.lock').read_text(), 'SYNTHETIC interrupted operation lock')
        self.assertEqual(self.state.read_bytes(), before)
        self.assertEqual(len([trace for trace in self.traces() if trace['kind'] == 'node' and trace['args'][1] == 'rotate']), 1)
        for trace in self.traces():
            with self.assertRaises(ProcessLookupError):
                os.kill(trace['pid'], 0)

    def test_extra_arguments_restore_paths_and_root_identity_never_execute(self):
        for args in ([], ['restore'], ['node'], ['account-create', '/elsewhere'], ['account-disable', '--env-file=/elsewhere'], ['identity-key-init', '/elsewhere'], ['identity-key-check', '--env-file=/elsewhere'], ['identity-key-rotate', 'SYNTHETIC_SECRET'], ['init'], ['identity-key-delete']):
            with self.assertRaisesRegex(admin.AccountAdminError, 'INVALID_COMMAND'):
                admin.preflight(args)
        for name, value in (('getuid', 0), ('geteuid', 0), ('getuid', self.uid + 1), ('getegid', 0)):
            with patch.object(admin.os, name, return_value=value):
                with self.assertRaisesRegex(admin.AccountAdminError, 'OLUME_IDENTITY_REQUIRED'):
                    admin.preflight(['account-create'])
        self.assertEqual(self.traces(), [])

    def test_environment_injection_is_rejected(self):
        for name in ('NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'PYTHONPATH', 'OLUME_ACCOUNT_DATA_DIR'):
            with patch.dict(os.environ, {name: '/SYNTHETIC'}):
                with self.assertRaisesRegex(admin.AccountAdminError, 'ENV_OVERRIDE_FORBIDDEN'):
                    self.execute()
        self.assertEqual(self.traces(), [])

    def test_strict_fields_duplicate_keys_invalid_json_types_and_size_reject_before_child(self):
        padded = {**CREATE, 'displayName': ' ' * 1100 + '合成用户'}
        self.assertEqual(admin.parse_input('account-create', json.dumps(padded).encode()), padded)
        for raw in (b'{"accountId":"x","accountId":"y"}', b'{"accountId":NaN}', b'[]', b'null', b'bad', b'x' * 4097, b'\xff'):
            with self.assertRaises(admin.AccountAdminError):
                self.execute(raw=raw)
        for value in ({'accountId': 'not-a-uuid'}, {'accountId': ACCOUNT_ID, 'restore': True}, {'accountId': True}):
            with self.assertRaises(admin.AccountAdminError):
                self.execute(value=value)
        for value in ({**CREATE, 'admin': True}, {**CREATE, 'password': 1}, {**CREATE, 'login': 'x' * 65}, {**CREATE, 'password': ''},
                      {**CREATE, 'password': '\ud800'}):
            with self.assertRaises(admin.AccountAdminError):
                self.execute('account-create', value=value)
        self.assertEqual(self.traces(), [])

    def test_tty_and_input_timeout_are_rejected(self):
        with self.assertRaisesRegex(admin.AccountAdminError, 'PIPE_INPUT_REQUIRED'):
            admin.run(['account-create'], SimpleNamespace(isatty=lambda: True))
        read_fd, write_fd = os.pipe()
        try:
            with os.fdopen(read_fd, 'rb') as stream, patch.object(admin, 'TIMEOUT', 0.05):
                with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_INPUT_TIMEOUT'):
                    admin.run(['account-create'], stream)
        finally:
            os.close(write_fd)
        self.assertEqual(self.traces(), [])

    def test_online_unknown_failed_or_existing_lock_never_mutates(self):
        for mode in ('active', 'activating', 'failed', 'unit-unknown', 'unit-fail'):
            self.mode.write_text(mode)
            with self.assertRaises(admin.AccountAdminError):
                self.execute()
        self.assertTrue(all(trace['kind'] == 'systemctl' for trace in self.traces()))
        self.mode.write_text('ok')
        lock = self.data / 'service.lock'
        lock.symlink_to(self.root / 'missing')
        with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_LOCK_PRESENT'):
            self.execute()
        self.assertTrue(lock.is_symlink())

    def test_lock_appearing_after_preflight_is_not_removed_or_bypassed(self):
        self.mode.write_text('lock-race')
        with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_LOCK_PRESENT'):
            self.execute()
        self.assertEqual((self.data / 'service.lock').read_text(), 'SYNTHETIC lock')
        self.assertEqual([trace['args'][1] for trace in self.traces() if trace['kind'] == 'node'], ['preflight'])

    def test_v5_or_blocked_preflight_is_not_a_migration_permission(self):
        for mode in ('v5', 'blocked'):
            self.mode.write_text(mode)
            with self.assertRaisesRegex(admin.AccountAdminError, 'V6_PREFLIGHT_REQUIRED'):
                self.execute()
        self.assertTrue(all(trace['args'][1] == 'preflight' for trace in self.traces() if trace['kind'] == 'node'))

    def test_current_release_escape_link_dirty_and_digest_changes_reject(self):
        self.bundle.write_text('changed')
        with self.assertRaisesRegex(admin.AccountAdminError, 'OPERATIONS_DIGEST_MISMATCH'):
            self.execute()
        self.write_manifest(sourceDirty=True)
        with self.assertRaisesRegex(admin.AccountAdminError, 'INVALID_RELEASE'):
            self.execute()
        self.write_manifest()
        self.entry.write_text('import "/unapproved.mjs";\n')
        self.write_manifest()
        with self.assertRaisesRegex(admin.AccountAdminError, 'INVALID_OPERATIONS_ENTRY'):
            self.execute()
        for target in (self.root / 'outside', self.cloud / 'releases/../outside'):
            self.current.unlink()
            self.current.symlink_to(target)
            with self.assertRaisesRegex(admin.AccountAdminError, 'CURRENT_NOT_APPROVED'):
                self.execute()
        self.current.unlink()
        linked = self.cloud / 'releases/linked'
        linked.symlink_to(self.release)
        self.current.symlink_to(linked)
        with self.assertRaisesRegex(admin.AccountAdminError, 'RELEASE_NOT_APPROVED'):
            self.execute()
        self.assertEqual(self.traces(), [])

    def test_private_files_modes_links_and_data_permissions_reject(self):
        for filename, mode, restore in ((self.config, 0o666, 0o640), (self.state, 0o644, 0o600),
                                        (self.data_root, 0o777, 0o700), (self.data, 0o777, 0o700)):
            filename.chmod(mode)
            with self.assertRaises(admin.AccountAdminError):
                self.execute()
            filename.chmod(restore)
        self.state.unlink()
        self.state.symlink_to(self.config)
        with self.assertRaisesRegex(admin.AccountAdminError, 'PRIVATE_FILE_NOT_APPROVED'):
            self.execute()
        self.state.unlink()
        os.link(self.config, self.state)
        with self.assertRaisesRegex(admin.AccountAdminError, 'PRIVATE_FILE_NOT_APPROVED'):
            self.execute()
        self.assertEqual(self.traces(), [])

    def test_service_home_and_data_pass_real_ancestor_walk_without_allowing_other_owners(self):
        installed = Path.lstat
        def root_owned_ancestors(filename):
            info = installed(filename)
            values = {name: getattr(info, name) for name in dir(info) if name.startswith('st_')}
            if filename not in (self.data_root, self.data, self.state):
                values['st_uid'] = 0
            # 合成安装树之外模拟受控的root祖先；Linux /tmp的1777不是实际/opt。
            if filename != self.root and not filename.is_relative_to(self.root):
                values['st_mode'] = stat.S_IFMT(info.st_mode) | 0o755
            return SimpleNamespace(**values)
        with patch.object(Path, 'lstat', root_owned_ancestors), patch.object(admin, 'trusted_path', self.real_trusted):
            self.assertEqual(admin.preflight(['account-create']), self.release)
            ancestor = self.data_root.parent
            ancestor.chmod(0o777)
            with self.assertRaisesRegex(admin.AccountAdminError, 'UNTRUSTED_PATH'):
                admin.preflight(['account-create'])
            ancestor.chmod(0o755)
        # 错放 HOME 根的文件不能补足正式 data/state.enc。
        self.state.rename(self.data_root / 'state.enc')
        with self.assertRaises(FileNotFoundError):
            admin.preflight(['account-create'])

    def test_nonzero_or_invalid_output_never_echoes_raw_secret(self):
        for mode in ('fail', 'empty', 'malformed', 'huge', 'extra', 'wrong-owner', 'wrong-region', 'wrong-operation', 'wrong-status', 'boolean'):
            self.mode.write_text(mode)
            with self.assertRaises(admin.AccountAdminError) as caught:
                self.execute()
            self.assertNotIn('SYNTHETIC', str(caught.exception))

    def test_timeout_kills_owned_process_and_preserves_state(self):
        self.mode.write_text('timeout')
        before = self.state.read_bytes()
        with patch.object(admin, 'TIMEOUT', 0.1):
            with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_COMMAND_TIMEOUT'):
                self.execute()
        self.assertEqual(self.state.read_bytes(), before)
        for trace in self.traces():
            with self.assertRaises(ProcessLookupError):
                os.kill(trace['pid'], 0)

    @unittest.skipUnless(REAL_NODE, '真实 CLI 验证需要既有 Node 22；不自动安装依赖')
    def test_built_v6_cli_executes_four_commands_and_keeps_lock_failure_closed(self):
        # 这里只模拟主机安装/停机检查；调用真实 Node、发布器、V6 CLI 与加密存储。
        repository = SCRIPT.resolve().parents[2]
        release = self.root / 'real-release'
        if REAL_CLOUD_RELEASE:
            # 只读既有精确发布物，副本与所有合成状态均留在本测试临时目录。
            shutil.copytree(REAL_CLOUD_RELEASE, release)
            manifest = json.loads((release / 'release.json').read_text())
            self.assertEqual(manifest['version'], json.loads((repository / 'package.json').read_text())['version'])
            current_commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=repository, text=True).strip()
            self.assertEqual(manifest['sourceCommit'], current_commit)
            self.assertIs(manifest['sourceDirty'], False)
            for name, expected in manifest['files'].items():
                self.assertEqual(hashlib.sha256((release / name).read_bytes()).hexdigest(), expected)
            self.current.unlink()
            installed_release = self.cloud / 'releases/current-v6-candidate'
            shutil.copytree(release, installed_release)
            self.current.symlink_to(installed_release)
            self.assertEqual(admin.current_release(self.admin_uid), installed_release)
        else:
            built = subprocess.run([REAL_NODE, str(repository / 'apps/account-service/scripts/build-release.mjs'), str(release)],
                                   env=admin.CLEAN_ENV, capture_output=True, text=True, timeout=20)
            self.assertEqual(built.returncode, 0, built.stderr)
        real_data = self.root / 'real-data'
        env = {'OLUME_ACCOUNT_REGION': 'cn', 'OLUME_GATEWAY_MODE': 'disabled',
               'OLUME_ACCOUNT_PUBLIC_URL': 'https://synthetic.test.invalid', 'OLUME_ACCOUNT_SIGNING_KEY': '11' * 32,
               'OLUME_ACCOUNT_STORAGE_KEY': '22' * 32, 'OLUME_ACCOUNT_DATA_DIR': str(real_data)}
        self.config.write_text('\n'.join(key + '=' + json.dumps(value) for key, value in env.items()))
        seeded = subprocess.run([REAL_NODE, str(release / 'operations.mjs'), 'bootstrap-account', str(self.config)],
                                input=json.dumps({**CREATE, 'login': 'first.local'}), env=admin.CLEAN_ENV,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(seeded.returncode, 0)
        with patch.object(admin, 'preflight', return_value=release), patch.object(admin, 'require_stopped'), patch.object(admin, 'NODE', Path(REAL_NODE)):
            created = self.execute('account-create')
            identity = {'accountId': created['accountId']}
            self.assertEqual(created['region'], 'cn')
            self.assertEqual(self.execute('account-disable', identity)['accountStatus'], 'disabled')
            self.assertEqual(self.execute('account-revoke-sessions', identity)['revokedSessionCount'], 0)
            self.assertEqual(self.execute('account-enable', identity)['accountStatus'], 'active')
            state = real_data / 'state.enc'
            before = state.read_bytes()
            with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_COMMAND_FAILED'):
                self.execute('account-create')
            self.assertEqual(state.read_bytes(), before)
            lock = real_data / 'service.lock'
            lock.write_text('SYNTHETIC existing lock')
            with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_COMMAND_FAILED'):
                self.execute('account-disable', identity)
            self.assertEqual(lock.read_text(), 'SYNTHETIC existing lock')
            self.assertEqual(state.read_bytes(), before)
            self.assertNotIn(CREATE['password'].encode(), before)

    @unittest.skipUnless(REAL_NODE and REAL_KEY_RELEASE, '真实名片 CLI 验证需显式指定已构建候选，不自动构建根工作树')
    def test_real_key_cli_init_check_rotate_recovery_and_account_config_unchanged(self):
        release = self.root / 'key-release'
        shutil.copytree(REAL_KEY_RELEASE, release)
        manifest = json.loads((release / 'release.json').read_text())
        for name in ('operations.mjs', admin.OPERATIONS, 'identity-keys.mjs', admin.IDENTITY_KEYS):
            self.assertEqual(hashlib.sha256((release / name).read_bytes()).hexdigest(), manifest['files'][name])
        installed_release = self.cloud / 'releases/identity-candidate'
        shutil.copytree(release, installed_release)
        self.current.unlink()
        self.current.symlink_to(installed_release)
        if manifest['sourceDirty']:
            # 未提交整合物仅测试 CLI，绝不能通过真实委派的发布门禁。
            with self.assertRaisesRegex(admin.AccountAdminError, 'INVALID_RELEASE'):
                admin.current_release(self.admin_uid, identity_keys=True)
        else:
            self.assertEqual(admin.current_release(self.admin_uid, identity_keys=True), installed_release)
        real_data = self.root / 'real-key-data'
        env = {'OLUME_ACCOUNT_REGION': 'cn', 'OLUME_GATEWAY_MODE': 'disabled',
               'OLUME_ACCOUNT_PUBLIC_URL': 'https://synthetic.test.invalid', 'OLUME_ACCOUNT_SIGNING_KEY': '11' * 32,
               'OLUME_ACCOUNT_STORAGE_KEY': '22' * 32, 'OLUME_ACCOUNT_DATA_DIR': str(real_data)}
        self.config.write_text('\n'.join(key + '=' + json.dumps(value) for key, value in env.items()))
        seeded = subprocess.run([REAL_NODE, str(release / 'operations.mjs'), 'bootstrap-account', str(self.config)],
                                input=json.dumps({**CREATE, 'login': 'first.local'}), env=admin.CLEAN_ENV,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(seeded.returncode, 0)
        state = real_data / 'state.enc'
        state_before, config_before = state.read_bytes(), self.config.read_bytes()
        with patch.object(admin, 'preflight', return_value=release), patch.object(admin, 'require_stopped'), patch.object(admin, 'NODE', Path(REAL_NODE)):
            self.assertEqual(self.execute('identity-key-check'), {'operation': 'check', 'status': 'disabled'})
            self.assertFalse((real_data / 'identity-card-keys.enc').exists())
            with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_COMMAND_FAILED'):
                self.execute('identity-key-rotate')
            initial = self.execute('identity-key-init')
            self.assertEqual(initial['revision'], 1)
            self.assertEqual(self.execute('identity-key-init'), initial)
            checked = self.execute('identity-key-check')
            self.assertEqual({**checked, 'operation': 'init'}, initial)
            rotated = self.execute('identity-key-rotate')
            self.assertEqual(rotated['revision'], 2)
            self.assertEqual(rotated['previousKeys'], 1)
            self.assertNotEqual(rotated['kid'], initial['kid'])
            self.assertEqual(self.execute('identity-key-check')['kid'], rotated['kid'])
            key_file = real_data / 'identity-card-keys.enc'
            marker = real_data / 'identity-card-keys.required'
            key_before, marker_before = key_file.read_bytes(), marker.read_bytes()
            for filename in (key_file, marker):
                self.assertEqual(stat.S_IMODE(filename.stat().st_mode), 0o600)
            lock = real_data / 'service.lock'
            lock.write_text('SYNTHETIC existing lock')
            for command in admin.KEY_OPERATIONS:
                with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_COMMAND_FAILED'):
                    self.execute(command)
            self.assertEqual(lock.read_text(), 'SYNTHETIC existing lock')
            lock.unlink()  # 只由测试清理由自己创建的合成锁，wrapper 不清锁。
            self.assertEqual(key_file.read_bytes(), key_before)
            self.assertEqual(marker.read_bytes(), marker_before)
            key_file.write_bytes(b'SYNTHETIC CORRUPT CIPHERTEXT')
            for command in admin.KEY_OPERATIONS:
                with self.assertRaisesRegex(admin.AccountAdminError, 'ACCOUNT_COMMAND_FAILED'):
                    self.execute(command)
            self.assertEqual(key_file.read_bytes(), b'SYNTHETIC CORRUPT CIPHERTEXT')
            self.assertEqual(marker.read_bytes(), marker_before)
            key_file.write_bytes(key_before)  # 仅合成测试恢复；不暴露运维恢复命令。
            self.assertEqual(self.execute('identity-key-check')['kid'], rotated['kid'])
            self.assertEqual(state.read_bytes(), state_before)
            self.assertEqual(self.config.read_bytes(), config_before)

    def test_interruption_returns_fixed_error_and_stops_owned_child(self):
        self.mode.write_text('interrupt')
        read_fd, write_fd = os.pipe()
        os.write(write_fd, json.dumps({'accountId': ACCOUNT_ID}).encode())
        os.close(write_fd)
        previous = {sig: signal.getsignal(sig) for sig in (signal.SIGINT, signal.SIGTERM)}
        for sig, handler in previous.items():
            self.addCleanup(signal.signal, sig, handler)
        stdout, stderr = io.StringIO(), io.StringIO()
        with os.fdopen(read_fd, 'rb') as stream, patch.object(admin.sys, 'stdin', SimpleNamespace(buffer=stream)), redirect_stdout(stdout), redirect_stderr(stderr):
            self.assertEqual(admin.main(['account-disable']), 1)
        self.assertEqual(stdout.getvalue(), '')
        self.assertEqual(json.loads(stderr.getvalue()), {'status': 'error', 'code': 'ACCOUNT_COMMAND_INTERRUPTED'})
        for trace in self.traces():
            with self.assertRaises(ProcessLookupError):
                os.kill(trace['pid'], 0)


class BoundaryTests(unittest.TestCase):
    def test_deployment_paths_match_service_home_and_data_subdirectory(self):
        self.assertEqual(admin.DATA_ROOT, Path('/var/lib/olume-cloud'))
        self.assertEqual(admin.DATA, Path('/var/lib/olume-cloud/data'))

    def test_trusted_paths_reject_wrong_owner_mode_symlink_hardlink(self):
        for mode, uid, links in ((stat.S_IFREG | 0o644, 501, 1), (stat.S_IFREG | 0o664, 0, 1),
                                 (stat.S_IFLNK | 0o777, 0, 1), (stat.S_IFREG | 0o644, 0, 2)):
            with patch.object(Path, 'lstat', return_value=SimpleNamespace(st_mode=mode, st_uid=uid, st_nlink=links)):
                with self.assertRaises(admin.AccountAdminError):
                    admin.trusted_path(Path('/fixed/file'))

    def test_real_cli_invalid_argv_never_echoes_secret(self):
        result = subprocess.run([sys.executable, '-I', str(SCRIPT), 'account-create', 'SYNTHETIC_SECRET'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertEqual(json.loads(result.stderr), {'status': 'error', 'code': 'INVALID_COMMAND'})

    def test_sudoers_is_exact_seven_commands_only_as_olume(self):
        filename = SCRIPT.with_name('olume-account-admin.sudoers.example')
        text = filename.read_text()
        self.assertEqual(text.count('/usr/local/libexec/olume-account-admin account-'), 4)
        self.assertEqual(text.count('/usr/local/libexec/olume-account-admin identity-key-'), 3)
        for command in admin.COMMANDS:
            self.assertEqual(text.count('/usr/local/libexec/olume-account-admin ' + command), 1)
        self.assertIn('olume-admin ALL=(olume) NOPASSWD: NOSETENV: NOLOG_INPUT: OLUME_ACCOUNT_ADMIN', text)
        self.assertIn('!log_input, !log_stdin', text)
        self.assertNotIn('ALL=(root)', text)
        result = subprocess.run(['/usr/sbin/visudo', '-c', '-f', str(filename)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)
