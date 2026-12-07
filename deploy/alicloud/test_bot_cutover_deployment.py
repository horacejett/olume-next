import importlib.util
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


D = Path(__file__).resolve().parent


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, D / file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


wrapper = module('cutover_deploy', 'bot-cutover-deployment.py')
preparer = module('cutover_prepare', 'prepare-bot-worker-install.py')


class CutoverDeploymentTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.stage = Path(directory.name).resolve()
        self.site = self.stage / 'live.conf'
        self.link = self.stage / 'enabled.conf'
        self.link.symlink_to(self.site)
        self.pause = self.stage / 'pause'
        self.old = self.stage / 'old'
        self.new = self.stage / 'new'
        self.current = self.old
        self.switches = []
        self.installs = 0
        for mode in ('original', 'bot'):
            (self.stage / f'nginx.direct-{mode}.conf').write_text('direct-' + mode)
            (self.stage / f'nginx.{mode}.conf').write_text('gate-' + mode)
        self.site.write_text('direct-original')
        self.plan = {'oldRelease': 'old', 'oldManifest': 'old-manifest', 'release': 'new', 'manifest': 'new-manifest', 'files': {}}
        self.ops = SimpleNamespace(SITE=self.site, SITE_LINK=self.link, trusted=lambda _: None,
                                   regular=Path.read_bytes, require=preparer.require, atomic=self.atomic,
                                   current_path=lambda: self.current, verify_release=lambda name, _: self.stage / name,
                                   nginx_reload=lambda: self.switches.append(self.site.read_text()),
                                   install=self.install, rollback=lambda *args: None,
                                   bot_health=lambda: None, status=lambda *args: None)

    def atomic(self, address, content, *args):
        address.write_bytes(content)

    def install(self, *args):
        self.assertTrue(self.pause.exists())
        self.assertEqual(self.site.read_text(), 'gate-original')
        self.installs += 1
        self.current = self.new
        self.site.write_text('gate-bot')

    def run_with(self, worker_error=None, proof_error=None):
        with (patch.object(wrapper, 'PAUSE', self.pause), patch.object(wrapper, 'verify_gate', return_value=(30, 40)),
              patch.object(wrapper, 'check_quiet'), patch.object(wrapper, 'pin_account'),
              patch.object(wrapper, 'unit_identity', return_value=(12, 34)), patch.object(wrapper, 'workers', return_value={90: 91}),
              patch.object(wrapper, 'wait_worker_departure', side_effect=worker_error),
              patch.object(wrapper, 'prove_drained', side_effect=proof_error)):
            wrapper.deploy(self.stage, self.ops, self.plan, 'install')

    def test_old_worker_timeout_recovers_original_and_leaves_install_untouched(self):
        with self.assertRaisesRegex(ValueError, 'NGINX_OLD_WORKERS_ACTIVE'):
            self.run_with(worker_error=ValueError('NGINX_OLD_WORKERS_ACTIVE'))
        self.assertEqual(self.switches, ['gate-original', 'direct-original'])
        self.assertFalse(self.pause.exists())
        self.assertEqual(self.installs, 0)

    def test_late_issuance_unpauses_before_restoring_original_without_install(self):
        with self.assertRaisesRegex(ValueError, 'LEGACY_AUTH_NOT_QUIET'):
            self.run_with(proof_error=ValueError('LEGACY_AUTH_NOT_QUIET'))
        self.assertEqual(self.switches, ['gate-original', 'direct-original'])
        self.assertFalse(self.pause.exists())
        self.assertEqual(self.installs, 0)

    def test_success_leaves_a_direct_site_and_releases_waiters(self):
        self.run_with()
        self.assertEqual(self.switches, ['gate-original', 'direct-bot'])
        self.assertEqual(self.installs, 1)
        self.assertFalse(self.pause.exists())

    def test_rolled_back_phase_retains_the_original_failure(self):
        def fail(*args):
            raise ValueError('ACCOUNT_SNAPSHOT_DEADLINE')

        self.ops.install = fail
        with self.assertRaisesRegex(ValueError, 'ACCOUNT_SNAPSHOT_DEADLINE'):
            self.run_with()
        self.assertEqual(self.switches, ['gate-original', 'direct-original'])
        self.assertFalse(self.pause.exists())


def test_renderer():
    anchor = b'    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n'
    fixture = b'olume_cutover_auth_log\n' + anchor
    rendered = preparer.transit_nginx(fixture)
    assert anchor in rendered
    assert rendered.count(b'proxy_pass http://127.0.0.1:8794;') == 5
    assert rendered.count(b'proxy_next_upstream off;') == 5
    for path in preparer.AUTH_TRANSIT_ROUTES:
        assert b'location = ' + path.encode() + b' {' in rendered


class RendererTest(unittest.TestCase):
    def test_scopes_proxy_to_exact_auth_routes(self):
        test_renderer()

    def test_rejects_existing_exact_route(self):
        fixture = (b'olume_cutover_auth_log\n    location = /api/auth/token {\n    }\n'
                   b'    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n')
        with self.assertRaisesRegex(ValueError, 'NGINX_AUTH_TRANSIT_ROUTE_CONFLICT'):
            preparer.transit_nginx(fixture)


class IssuanceProofTest(unittest.TestCase):
    def test_original_worker_retirement_requires_full_window(self):
        started = 1796638800000
        retired = 1796639218588
        observer = SimpleNamespace(WINDOW_MS=306_000, summarize=lambda *args: {'noCompletedIssuanceInWindow': True})
        values = {wrapper.OBSERVATION: f'{started} 77\n'.encode(),
                  wrapper.ORIGINAL_WORKERS_RETIRED: f'{retired}\n'.encode()}
        ops = SimpleNamespace(trusted=lambda _: None, regular=lambda address, _: values[address], require=preparer.require)
        with (patch.object(wrapper, 'load', return_value=observer),
              patch.object(wrapper.time, 'time_ns', return_value=(retired + 305_999) * 1_000_000)):
            with self.assertRaisesRegex(ValueError, 'ORIGINAL_WORKERS_RETIREMENT_NOT_STABLE'):
                wrapper.check_quiet(D, ops)
        with (patch.object(wrapper, 'load', return_value=observer),
              patch.object(wrapper.time, 'time_ns', return_value=(retired + 306_000) * 1_000_000)):
            wrapper.check_quiet(D, ops)
