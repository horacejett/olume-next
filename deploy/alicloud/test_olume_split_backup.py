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
        (self.bot / 'objects/bytes/audio-fixture').write_bytes(b'latest audio bytes')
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


if __name__ == '__main__':
    unittest.main()
