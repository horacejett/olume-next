import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch

spec = importlib.util.spec_from_file_location('handoff', Path(__file__).with_name('model-slot-handoff.py'))
handoff = importlib.util.module_from_spec(spec)
spec.loader.exec_module(handoff)


class ModelSlotHandoffTest(unittest.TestCase):
    def test_headroom_reserves_future_bot_while_inactive(self):
        unit_current = {
            'olume-cloud.service': (1024, 236),
            'olume-model.service': (768, 89),
        }

        def properties(unit):
            if unit not in unit_current:
                return {'ActiveState': 'inactive'}
            cap, current = unit_current[unit]
            return {'ActiveState': 'active', 'MemoryMax': str(cap * handoff.MIB),
                    'MemoryCurrent': str(current * handoff.MIB)}

        for megabytes, permitted in ((2615, False), (3260, True)):
            files = iter((f'MemAvailable: {megabytes * 1024} kB', 'full avg10=0.00 avg60=0.00 avg300=0.00 total=0'))
            with (patch.object(handoff.Path, 'read_text', side_effect=lambda: next(files)),
                  patch.object(handoff, 'properties', side_effect=properties)):
                if permitted:
                    report = handoff.require_headroom(handoff.MODEL_BUDGET)
                    self.assertEqual(report['requiredMiB'], 3259)
                else:
                    with self.assertRaisesRegex(ValueError, 'MEMORY_HEADROOM_LOW'):
                        handoff.require_headroom(handoff.MODEL_BUDGET)

    def test_new_nginx_pid_alone_cannot_prove_admission_changed(self):
        previous = [[100, '10']]
        with (patch.object(handoff, 'nginx_group', return_value=([1, '7'], [[100, '10'], [101, '11']])),
              patch.object(handoff, 'proc_identity', side_effect=lambda pid: [pid, '10']),
              patch.object(handoff, 'https_listeners', side_effect=[{1, 100, 101}, {1, 101}])):
            self.assertFalse(handoff.new_listeners([1, '7'], previous))
            self.assertTrue(handoff.new_listeners([1, '7'], previous))

    def test_retirement_refuses_live_old_generation_and_old_tcp(self):
        site = b'new-site'
        report = {'state': 'verified', 'activeSlot': 'standby', 'nginxSha256': handoff.digest(site),
                  'master': [1, '7'], 'oldWorkers': [[100, '10']]}
        for old, sockets, reason in (([100, '10'], '', 'GENERATION_DRAIN_PENDING'),
                                     (None, 'open', 'CONNECTIONS_DRAIN_PENDING')):
            with (patch.object(handoff, 'read', side_effect=lambda path: site if path == handoff.SITE else json.dumps(report).encode()),
                  patch.object(handoff, 'nginx_group', return_value=([1, '7'], [[101, '11']])),
                  patch.object(handoff, 'proc_identity', return_value=old),
                  patch.object(handoff, 'execute', return_value=sockets), patch.object(handoff, 'ctl') as ctl):
                with self.assertRaisesRegex(ValueError, reason):
                    handoff.retire('primary', lambda *_: None)
                ctl.assert_not_called()

    def test_failed_post_reload_verification_puts_old_config_back_without_stopping_units(self):
        old, new = b'old', b'new'
        master, prior = [1, '7'], [[100, '10']]
        with (patch.object(handoff.SITE_LINK.__class__, 'is_symlink', return_value=True),
              patch.object(handoff.SITE_LINK.__class__, 'resolve', return_value=handoff.SITE),
              patch.object(handoff, 'trusted', return_value=SimpleNamespace(st_mode=0o100644)),
              patch.object(handoff, 'read', return_value=old), patch.object(handoff, 'slot_health', return_value=True),
              patch.object(handoff, 'require_headroom'), patch.object(handoff, 'probe', return_value=True),
              patch.object(handoff, 'execute', return_value=''), patch.object(handoff, 'ctl') as ctl,
              patch.object(handoff, 'nginx_group', return_value=(master, prior)), patch.object(handoff, 'replace'),
              patch.object(handoff, 'receipt') as receipt, patch.object(handoff, 'publish') as publish,
              patch.object(handoff, 'wait', side_effect=[ValueError('FAILED_GATE'), None])):
            with self.assertRaisesRegex(ValueError, 'FAILED_GATE'):
                handoff.switch('primary', 'standby', lambda *_: new.decode())
            self.assertEqual(publish.call_args_list, [call(new, 0o644), call(old, 0o644)])
            self.assertEqual(receipt.call_args_list[-1], call('primary', handoff.digest(old), master, prior, 'verified'))
            self.assertEqual(ctl.call_args_list, [call('enable', 'olume-model-standby.service')])


if __name__ == '__main__':
    unittest.main()
