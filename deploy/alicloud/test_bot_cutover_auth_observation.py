import importlib.util
from pathlib import Path
import tempfile
import unittest

source = Path(__file__).with_name('bot-cutover-auth-observation.py')
spec = importlib.util.spec_from_file_location('observer', source)
observer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(observer)


class CutoverObservationTest(unittest.TestCase):
    now = 1_796_648_000_123

    def test_render_only_adds_filtered_route_metadata(self):
        original = observer.FORMAT_ANCHOR + b'server {\n' + observer.SITE_ANCHOR + b'}\n'
        rendered = observer.render(original)
        self.assertIn(observer.FORMAT_ANCHOR, rendered)
        self.assertIn(observer.SITE_ANCHOR, rendered)
        fields = next(line for line in rendered.splitlines() if line.startswith(b'log_format olume_cutover_auth'))
        self.assertEqual(fields, b"log_format olume_cutover_auth '$msec $olume_cutover_auth_kind $status $request_time';")
        self.assertIn(b'if=$olume_cutover_auth_log;', rendered)
        with self.assertRaisesRegex(ValueError, 'BASELINE_CHANGED'):
            observer.render(rendered)

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.log = Path(directory.name) / 'auth.log'
        self.log.touch()
        self.inode = self.log.stat().st_ino

    def sample(self, elapsed, entries=b''):
        self.log.write_bytes(entries)
        return observer.summarize(self.log, self.now - elapsed, self.inode, self.now)

    def test_short_window_and_recent_issuance_attempts_block_readiness(self):
        self.assertFalse(self.sample(observer.WINDOW_MS - 1)['completeWindow'])
        self.assertTrue(self.sample(observer.WINDOW_MS + 1000, b'1796648000.000 refresh 200 0.012\n')
                        ['noCompletedIssuanceInWindow'])
        report = self.sample(observer.WINDOW_MS + 1000, b'1796648000.123 browser_submit 499 0.100\n')
        self.assertEqual(report['recentSuccessfulIssuances'], 0)
        self.assertFalse(report['noCompletedIssuanceInWindow'])

    def test_rotation_and_partial_lines_fail_closed(self):
        with self.assertRaisesRegex(ValueError, 'RECORD_INCOMPLETE'):
            self.sample(observer.WINDOW_MS + 1000, b'1796648000.123 refresh 200 0.100')
        self.log.rename(self.log.with_suffix('.log.1'))
        self.log.touch()
        with self.assertRaisesRegex(ValueError, 'LOG_INVALID'):
            observer.summarize(self.log, self.now - observer.WINDOW_MS, self.inode, self.now)
