import importlib.util
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch


directory = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('prepare_cloud_recovery', directory / 'prepare-cloud-recovery.py')
preparer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preparer)


class RecoveryBaselineTest(unittest.TestCase):
    source = 'a9' * 20
    release_id = '0.1.49-a9a9a9a9'

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.release = Path(temporary.name)
        manifest_files = {}
        for name in ('start.mjs', 'apps/account-service/src/cloud-server.mjs'):
            file = self.release / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text('export {};\n', encoding='utf-8')
            manifest_files[name] = preparer.sha(file.read_bytes())
        self.manifest = self.release / 'release.json'
        self.manifest.write_text(json.dumps({'name': 'olume-cloud', 'version': '0.1.49', 'sourceDirty': False,
            'sourceCommit': self.source, 'nodeMajor': 22, 'files': manifest_files}), encoding='utf-8')
        self.unit = self.release / 'olume-cloud.service'
        self.unit.write_bytes((directory / 'olume-cloud.service').read_bytes())

    def test_binds_both_files_to_verified_build_and_unit(self):
        baseline = preparer.approved_baseline(self.release_id, self.release, self.unit)

        def from_checkout(args, **_):
            if args[1] == 'rev-parse':
                return f'{self.source}\n'.encode()
            return (directory / args[-1].rsplit('/', 1)[1]).read_bytes()

        archive = self.release / 'recover.tar'
        with patch.object(preparer.subprocess, 'check_output', from_checkout):
            summary = preparer.prepare(archive, baseline)
        with tarfile.open(archive) as bundle:
            package_manifest = json.load(bundle.extractfile('manifest.json'))
            recoverer = bundle.extractfile(preparer.RECOVERER).read()
            installer = bundle.extractfile(preparer.INSTALLER).read()
        self.assertEqual(package_manifest['accountBaseline'], baseline)
        self.assertEqual(preparer.sha(installer), summary['installerSha256'])
        self.assertEqual(preparer.sha(recoverer), package_manifest['files'][preparer.RECOVERER])
        self.assertIn(b"RELEASE = '0.1.49-a9a9a9a9'", installer)
        self.assertIn(b"EXPECTED_VERSION = '0.1.49'", recoverer)
        self.assertIn(baseline['manifestSha256'].encode(), installer)
        self.assertIn(baseline['accountUnitSha256'].encode(), recoverer)

    def test_rejects_wrong_release_name_and_tampered_files(self):
        with self.assertRaisesRegex(ValueError, '发布目录名'):
            preparer.approved_baseline('0.1.49-00000000', self.release, self.unit)
        (self.release / 'start.mjs').write_text('new bytes', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '摘要不匹配'):
            preparer.approved_baseline(self.release_id, self.release, self.unit)

    def test_accepts_the_nine_character_release_id_used_by_bot_installer(self):
        release_id = '0.1.49-' + self.source[:9]
        self.assertEqual(preparer.approved_baseline(release_id, self.release, self.unit)['releaseId'], release_id)

    def test_rejects_conflicting_service_restart_policy(self):
        self.unit.write_text(self.unit.read_text().replace('Restart=no', 'Restart=always'), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '单写者'):
            preparer.approved_baseline(self.release_id, self.release, self.unit)

    def test_refuses_build_with_symbolic_link_in_manifest_path(self):
        apps = self.release / 'apps'
        apps.rename(self.release / 'other-apps')
        apps.symlink_to(self.release / 'other-apps', target_is_directory=True)
        with self.assertRaisesRegex(ValueError, '符号链接'):
            preparer.approved_baseline(self.release_id, self.release, self.unit)
