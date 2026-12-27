from pathlib import Path
import runpy
import unittest


HERE = Path(__file__).resolve().parent
module = runpy.run_path(str(HERE / 'bot-handoff-site.py'))
render = module['render']
digest = module['digest']


class HandoffSiteTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.site = module['baseline']()
        cls.desktop = (HERE / 'nginx-desktop-updates.conf').read_text()
        cls.candidate = render(cls.site, cls.desktop)

    def test_both_original_and_desktop_include_have_exact_receipts(self):
        self.assertEqual(digest(self.site), module['SITE_HASH'])
        self.assertEqual(digest(self.site.replace(module['INCLUDE'], '')), module['SPLIT_HASH'])
        self.assertEqual(digest(self.desktop), module['DESKTOP_HASH'])
        self.assertEqual(digest(self.candidate), '21d4f553deee979fba95e3de43feb22f5e90bcffabfc2e2ec6c6dae6e37654b6')

    def test_only_five_bot_locations_change_and_reversal_is_exact(self):
        self.assertEqual(self.candidate.count(module['CHECK']), 5)
        self.assertEqual(self.candidate.removeprefix(module['LANES']).replace(module['CHECK'], ''), self.site)
        for route in runpy.run_path(str(HERE / 'prepare-bot-worker-install.py'))['ROUTES']:
            self.assertIn('    location ' + route + ' {\n' + module['CHECK'] + module['PROXY'], self.candidate)
        self.assertNotIn('location = /api/plugin-uploads {', self.candidate)

    def test_legacy_profile_requires_no_snippet_and_original_exact_hash(self):
        original = self.site.replace(module['INCLUDE'], '')
        candidate = render(original, None)
        self.assertEqual(digest(candidate), 'be260691ee665ddb4e8f16b4504e14229089648aae063da3b989f9ed6e684144')
        self.assertEqual(self.candidate.replace(module['INCLUDE'], ''), candidate)
        for site, snippet in ((self.site, None), (original, self.desktop), (original + '\n', None)):
            with self.assertRaisesRegex(ValueError, 'SITE_MISMATCH'):
                render(site, snippet)

    def test_modified_original_duplicate_guard_or_unverified_snippet_rejected(self):
        for site in (self.site + '\n', self.candidate, self.site.replace('8793', '8794'),
                     self.site.replace(module['INCLUDE'], ''), self.site + module['INCLUDE']):
            with self.subTest(site=digest(site)), self.assertRaisesRegex(ValueError, 'SITE_MISMATCH'):
                render(site, self.desktop)
        with self.assertRaisesRegex(ValueError, 'DESKTOP_SNIPPET_MISMATCH'):
            render(self.site, self.desktop.replace('limit_rate 4m;', 'limit_rate 5m;'))

    def test_loopback_has_no_system_paths_or_site_logs(self):
        fixture = module['fixture'](self.candidate, self.desktop)
        self.assertEqual(fixture.count('listen '), 1)
        self.assertIn('listen 127.0.0.1:18793;', fixture)
        self.assertIn('access_log off;', fixture)
        self.assertIn('error_log /dev/null;', fixture)
        for name in ['/etc/', '/var/log/', '/run/', '/srv/', 'ssl_certificate']:
            self.assertNotIn(name, fixture)


if __name__ == '__main__':
    unittest.main()
