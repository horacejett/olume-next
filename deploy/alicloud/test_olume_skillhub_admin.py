"""SkillHub 委派 BDD：主机身份模拟；文件、进程、限额和已构建 CLI 协议真实执行。"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import select
import socket
import stat
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('olume-skillhub-admin.py')
spec = importlib.util.spec_from_file_location('olume_skillhub_admin', SCRIPT)
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)
RELEASE = '12345678-1234-4234-8234-123456789abc'
ACCOUNT = '22345678-1234-4234-8234-123456789abc'
CLI = os.environ.get('OLUME_SKILLHUB_TEST_CLI')
SERVER = os.environ.get('OLUME_SKILLHUB_TEST_SERVER')
NODE = os.environ.get('OLUME_SKILLHUB_TEST_NODE')


def payload(command):
    if command in ('pending', 'pending-visibility'): return {'limit': 2}
    identity = 'requestId' if command.endswith('-visibility') else 'releaseId'
    result = {identity: RELEASE}
    if command == 'inspect': result.update(fileOffset=0, fileLimit=100)
    if command in admin.WRITE_COMMANDS: result.update(expectedRevision=1, decision='approved', reason='合成审核说明')
    return result


def pipe_input(value):
    raw = json.dumps(value, ensure_ascii=False).encode() if not isinstance(value, bytes) else value
    reader, writer = os.pipe()
    os.write(writer, raw)
    os.close(writer)
    return os.fdopen(reader, 'rb')


class ProtocolTests(unittest.TestCase):
    def test_six_commands_preserve_schema3_contract_and_fixed_actor(self):
        for command in admin.COMMANDS:
            request = admin.parse_input(command, json.dumps(payload(command)).encode())
            self.assertEqual(request['action'], command)
            if command in admin.WRITE_COMMANDS: self.assertEqual(request['actor'], 'olume-admin')
            else: self.assertNotIn('actor', request)
        self.assertEqual(admin.parse_input('pending', b''), {'action': 'pending'})
        self.assertEqual(admin.parse_input('pending-visibility', b''), {'action': 'pending-visibility'})

    def test_caller_paths_actor_extra_fields_and_duplicate_json_are_rejected(self):
        for field in ('actor', 'action', 'dataDir', 'commandFile', 'script', 'socketPath', 'ownerId'):
            with self.assertRaises(admin.SkillHubAdminError):
                admin.parse_input('inspect', json.dumps({**payload('inspect'), field: '/SYNTHETIC_SECRET'}).encode())
        for raw in (b'{"limit":1,"limit":2}', b'{"limit":NaN}', b'{"limit":true}', b'{"limit":0}', b'{"limit":51}', b'[]', b'null'):
            with self.assertRaises(admin.SkillHubAdminError): admin.parse_input('pending', raw)
        for command in ('restore','approve','grant-submit'):
            with self.assertRaises(admin.SkillHubAdminError): admin.parse_input(command,b'{}')

    def test_revision_pagination_decision_and_reason_limits(self):
        for command in admin.WRITE_COMMANDS:
            for revision in (-1, True, 1.5, 2**53):
                with self.assertRaises(admin.SkillHubAdminError): admin.parse_input(command,json.dumps({**payload(command),'expectedRevision':revision}).encode())
            for reason in ('',' ', 'x'*4097, '\ud800'):
                with self.assertRaises(admin.SkillHubAdminError): admin.parse_input(command,json.dumps({**payload(command),'reason':reason}).encode())
        for change in ({'fileOffset':-1},{'fileLimit':101},{'fileOffset':True}):
            with self.assertRaises(admin.SkillHubAdminError): admin.parse_input('inspect',json.dumps({**payload('inspect'),**change}).encode())
        with self.assertRaises(admin.SkillHubAdminError): admin.parse_input('review-visibility',json.dumps({**payload('review-visibility'),'decision':'revoked'}).encode())

    def test_uuid_cannot_be_replaced_with_membership_path_or_boolean(self):
        for value in ('membership-alice','/etc/passwd',RELEASE+'/x',True,42):
            for command in ('inspect','inspect-visibility'):
                key='releaseId' if command=='inspect' else 'requestId'
                with self.assertRaises(admin.SkillHubAdminError): admin.parse_input(command,json.dumps({key:value}).encode())

    def test_write_results_only_return_verified_summary(self):
        request=admin.parse_input('review',json.dumps(payload('review')).encode())
        result={'releaseId':RELEASE,'slug':'synthetic-skill','version':'1.0.0','status':'approved','unexpected':'SYNTHETIC_SECRET'}
        output=admin.safe_result(json.dumps(result).encode(),'review',request)
        self.assertEqual(output,{'command':'review','status':'ok','releaseId':RELEASE,'slug':'synthetic-skill','decision':'approved'})
        for change in ({'releaseId':ACCOUNT},{'status':'pending'},{'version':'unknown'}):
            with self.assertRaises(admin.SkillHubAdminError): admin.safe_result(json.dumps({**result,**change}).encode(),'review',request)
        request=admin.parse_input('review-visibility',json.dumps(payload('review-visibility')).encode())
        value={'slug':'synthetic-skill','visibility':'public','reviewStatus':'approved','unexpected':'SYNTHETIC_SECRET'}
        self.assertNotIn('unexpected',admin.safe_result(json.dumps(value).encode(),'review-visibility',request))

    def test_actual_wrapper_extra_argv_fails_without_echoing_input(self):
        result=subprocess.run([sys.executable,'-I',str(SCRIPT),'inspect','SYNTHETIC_SECRET'],capture_output=True,text=True,timeout=5)
        self.assertEqual(result.returncode,1); self.assertEqual(result.stdout,'')
        self.assertEqual(json.loads(result.stderr),{'status':'error','code':'INVALID_COMMAND'})

    def test_sudoers_only_six_exact_actions_as_service_user(self):
        filename=SCRIPT.with_name('olume-skillhub-admin.sudoers.example'); text=filename.read_text()
        self.assertEqual(text.count('/usr/local/libexec/olume-skillhub-admin '),6)
        self.assertIn('olume-admin ALL=(olume) NOPASSWD: NOSETENV: NOLOG_INPUT:',text)
        self.assertNotIn('ALL=(root)',text); self.assertNotIn('*',text)
        result=subprocess.run(['/usr/sbin/visudo','-c','-f',str(filename)],capture_output=True,text=True,timeout=5)
        self.assertEqual(result.returncode,0,result.stderr)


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
            with self.assertRaises(admin.SkillHubAdminError): admin.read_checked(file, (os.getuid(),), 100)
            (self.base / 'hardlink').unlink(); file.chmod(0o666)
            with self.assertRaises(admin.SkillHubAdminError): admin.read_checked(file, (os.getuid(),), 100)

    def test_trusted_ancestor_rejects_owner_special_mode_and_link(self):
        for mode, owner, links in ((stat.S_IFDIR | 0o775, 0, 1), (stat.S_IFDIR | 0o755, 123, 1),
                                   (stat.S_IFLNK | 0o777, 0, 1), (stat.S_IFREG | 0o644, 0, 2), (stat.S_IFREG | 0o4644, 0, 1)):
            with patch.object(Path, 'lstat', return_value=SimpleNamespace(st_mode=mode, st_uid=owner, st_nlink=links)):
                with self.assertRaises(admin.SkillHubAdminError): admin.trusted_path(Path('/fixed/file'))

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
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'MANIFEST_DIGEST_MISMATCH'): admin.approved_release(os.getuid(), os.getgid())
            publish_pin(); bundle.write_text('// 管理员可写目录中被替换的代码\n')
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'CLI_DIGEST_MISMATCH'): admin.approved_release(os.getuid(), os.getgid())
            publish_pin()
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'INSTALLED_CLI_DIGEST_MISMATCH'): admin.approved_release(os.getuid(), os.getgid())
            installed.write_bytes(bundle.read_bytes()); entry.write_text('import "/arbitrary.mjs";\n'); publish_pin()
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'INVALID_CLI_ENTRY'): admin.approved_release(os.getuid(), os.getgid())


class HostBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='omk-', dir='/tmp'); self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.data_root = self.root / 'data-root'; self.data = self.data_root / 'data' / 'skillhub'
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
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'OLUME_IDENTITY_REQUIRED'): admin.preflight(['pending'])
        with patch.object(admin.sys, 'platform', 'darwin'):
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'OLUME_IDENTITY_REQUIRED'): admin.preflight(['pending'])
        with patch.dict(os.environ, {'SUDO_USER': 'other'}):
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'ADMIN_CALLER_REQUIRED'): admin.preflight(['pending'])
        for name in ('NODE_OPTIONS', 'LD_PRELOAD', 'PYTHONPATH', 'OLUME_ACCOUNT_DATA_DIR'):
            with patch.dict(os.environ, {name: 'SYNTHETIC_OVERRIDE'}):
                with self.assertRaisesRegex(admin.SkillHubAdminError, 'ENV_OVERRIDE_FORBIDDEN'): admin.preflight(['pending'])

    def test_socket_permissions_and_symlinked_data_are_rejected(self):
        self.socket_path.chmod(0o644)
        with self.assertRaisesRegex(admin.SkillHubAdminError, 'REVIEW_SOCKET_NOT_APPROVED'): admin.preflight(['pending'])
        self.socket_path.chmod(0o600)
        real = self.data.with_name('real-skillhub'); self.data.rename(real); self.data.symlink_to(real)
        with self.assertRaisesRegex(admin.SkillHubAdminError, 'DATA_DIRECTORY_NOT_APPROVED'): admin.preflight(['pending'])


class RunningServiceTests(unittest.TestCase):
    def test_running_service_must_match_approved_release_node_and_uid(self):
        release = Path('/approved/release')
        raw = b'LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=123\n'
        status = 'Uid:\t1001\t1001\t1001\t1001\nGid:\t1002\t1002\t1002\t1002\n'
        def resolved(filename, **_kwargs): return release if filename.name == 'cwd' else admin.NODE
        with patch.object(admin, 'invoke', return_value=raw), patch.object(Path, 'resolve', resolved), patch.object(Path, 'read_text', return_value=status):
            admin.require_running(release, 1001, 1002)
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'RUNNING_IDENTITY_MISMATCH'): admin.require_running(release, 1003, 1002)
            with patch.object(Path, 'resolve', return_value=Path('/wrong/release')):
                with self.assertRaisesRegex(admin.SkillHubAdminError, 'RUNNING_RELEASE_MISMATCH'): admin.require_running(release, 1001, 1002)
        with patch.object(admin, 'invoke', return_value=raw.replace(b'active', b'inactive')):
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'SERVICE_MUST_BE_RUNNING'): admin.require_running(release, 1001, 1002)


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
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'SKILLHUB_COMMAND_TIMEOUT'): admin.invoke([sys.executable, '-I', '-c', script])
        with self.assertRaises(ProcessLookupError): os.kill(int(pidfile.read_text()), 0)

    def test_huge_or_failed_child_does_not_forward_raw_data(self):
        with patch.object(admin, 'OUTPUT_LIMIT', 16):
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'INPUT_OR_OUTPUT_TOO_LARGE'):
                admin.invoke([sys.executable, '-I', '-c', 'print("SYNTHETIC_SECRET" * 100)'])
        with self.assertRaisesRegex(admin.SkillHubAdminError, '^SKILLHUB_COMMAND_FAILED$'):
            admin.invoke([sys.executable, '-I', '-c', 'import sys; print("SYNTHETIC_SECRET"); print("SYNTHETIC_SECRET",file=sys.stderr);sys.exit(7)'])

    def test_input_timeout_and_limit_are_real_pipe_boundaries(self):
        reader, writer = os.pipe()
        try:
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'SKILLHUB_COMMAND_TIMEOUT'): admin.read_bounded(reader, admin.time.monotonic() + 0.02, 10)
            os.write(writer, b'12345678901'); os.close(writer); writer = None
            with self.assertRaisesRegex(admin.SkillHubAdminError, 'INPUT_OR_OUTPUT_TOO_LARGE'): admin.read_bounded(reader, admin.time.monotonic() + 1, 10)
        finally:
            os.close(reader)
            if writer is not None: os.close(writer)

    def test_dispatch_never_uses_caller_paths_or_auto_retries_writes(self):
        release=self.root/'release'
        result=json.dumps({'releaseId':RELEASE,'slug':'synthetic-skill','version':'1.0.0','status':'approved'}).encode()
        with patch.object(admin,'preflight',return_value=release),patch.object(admin,'invoke',return_value=result) as invoke:
            with pipe_input(payload('review')) as stream: admin.run(['review'],stream)
            self.assertEqual(invoke.call_count,1)
            args,body=invoke.call_args.args
            self.assertEqual(args,[str(admin.NODE),str(admin.CLI),str(admin.DATA),'/dev/stdin'])
            self.assertEqual(json.loads(body)['actor'],'olume-admin')
        with patch.object(admin,'preflight',side_effect=[release,self.root/'other']),patch.object(admin,'invoke') as invoke:
            with pipe_input(payload('inspect')) as stream:
                with self.assertRaisesRegex(admin.SkillHubAdminError,'CURRENT_CHANGED'): admin.run(['inspect'],stream)
            invoke.assert_not_called()

    def test_real_pinned_cli_and_repository_control_socket_cover_six_actions(self):
        self.assertTrue(CLI and SERVER and NODE,'必须显式提供已构建的固定 schema3 CLI/server/Node，不允许跳过')
        directory=self.root/'skillhub'; directory.mkdir(mode=0o700)
        server=subprocess.Popen([NODE,SERVER,str(directory)],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            env=admin.CLEAN_ENV,close_fds=True,start_new_session=True)
        try:
            self.assertTrue(select.select([server.stdout],[],[],5)[0]); ready=json.loads(server.stdout.readline()); self.assertTrue(ready['ready'])
            with patch.multiple(admin,NODE=Path(NODE),CLI=Path(CLI),DATA=directory),patch.object(admin,'preflight',return_value=self.root/'release'):
                def call(command,value):
                    with pipe_input(value) as stream: return admin.run([command],stream)
                pending=call('pending',{})
                self.assertEqual(pending['items'][0]['releaseId'],ready['releaseId'])
                inspected=call('inspect',{'releaseId':ready['releaseId'],'fileLimit':1})
                self.assertEqual(inspected['release']['package']['files'][0]['path'],'SKILL.md')
                review={'releaseId':ready['releaseId'],'expectedRevision':inspected['revision'],'decision':'approved','reason':'合成版本审核'}
                self.assertEqual(call('review',review)['decision'],'approved')
                with self.assertRaisesRegex(admin.SkillHubAdminError,'SKILLHUB_COMMAND_FAILED'): call('review',review)
                visible=call('pending-visibility',{})
                self.assertEqual(visible['items'][0]['requestId'],ready['requestId'])
                inspected=call('inspect-visibility',{'requestId':ready['requestId']})
                self.assertEqual(inspected['request']['status'],'pending')
                decision={'requestId':ready['requestId'],'expectedRevision':inspected['revision'],'decision':'approved','reason':'合成可见性审核'}
                self.assertEqual(call('review-visibility',decision)['decision'],'approved')
                self.assertEqual(call('pending-visibility',{})['items'],[])
                with self.assertRaisesRegex(admin.SkillHubAdminError,'SKILLHUB_COMMAND_FAILED'): call('review-visibility',decision)
                for release_id, verdict in ((ready['rejectId'], 'rejected'), (ready['releaseId'], 'revoked')):
                    revision=call('inspect', {'releaseId':release_id})['revision']
                    result=call('review', {'releaseId':release_id,'expectedRevision':revision,'decision':verdict,'reason':'合成审核决定'})
                    self.assertEqual(result['decision'],verdict)
                state=json.loads((directory/'state.json').read_text())
                self.assertEqual(state['schemaVersion'],3)
                self.assertEqual(state['audit'][-1]['actor'],f'local-uid-{os.getuid()}:olume-admin')
                self.assertEqual(state['visibilityRequests'][0]['decisionActor'],f'local-uid-{os.getuid()}:olume-admin')
        finally:
            admin.stop_child(server); server.stdout.close(); server.stderr.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
