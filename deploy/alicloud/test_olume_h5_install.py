import importlib.util
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('install_h5', Path(__file__).with_name('install-olume-h5.py'))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class H5InstallerTest(unittest.TestCase):
    def test_mobile_profile_keeps_legacy_site_and_isolates_tls_and_listener(self):
        base = Path(__file__).parent
        generate = runpy.run_path(str(base / 'prepare-olume-h5-mobile.py'))['render']
        source = (base / 'install-olume-h5.py').read_text()
        mobile = {}
        exec(compile(generate(source), 'install-olume-h5-m.py', 'exec'), mobile)
        with patch.dict(mobile, {'CANDIDATE': base / 'nginx-h5-cloud.conf'}):
            site = mobile['fixed_site']()
        self.assertIn(b'server_name m.olume.cn;', site)
        self.assertIn(b'http://127.0.0.1:4181;', site)
        self.assertIn(b'/etc/letsencrypt-olume-h5-m/live/m.olume.cn/fullchain.pem', site)
        self.assertNotIn(b'h5.olume.cn', site)
        self.assertIn(b'OLUME_H5_TEXT_SEND=0', mobile['UNITS']['olume-h5-m.service'])
        self.assertNotEqual(mobile['SITE'], installer.SITE)
        self.assertNotEqual(mobile['LINK'], installer.LINK)
        probe = Mock()
        with patch.dict(mobile, {'active': lambda unit: True, 'probe': probe}):
            mobile['baseline']()
        probe.assert_called_with('h5.olume.cn', '/api/olume-pilot/session', 401)

    def test_reload_wait_accepts_only_the_new_virtual_host(self):
        default_redirect = RuntimeError('Unexpected HTTP 301 for h5.olume.cn/')
        check = Mock(side_effect=[default_redirect, default_redirect, None])
        with patch.object(installer.time, 'sleep') as pause:
            installer.wait_ready(check)
            self.assertEqual(check.call_count, 3)
            self.assertEqual(pause.call_count, 2)
        with self.assertRaisesRegex(RuntimeError, 'Unexpected HTTP 301'):
            installer.wait_ready(Mock(side_effect=default_redirect), timeout=0)

    def test_reuse_pinned_existing_account_without_changes(self):
        account = 'a' * 32
        with tempfile.TemporaryDirectory() as scratch:
            base = Path(scratch)
            source = base / 'existing'
            target = base / 'independent'
            renewal = source / 'renewal/c.olume.cn.conf'
            renewal.parent.mkdir(parents=True)
            renewal.write_text(f'[renewalparams]\naccount = {account}\nserver = {installer.ACME_SERVER}\n')
            account_dir = source / installer.ACME_ACCOUNTS / account
            account_dir.mkdir(parents=True)
            names = ('private_key.json', 'meta.json', 'regr.json')
            for name in names:
                (account_dir / name).write_text(name)

            def synthetic_directory(path, mode=0o700, create=False):
                if create:
                    path.mkdir(mode=mode, exist_ok=True)
                self.assertTrue(path.is_dir())

            with patch.multiple(installer, EXISTING_CERT_CONFIG=source, CERT_CONFIG=str(target),
                                account_file=lambda path: path.read_bytes(), root_directory=synthetic_directory):
                self.assertEqual(installer.reuse_acme_account(), account)
                self.assertEqual(installer.reuse_acme_account(), account)
                for name in names:
                    file = target / installer.ACME_ACCOUNTS / account / name
                    self.assertEqual(file.read_text(), name)
                    self.assertEqual(file.stat().st_mode & 0o777, 0o600)
                    self.assertEqual((account_dir / name).read_text(), name)
                renewal.write_text(f'[renewalparams]\naccount = {account}\nserver = https://acme.example.invalid\n')
                with self.assertRaisesRegex(RuntimeError, 'existing production'):
                    installer.reuse_acme_account()

    def test_certbot_only_uses_existing_account_and_independent_dirs(self):
        account = 'a' * 32
        with tempfile.TemporaryDirectory() as scratch:
            with patch.object(installer, 'CERT_CONFIG', scratch), patch.object(installer, 'run') as run:
                self.assertTrue(installer.issue(account))
                args = run.call_args.args
                self.assertEqual(args[:2], (installer.CERT, 'certonly'))
                self.assertEqual(args[args.index('--account') + 1], account)
                self.assertIn('/etc/letsencrypt-olume-h5', args)
                self.assertFalse(set(args) & {'register', '--agree-tos', '--register-unsafely-without-email'})
                self.assertNotIn('/etc/letsencrypt', args)

    def test_restart_with_working_site_does_not_replace_it_or_issue_again(self):
        tls = b'fixed tls'
        existing = tls, True, installer.UNITS.copy(), {
            installer.H5_UNIT: (True, True), installer.TIMER: (True, True),
        }
        with patch.multiple(installer, snapshot=lambda _: existing, reuse_acme_account=lambda: 'test',
                            read_release=lambda: {}, publish_files=lambda _: None, probe=lambda *a, **k: None,
                            check_h5_listener=lambda: None, baseline=lambda: None, run=lambda *args: None), \
                patch.object(installer, 'issue', return_value=False) as issue, \
                patch.object(installer, 'restore_site') as site, patch.object(installer, 'write') as write:
            installer.install(tls)
            issue.assert_called_once_with('test')
            site.assert_not_called()
            write.assert_not_called()

    def test_failure_restores_only_the_h5_site_and_units(self):
        tls = b'fixed tls'
        files = dict.fromkeys(installer.UNITS)
        states = {name: (False, False) for name in (installer.H5_UNIT, installer.TIMER)}
        initial = (None, False, files, states)
        def probe(host, _path, _status, port=443, headers=()):
            if host == installer.DOMAIN and port == 443:
                raise RuntimeError('synthetic final TLS failure')

        with patch.multiple(installer, snapshot=lambda _: initial, read_release=lambda: {},
                            publish_files=lambda _: None, issue=lambda _: True, check_h5_listener=lambda: None,
                            reuse_acme_account=lambda: 'test', probe=probe, run=lambda *args: None,
                            write=lambda *args: None, wait_ready=lambda check: check()), \
                patch.object(installer, 'restore_site') as site, \
                patch.object(installer, 'restore_units') as units:
            with self.assertRaisesRegex(RuntimeError, 'synthetic final TLS failure'):
                installer.install(tls)
            self.assertEqual(site.call_args_list[0].args, (installer.BOOTSTRAP, True))
            self.assertEqual(site.call_args_list[1].args, (tls, True))
            self.assertEqual(site.call_args_list[2].args, (None, False))
            units.assert_called_once_with(files, states)


if __name__ == '__main__':
    unittest.main()
