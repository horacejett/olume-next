"""固定备份委派测试；身份/安装边界模拟，子进程/文件/清理使用真实 OS。"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).with_name('olume-cloud-backup.py')
spec = importlib.util.spec_from_file_location('olume_cloud_backup', SCRIPT)
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)

FAKE_NODE = '''#!/usr/bin/python3 -I
import json, os, sys, time
from pathlib import Path
args = sys.argv[1:]
mode = (Path(__file__).parent / 'mode').read_text()
with (Path(__file__).parent / 'trace').open('a') as trace:
    trace.write(json.dumps({'args':args,'env':dict(os.environ),'cwd':os.getcwd(),'pid':os.getpid()}) + '\\n')
operation = args[1]
if mode == 'timeout': time.sleep(30)
if mode == 'fail-' + operation:
    print('SYNTHETIC_SECRET_UNTRUSTED_STDOUT')
    print('SYNTHETIC_SECRET_UNTRUSTED_STDERR', file=sys.stderr)
    raise SystemExit(7)
if operation == 'create':
    output = Path(args[args.index('--output') + 1])
    output.mkdir(mode=0o700)
    (output / 'COMPLETE').write_text('SYNTHETIC')
if mode == 'empty': raise SystemExit(0)
if mode == 'malformed':
    print('not-json SYNTHETIC_SECRET')
    raise SystemExit(0)
if mode == 'huge':
    print('x' * 4097)
    raise SystemExit(0)
result = {'operation':operation,'status':'ok','files':3,'bytes':100,'secret':'SYNTHETIC_NOT_FOR_OUTPUT'}
if mode == 'mismatch' and operation == 'verify': result['bytes'] = 101
if mode == 'boolean': result['files'] = True
print(json.dumps(result))
'''


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='olume-backup-wrapper-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.cloud = self.root / 'cloud'
        self.release = self.cloud / 'releases' / 'test-v1'
        self.release.mkdir(parents=True)
        self.script = self.release / 'full-backup.mjs'
        self.script.write_text('// 合成候选，不执行此文件\n')
        self.manifest = self.release / 'release.json'
        self.manifest.write_text(json.dumps({'name':'olume-cloud','nodeMajor':22,'sourceDirty':False,
                                            'files':{'full-backup.mjs':hashlib.sha256(self.script.read_bytes()).hexdigest()}}))
        self.current = self.cloud / 'current'
        self.current.symlink_to(self.release)
        self.outputs = self.root / 'encrypted'
        self.outputs.mkdir(mode=0o700)
        self.node = self.root / 'node'
        self.node.write_text(FAKE_NODE)
        self.node.chmod(0o755)
        self.mode = self.root / 'mode'
        self.mode.write_text('ok')
        self.config = self.root / 'cloud.env'
        self.config.write_text('SYNTHETIC_CONFIG_NOT_READ_BY_WRAPPER')
        self.config.chmod(0o640)
        self.key = self.root / 'cold-backup.key'
        self.key.write_text('SYNTHETIC_KEY_NOT_READ_BY_WRAPPER')
        self.key.chmod(0o400)
        self.admin_uid = os.getuid()
        self.uid = self.admin_uid + 100
        self.gid = os.getgid() + 100
        for name, value in [('ROOT',self.cloud),('NODE',self.node),('CONFIG',self.config),('KEY',self.key),('BACKUPS',self.outputs)]:
            self.enter(patch.object(backup,name,value))
        self.trusted = self.enter(patch.object(backup,'trusted_path'))
        self.enter(patch.object(backup.pwd,'getpwnam',side_effect=lambda name: SimpleNamespace(pw_uid=self.uid if name=='olume' else self.admin_uid)))
        self.enter(patch.object(backup.grp,'getgrnam',return_value=SimpleNamespace(gr_gid=self.gid)))
        for name, value in [('getuid',self.uid),('geteuid',self.uid),('getgid',self.gid),('getegid',self.gid)]:
            self.enter(patch.object(backup.os,name,return_value=value))
        self.enter(patch.object(backup.sys,'platform','linux'))
        original = Path.lstat
        def installed(filename):
            info = original(filename)
            values = {name:getattr(info,name) for name in dir(info) if name.startswith('st_')}
            if filename in (self.current,self.config): values.update(st_uid=0,st_gid=self.gid)
            if filename in (self.outputs,self.key): values.update(st_uid=self.uid,st_gid=self.gid)
            return SimpleNamespace(**values)
        self.enter(patch.object(Path,'lstat',installed))

    def enter(self, context):
        value=context.__enter__()
        self.addCleanup(context.__exit__,None,None,None)
        return value

    def traces(self):
        file=self.root/'trace'
        return [json.loads(line) for line in file.read_text().splitlines()] if file.exists() else []

    def test_create_then_verify_same_release_clean_env_and_safe_summary(self):
        with patch.dict(os.environ,{'NODE_OPTIONS':'--require=/SYNTHETIC','LD_PRELOAD':'/SYNTHETIC','SYNTHETIC_SECRET':'never-inherit'}):
            result=backup.create_backup(['create'])
        self.assertEqual({key:result[key] for key in ('status','verified','files','bytes')}, {'status':'ok','verified':True,'files':3,'bytes':100})
        self.assertRegex(result['backupId'],r'^cold-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}$')
        self.assertEqual(list(self.outputs.iterdir()),[self.outputs/result['backupId']])
        first,second=self.traces()
        for trace in (first,second):
            self.assertEqual(trace['args'][0],str(self.script))
            self.assertEqual(trace['cwd'],'/')
            for key in ('NODE_OPTIONS','LD_PRELOAD','SYNTHETIC_SECRET'): self.assertNotIn(key,trace['env'])
            self.assertEqual(trace['args'][trace['args'].index('--key-file')+1],str(self.key))
        self.assertEqual(first['args'][1],'create')
        self.assertEqual(first['args'][first['args'].index('--release')+1],str(self.release))
        self.assertEqual(second['args'][1],'verify')
        self.assertEqual(first['args'][first['args'].index('--output')+1],second['args'][second['args'].index('--backup')+1])
        self.assertNotIn('SYNTHETIC',json.dumps(result))
        self.assertNotIn(str(self.root),json.dumps(result))

    def test_repeated_create_uses_distinct_new_directory(self):
        first=backup.create_backup(['create'])
        second=backup.create_backup(['create'])
        self.assertNotEqual(first['backupId'],second['backupId'])
        self.assertEqual(len(list(self.outputs.iterdir())),2)

    def test_only_exact_create_and_olume_identity_are_accepted(self):
        for args in ([],['restore'],['verify'],['create','extra'],['create','--output','/tmp/anything']):
            with self.assertRaisesRegex(backup.BackupError,'INVALID_COMMAND'): backup.preflight(args)
        for identity in (0,self.uid+1):
            with patch.object(backup.os,'getuid',return_value=identity),patch.object(backup.os,'geteuid',return_value=identity):
                with self.assertRaisesRegex(backup.BackupError,'OLUME_IDENTITY_REQUIRED'): backup.preflight(['create'])
        with patch.object(backup.os,'getegid',return_value=0):
            with self.assertRaisesRegex(backup.BackupError,'OLUME_IDENTITY_REQUIRED'): backup.preflight(['create'])
        self.assertEqual(self.traces(),[])

    def test_current_cannot_escape_or_use_linked_release(self):
        for target in (self.root/'outside',self.cloud/'releases/../outside'):
            self.current.unlink()
            self.current.symlink_to(target)
            with self.assertRaisesRegex(backup.BackupError,'CURRENT_NOT_APPROVED'): backup.preflight(['create'])
        self.current.unlink()
        linked=self.cloud/'releases/linked'
        linked.symlink_to(self.release)
        self.current.symlink_to(linked)
        with self.assertRaisesRegex(backup.BackupError,'RELEASE_NOT_APPROVED'): backup.preflight(['create'])

    def test_manifest_or_tool_digest_must_match(self):
        self.script.write_text('changed')
        with self.assertRaisesRegex(backup.BackupError,'BACKUP_TOOL_DIGEST_MISMATCH'): backup.preflight(['create'])
        self.manifest.write_text('{"name":"olume-cloud","nodeMajor":22,"sourceDirty":true,"files":{}}')
        with self.assertRaisesRegex(backup.BackupError,'INVALID_RELEASE'): backup.preflight(['create'])
        self.assertEqual(self.traces(),[])

    def test_private_key_config_and_output_modes_are_required(self):
        for filename,mode,restore in ((self.key,0o640,0o400),(self.config,0o666,0o640),(self.outputs,0o770,0o700)):
            filename.chmod(mode)
            with self.assertRaises(backup.BackupError): backup.preflight(['create'])
            filename.chmod(restore)
        self.key.unlink()
        self.key.symlink_to(self.config)
        with self.assertRaisesRegex(backup.BackupError,'PRIVATE_FILE_NOT_APPROVED'): backup.preflight(['create'])
        self.key.unlink()
        os.link(self.config,self.key)
        with self.assertRaisesRegex(backup.BackupError,'PRIVATE_FILE_NOT_APPROVED'): backup.preflight(['create'])
        self.assertEqual(self.traces(),[])

    def test_create_failure_has_fixed_code_and_never_verifies(self):
        self.mode.write_text('fail-create')
        with self.assertRaisesRegex(backup.BackupError,'BACKUP_CREATE_FAILED') as caught: backup.create_backup(['create'])
        self.assertEqual(caught.exception.details['cliExitCode'],7)
        self.assertEqual(len(self.traces()),1)
        self.assertNotIn('SYNTHETIC',json.dumps(caught.exception.details))

    def test_verify_failure_keeps_backup_and_never_deletes_or_restores(self):
        self.mode.write_text('fail-verify')
        with self.assertRaisesRegex(backup.BackupError,'BACKUP_VERIFY_FAILED') as caught: backup.create_backup(['create'])
        self.assertEqual(caught.exception.details['cliExitCode'],7)
        self.assertTrue((self.outputs/caught.exception.details['backupId']/'COMPLETE').exists())
        self.assertEqual([trace['args'][1] for trace in self.traces()],['create','verify'])

    def test_empty_malformed_huge_or_invalid_counts_never_succeed(self):
        for mode in ('empty','malformed','huge','boolean'):
            self.mode.write_text(mode)
            with self.assertRaisesRegex(backup.BackupError,'INVALID_BACKUP_RESULT'): backup.create_backup(['create'])

    def test_verify_counts_must_equal_create_counts(self):
        self.mode.write_text('mismatch')
        with self.assertRaisesRegex(backup.BackupError,'BACKUP_RESULT_MISMATCH'): backup.create_backup(['create'])

    def test_timeout_terminates_owned_process_without_lock_cleanup(self):
        self.mode.write_text('timeout')
        marker = self.root / 'service.lock'
        marker.write_text('SYNTHETIC existing lock')
        with patch.object(backup,'TIMEOUT',0.2):
            with self.assertRaisesRegex(backup.BackupError,'BACKUP_TIMEOUT'): backup.create_backup(['create'])
        self.assertEqual(marker.read_text(),'SYNTHETIC existing lock')
        for trace in self.traces():
            with self.assertRaises(ProcessLookupError): os.kill(trace['pid'],0)


class BoundaryTests(unittest.TestCase):
    def test_trusted_paths_reject_wrong_owners_modes_links_and_hardlinks(self):
        for mode,uid,links in ((stat.S_IFREG|0o644,501,1),(stat.S_IFREG|0o664,0,1),(stat.S_IFLNK|0o777,0,1),(stat.S_IFREG|0o644,0,2)):
            info=SimpleNamespace(st_mode=mode,st_uid=uid,st_nlink=links)
            with patch.object(Path,'lstat',return_value=info):
                with self.assertRaises(backup.BackupError): backup.trusted_path(Path('/fixed/release'))

    def test_cli_invalid_args_never_echoes_secrets(self):
        result=subprocess.run([sys.executable,'-I',str(SCRIPT),'create','SYNTHETIC_SECRET'],capture_output=True,text=True)
        self.assertEqual(result.returncode,1)
        self.assertEqual(result.stdout,'')
        self.assertEqual(json.loads(result.stderr),{'status':'error','code':'INVALID_COMMAND'})

    def test_sudoers_only_delegates_fixed_create_as_olume(self):
        filename=SCRIPT.with_name('olume-admin.sudoers.example')
        text=filename.read_text()
        self.assertIn('Cmnd_Alias OLUME_COLD_BACKUP = /usr/local/libexec/olume-cloud-backup create\n',text)
        self.assertIn('olume-admin ALL=(olume) NOPASSWD: NOSETENV: OLUME_COLD_BACKUP',text)
        result=subprocess.run(['/usr/sbin/visudo','-c','-f',str(filename)],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)


if __name__=='__main__':
    unittest.main(verbosity=2)
