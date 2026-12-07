import hashlib
import importlib.util
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


DIRECTORY = Path(__file__).resolve().parent


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, DIRECTORY / file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


drain = module('cutover_drain', 'bot-cutover-drain.py')
preparer = module('cutover_prepare', 'prepare-bot-worker-install.py')


class AsyncCutoverDrainTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.stage = Path(directory.name).resolve()
        self.original = self.stage / 'original'
        self.site = self.stage / 'live'
        self.link = self.stage / 'enabled'
        self.link.symlink_to(self.site)
        self.pause = self.stage / 'pause'
        self.route = self.stage / 'route-live'
        self.record = self.stage / 'record.json'
        patcher = patch.multiple(drain, ROUTE=self.route, RECORD=self.record)
        patcher.start()
        self.addCleanup(patcher.stop)
        boot = patch.object(drain, 'boot', return_value='fixture-boot')
        boot.start()
        self.addCleanup(boot.stop)
        (self.stage / 'artifact.json').write_bytes(b'pinned payload')
        (self.stage / 'nginx.original.conf').write_bytes(b'prepared-edge')
        (self.stage / 'nginx.direct-original.conf').write_bytes(b'original-edge')
        self.site.write_bytes(b'original-edge')
        self.timer = False
        self.account = (23, 24)
        self.master = (100, 540)
        self.workers = {444: 777, 445: 778}
        self.plan = {'oldRelease': 'original', 'oldManifest': 'original-digest'}
        self.pins = []
        self.ops = SimpleNamespace(SITE=self.site, SITE_LINK=self.link, require=preparer.require, trusted=lambda path: path.stat(),
                                   regular=lambda path, limit=None: path.read_bytes(), atomic=lambda path, data, mode: path.write_bytes(data),
                                   digest=lambda data: hashlib.sha256(data).hexdigest(), verify_release=lambda *args: self.original,
                                   current_path=lambda: self.original, command=self.start_timer, service=self.service, ctl=self.stop_timer)
        self.control = SimpleNamespace(PAUSE=self.pause, verify_gate=lambda *args: (33, 34), pin_account=self.pin,
                                       unit_identity=lambda ops, unit: self.master if unit == 'nginx.service' else self.account,
                                       workers=lambda master: self.workers, set_site=lambda ops, data: self.site.write_bytes(data),
                                       identity=lambda pid: self.workers.get(pid))

    def service(self, name):
        return {'ActiveState': 'active' if self.timer else 'inactive'}

    def start_timer(self, args, timeout):
        self.timer = True

    def stop_timer(self, action, timer):
        self.timer = False

    def pin(self, ops):
        self.pins.append(self.account)
        return self.account

    def prepare(self):
        drain.prepare(self.stage, self.ops, self.plan, self.control)
        return drain.read(self.ops)

    def test_prepare_retains_original_workers_and_reentry_cannot_reset_them(self):
        initial = self.prepare()
        self.assertTrue(self.route.exists())
        self.assertTrue(self.timer)
        self.assertFalse(self.pause.exists())
        self.assertEqual(self.site.read_bytes(), b'prepared-edge')
        self.assertEqual(initial['workers'], [[444, 777], [445, 778]])
        self.workers = {445: 778, 500: 1200}
        with self.assertRaisesRegex(ValueError, 'CUTOVER_DRAIN_ALREADY_PENDING'):
            self.prepare()
        with self.assertRaisesRegex(ValueError, 'CUTOVER_DRAIN_WORKERS_STILL_ACTIVE'):
            drain.before_install(self.stage, self.ops, self.control)
        self.assertEqual(drain.read(self.ops), initial)
        self.workers = {445: 1550, 500: 1200}
        self.assertEqual(drain.before_install(self.stage, self.ops, self.control), initial)

    def test_watch_transparently_repins_recovered_account_without_resetting_workers(self):
        initial = self.prepare()
        self.account = (25, 26)
        drain.watch(self.stage, self.ops, self.plan, self.control)
        after = drain.read(self.ops)
        self.assertEqual(after['account'], [25, 26])
        self.assertEqual(after['workers'], initial['workers'])
        self.assertEqual(after['deadline'], initial['deadline'])
        self.assertTrue(self.route.exists())
        self.assertEqual(self.pins, [(23, 24), (25, 26)])

    def test_watch_expiry_restores_exact_direct_site_after_idle_time(self):
        initial = self.prepare()
        with patch.object(drain.time, 'monotonic_ns', return_value=initial['deadline']):
            drain.watch(self.stage, self.ops, self.plan, self.control)
        self.assertFalse(self.route.exists())
        self.assertFalse(self.timer)
        self.assertEqual(self.site.read_bytes(), b'original-edge')
        self.assertEqual(drain.read(self.ops)['workers'], initial['workers'])
        self.assertEqual(drain.read(self.ops)['phase'], 'cancelled')

    def test_unverified_account_uses_direct_route_until_old_recovery(self):
        self.prepare()
        self.account = (25, 26)
        def fail(*args):
            raise ValueError('HEALTH_CHECK_FAILED')
        self.control.pin_account = fail
        with self.assertRaisesRegex(ValueError, 'HEALTH_CHECK_FAILED'):
            drain.watch(self.stage, self.ops, self.plan, self.control)
        self.assertFalse(self.route.exists())
        self.assertEqual(self.site.read_bytes(), b'original-edge')

    def test_reboot_marker_absence_conditions_production_http_direct_fallback(self):
        view = preparer.transit_nginx(b'olume_cutover_auth_log\n    location / {\n'
                                     b'        proxy_pass http://127.0.0.1:8787;\n    }\n', async_drain=True)
        self.assertEqual(view.count(b'if (-f /run/olume-bot-cutover/route-live)'), 5)
        self.assertEqual(view.count(b'set $olume_cutover_peer http://127.0.0.1:8787;'), 5)
        self.assertEqual(view.count(b'set $olume_cutover_peer http://127.0.0.1:8794;'), 5)
