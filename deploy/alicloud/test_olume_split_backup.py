import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch


spec = importlib.util.spec_from_file_location('split_backup', Path(__file__).with_name('olume-split-backup.py'))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class SplitBackup(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.account = self.root / 'account'
        self.bot = self.root / 'bot'
        self.snapshot = self.root / 'snapshot'
        for directory in (self.account, self.bot, self.bot / 'objects', self.bot / 'objects/bytes'):
            directory.mkdir(mode=0o700)
        for name in ('state.sqlite', 'objects/state.sqlite'):
            filename = self.bot / name
            with sqlite3.connect(filename) as conn:
                conn.execute('CREATE TABLE fixture (entry TEXT)')
                conn.execute("INSERT INTO fixture VALUES ('latest entry')")
            filename.chmod(0o600)
        (self.account / 'state.enc').write_bytes(b'account fixture')
        (self.account / 'state.enc').chmod(0o600)
        (self.bot / 'objects/bytes/audio-fixture').write_bytes(b'latest audio bytes')
        (self.bot / 'objects/bytes/audio-fixture').chmod(0o600)
        login = self.account / 'account-login-flow'
        login.mkdir(mode=0o700)
        (login / 'flow.sqlite3').write_bytes(b'ephemeral login fixture')
        (self.bot / '.writer.lock').write_bytes(b'stale fixture')
        (self.bot / 'state.json').write_bytes(b'previous BOT snapshot')
        self.owner = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid())

    def test_quiesces_both_writers_and_preserves_account_latest_rows_and_media(self):
        events = []

        def copy(args, *, timeout):
            self.assertEqual(events, [('stop', *reversed(backup.UNITS)), ('writers', 'stopped')])
            self.assertGreater(timeout, 0)
            shutil.copyfile(args[-2], args[-1])

        with (patch.object(backup, 'ACCOUNT_DATA', self.account), patch.object(backup, 'BOT_DATA', self.bot),
              patch.object(backup, 'systemctl', side_effect=lambda *args: events.append(args)),
              patch.object(backup, 'assert_services', side_effect=lambda mode: events.append(('writers', mode))),
              patch.object(backup, 'ready', side_effect=lambda: events.append(('ready',))),
              patch.object(backup, 'command', side_effect=copy)):
            size = backup.snapshot_writers(self.snapshot, self.owner, self.owner)

        self.assertEqual(events, [('stop', *reversed(backup.UNITS)), ('writers', 'stopped'),
                                  ('start', *backup.UNITS), ('ready',)])
        self.assertGreater(size, 0)
        self.assertEqual((self.snapshot / 'state.enc').read_bytes(), b'account fixture')
        self.assertEqual((self.snapshot / 'companions/objects/bytes/audio-fixture').read_bytes(), b'latest audio bytes')
        for name in ('state.sqlite', 'objects/state.sqlite'):
            with sqlite3.connect(self.snapshot / 'companions' / name) as conn:
                self.assertEqual(conn.execute('SELECT entry FROM fixture').fetchone(), ('latest entry',))
        self.assertFalse((self.snapshot / 'account-login-flow').exists())
        self.assertFalse((self.snapshot / 'companions/.writer.lock').exists())
        self.assertFalse((self.snapshot / 'companions/state.json').exists())
        self.assertEqual((self.bot / '.writer.lock').read_bytes(), b'stale fixture')
        self.assertEqual((self.bot / 'state.json').read_bytes(), b'previous BOT snapshot')

    def test_active_writer_or_sqlite_journal_prevents_copy_and_restarts_both(self):
        for writer_error, journal in ((ValueError('WRITER_ACTIVE'), False), (None, True)):
            with self.subTest(writer_error=writer_error, journal=journal):
                if journal:
                    (self.bot / 'objects/state.sqlite-wal').touch()
                with (patch.object(backup, 'ACCOUNT_DATA', self.account), patch.object(backup, 'BOT_DATA', self.bot),
                      patch.object(backup, 'systemctl') as systemctl, patch.object(backup, 'ready') as ready,
                      patch.object(backup, 'capture_volume') as capture,
                      patch.object(backup, 'assert_services', side_effect=writer_error)):
                    with self.assertRaisesRegex(ValueError, 'WRITER_ACTIVE|SQLITE_NOT_COLD'):
                        backup.snapshot_writers(self.snapshot, self.owner, self.owner)
                    capture.assert_not_called()
                    self.assertEqual(systemctl.call_args_list, [call('stop', *reversed(backup.UNITS)),
                                                               call('start', *backup.UNITS)])
                    ready.assert_called_once_with()

    def test_symlink_and_expired_snapshot_are_rejected(self):
        (self.account / 'foreign').symlink_to(self.bot / 'state.sqlite')
        with self.assertRaisesRegex(ValueError, 'SOURCE_ENTRY_UNAPPROVED'):
            backup.capture_volume(self.account, self.snapshot, self.owner.pw_uid, self.owner, time.monotonic() + 5)
        with self.assertRaisesRegex(ValueError, 'SNAPSHOT_DEADLINE'):
            backup.capture_volume(self.account, self.snapshot, self.owner.pw_uid, self.owner, time.monotonic() - 1)

    def test_encryption_uses_original_config_and_checks_counts(self):
        def reply(args, *, timeout):
            self.assertEqual(timeout, 3600)
            self.assertIn(str(backup.KEY), args)
            count = 6
            if 'create' in args:
                self.assertEqual(args[args.index('--config') + 1], str(backup.CONFIG))
                self.assertEqual(args[args.index('--snapshot-data') + 1], str(self.snapshot))
            elif mismatch:
                count = 5
            return json.dumps({'status': 'ok', 'operation': args[6], 'files': count, 'bytes': 1024}).encode()

        for mismatch in (False, True):
            with patch.object(backup, 'command', side_effect=reply):
                if mismatch:
                    with self.assertRaisesRegex(ValueError, 'BACKUP_VERIFICATION_FAILED'):
                        backup.encrypt_snapshot(self.account, self.root / 'full-backup.mjs', self.snapshot)
                else:
                    result = backup.encrypt_snapshot(self.account, self.root / 'full-backup.mjs', self.snapshot)
                    self.assertTrue(result['verified'])
                    self.assertEqual(result['files'], 6)


class BotReleaseManifests(unittest.TestCase):
    baseline = '0.1.49-f787524ba'
    next_release = '0.1.49-66dd629d0'
    latest = '0.1.50-123456789'

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.installed = self.root / 'installed'
        self.installed.mkdir()
        self.files = {}
        for name in sorted(backup.BOT_REQUIRED_FILES | {'worker/licenses/zod/LICENSE'}):
            file = self.installed / name.removeprefix('worker/')
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(name.encode())
            self.files[name] = self.digest(name.encode())
        patches = patch.multiple(backup, BOT_STAGES=self.root, regular=self.read_fixture)
        patches.start()
        self.addCleanup(patches.stop)
        self.anchor_stage, self.anchor = self.write_stage('transition', self.baseline, {
            'previous': '0.1.49-f787524b', 'previousManifest': 'a' * 64, 'previousInstaller': 'b' * 64,
        })

    @staticmethod
    def digest(value):
        return backup.sha256(value).hexdigest()

    def read_fixture(self, file, *_args, **_kwargs):
        self.assertEqual(file.resolve(), file)
        return file.read_bytes()

    def write_stage(self, kind, release, fields):
        stage, installer = backup.bot_stage(kind, release)
        stage.mkdir(exist_ok=True)
        payload = {
            'schemaVersion': 1, 'release': release, 'releaseManifest': 'c' * 64,
            'files': self.files, **fields,
        }
        raw = json.dumps(payload).encode()
        script = b'synthetic approved installer'
        (stage / 'artifact.json').write_bytes(raw)
        (stage / installer).write_bytes(script)
        return stage, {'release': release, 'manifest': self.digest(raw), 'installer': self.digest(script)}

    def write_update(self, release=None, prior=None, kind='transition', **overrides):
        prior = prior or self.anchor
        return self.write_stage('release', release or self.next_release, {
            'previous': prior['release'], 'previousManifest': prior['manifest'], 'previousInstaller': prior['installer'],
            'previousType': kind, 'sqliteBaseline': self.anchor, **overrides,
        })

    def test_accepts_first_sqlite_and_successive_same_sqlite_releases(self):
        backup.verify_bot_manifest(self.installed, self.baseline, self.anchor['manifest'])
        _, update = self.write_update()
        backup.verify_bot_manifest(self.installed, self.next_release, update['manifest'])
        _, latest = self.write_update(self.latest, update, 'release')
        backup.verify_bot_manifest(self.installed, self.latest, latest['manifest'])

    def test_rejects_sha_mismatch_invalid_kind_and_wrong_directory(self):
        stage, update = self.write_update()
        with self.assertRaisesRegex(ValueError, 'BOT_MANIFEST_CHANGED'):
            backup.verify_bot_manifest(self.installed, self.next_release, '0' * 64)
        conflicting = self.root / ('olume-bot-sqlite-' + self.next_release)
        conflicting.mkdir()
        with self.assertRaisesRegex(ValueError, 'BOT_STAGE_MISSING_OR_AMBIGUOUS'):
            backup.verify_bot_manifest(self.installed, self.next_release, update['manifest'])
        conflicting.rmdir()
        stage.rename(conflicting)
        with self.assertRaisesRegex(ValueError, 'BOT_MANIFEST_INVALID'):
            backup.verify_bot_manifest(self.installed, self.next_release, update['manifest'])
        conflicting.rename(stage)
        _, malformed = self.write_update(previousType='custom')
        with self.assertRaisesRegex(ValueError, 'BOT_PREVIOUS_STAGE_INVALID'):
            backup.verify_bot_manifest(self.installed, self.next_release, malformed['manifest'])

    def test_rejects_wrong_anchor_or_changed_installer(self):
        _, wrong = self.write_update(previousManifest='f' * 64)
        with self.assertRaisesRegex(ValueError, 'BOT_SQLITE_ANCHOR_MISMATCH'):
            backup.verify_bot_manifest(self.installed, self.next_release, wrong['manifest'])
        _, update = self.write_update()
        (self.anchor_stage / 'install-bot-sqlite.py').write_bytes(b'replaced')
        with self.assertRaisesRegex(ValueError, 'BOT_INSTALLER_CHANGED'):
            backup.verify_bot_manifest(self.installed, self.next_release, update['manifest'])

    def test_checks_all_worker_files_and_rejects_extra_or_traversing_entries(self):
        _, update = self.write_update()
        (self.installed / 'licenses/zod/LICENSE').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError, 'BOT_RELEASE_FILE_CHANGED'):
            backup.verify_bot_manifest(self.installed, self.next_release, update['manifest'])
        (self.installed / 'undeclared').touch()
        with self.assertRaisesRegex(ValueError, 'BOT_RELEASE_LAYOUT_CHANGED'):
            backup.verify_bot_manifest(self.installed, self.next_release, update['manifest'])
        _, malformed = self.write_update(files={**self.files, 'worker/licenses/../../../outside': 'f' * 64})
        with self.assertRaisesRegex(ValueError, 'BOT_RELEASE_PATH_INVALID'):
            backup.verify_bot_manifest(self.installed, self.next_release, malformed['manifest'])


if __name__ == '__main__':
    unittest.main()
