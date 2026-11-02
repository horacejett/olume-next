"""固定防火墙补丁的离线 BDD：只在临时目录应用，不调用系统 iptables。"""
import argparse
import hashlib
import ipaddress
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest


BASE_SHA = 'b7fef4b33f79480cb3a7ea7500117b75742336247e146c5989399bf24b914ae0'
PATCHED_SHA = 'a03118bf4c078118a3e7c02576c49956daf6a6a504bd3cea94589faa02f6423d'
RELATIVE = Path('deploy/alicloud/olume-turn-firewall.sh')
PATCH = Path(__file__).with_name('turn-local-relay-pool.patch').resolve()
SOURCE = Path(__file__).with_name('olume-turn-firewall.sh')


def chain_rules(script):
    rules = []
    for line in script.splitlines():
        if not line.startswith('-A OLUME_TURN_PEERS '):
            continue
        tokens = shlex.split(line)[2:]
        if len(tokens) % 2:
            raise ValueError('规则格式不在离线模型覆盖范围内')
        rule = dict(zip(tokens[::2], tokens[1::2]))
        if len(rule) * 2 != len(tokens) or rule.keys() - {'-s', '-d', '-p', '-m', '--ctstate', '--sport', '--dport', '-j'}:
            raise ValueError('未知或重复的匹配项')
        if rule.get('-m') not in (None, 'conntrack') or rule['-j'] not in ('RETURN', 'REJECT'):
            raise ValueError('未知匹配模块或目标')
        rules.append(rule)
    if not rules:
        raise ValueError('缺少专用规则链')
    return rules


def decision(rules, *, source='10.0.0.30', destination='10.0.0.30', protocol='udp',
             source_port=49160, destination_port=49259, state='NEW'):
    # 仅模拟当前链的有序匹配；不冒充 Linux 内核、conntrack 或云网络实测。
    for rule in rules:
        checks = []
        for key, address in (('-s', source), ('-d', destination)):
            if key in rule:
                checks.append(ipaddress.ip_address(address) in ipaddress.ip_network(rule[key]))
        for key, port in (('--sport', source_port), ('--dport', destination_port)):
            if key in rule:
                bounds = [int(value) for value in rule[key].split(':')]
                checks.append(bounds[0] <= port <= bounds[-1])
        if '-p' in rule:
            checks.append(protocol == rule['-p'])
        if '--ctstate' in rule:
            checks.append(state in rule['--ctstate'].split(','))
        if all(checks):
            return rule['-j']
    raise ValueError('规则链没有终结分支')


class LocalRelayPoolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        observed = SOURCE.read_bytes()
        digest = hashlib.sha256(observed).hexdigest()
        if digest not in (BASE_SHA, PATCHED_SHA):
            raise ValueError('防火墙源码发生变化，需先重新审查基线')
        with tempfile.TemporaryDirectory(prefix='turn-firewall-patch-') as temporary:
            root = Path(temporary)
            target = root / RELATIVE
            target.parent.mkdir(parents=True)
            target.write_bytes(observed)
            if digest == PATCHED_SHA:
                subprocess.run(['git', 'apply', '--reverse', str(PATCH)], cwd=root, check=True, capture_output=True)
            cls.before = target.read_text()
            assert hashlib.sha256(target.read_bytes()).hexdigest() == BASE_SHA
            subprocess.run(['git', 'apply', '--check', str(PATCH)], cwd=root, check=True, capture_output=True)
            subprocess.run(['git', 'apply', str(PATCH)], cwd=root, check=True, capture_output=True)
            cls.after = target.read_text()
            assert hashlib.sha256(target.read_bytes()).hexdigest() == PATCHED_SHA
            subprocess.run(['/bin/sh', '-n', str(target)], check=True, capture_output=True)
        cls.old_rules = chain_rules(cls.before)
        cls.new_rules = chain_rules(cls.after)

    def test_mapping_collision_changes_only_local_relay_traffic(self):
        self.assertEqual(decision(self.old_rules), 'REJECT')
        for source_port in (49160, 49200, 49259):
            for destination_port in (49160, 49200, 49259):
                self.assertEqual(decision(self.new_rules, source_port=source_port,
                                          destination_port=destination_port), 'RETURN')

    def test_both_port_boundaries_remain_closed(self):
        for port in (0, 22, 443, 3478, 5349, 8787, 49159, 49260, 65535):
            for key in ('source_port', 'destination_port'):
                self.assertEqual(decision(self.new_rules, **{key: port}), 'REJECT')

    def test_non_udp_and_other_sources_remain_closed(self):
        for protocol in ('tcp', 'icmp', 'sctp'):
            self.assertEqual(decision(self.new_rules, protocol=protocol), 'REJECT')
        for source in ('10.0.0.29', '10.0.0.31', '127.0.0.1', '192.168.1.1', '120.76.219.42'):
            self.assertEqual(decision(self.new_rules, source=source), 'REJECT')

    def test_other_private_loopback_metadata_and_multicast_stay_closed(self):
        for destination in ('0.0.0.0', '10.0.0.29', '10.0.0.31', '10.1.1.1', '100.100.100.200',
                            '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.0.0.1',
                            '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255'):
            self.assertEqual(decision(self.new_rules, destination=destination), 'REJECT')

    def test_existing_public_pool_and_external_peer_policy_is_preserved(self):
        for destination in ('120.76.219.42', '198.51.100.10'):
            for protocol in ('udp', 'tcp'):
                for port in (22, 3478, 49159, 49160, 49259, 49260):
                    packet = dict(destination=destination, protocol=protocol, destination_port=port)
                    self.assertEqual(decision(self.new_rules, **packet), decision(self.old_rules, **packet))

    def test_established_client_responses_keep_original_order(self):
        for state in ('ESTABLISHED', 'RELATED'):
            self.assertEqual(decision(self.new_rules, protocol='tcp', destination_port=5349,
                                      source_port=5349, state=state), 'RETURN')

    def test_only_one_rule_added_without_changing_uid_ipv6_or_restore(self):
        self.assertEqual(len(self.new_rules), len(self.old_rules) + 1)
        self.assertEqual(self.new_rules[:2] + self.new_rules[3:], self.old_rules)
        added_lines = [line for line in self.after.splitlines(keepends=True) if line not in self.before.splitlines(keepends=True)]
        self.assertEqual(len(added_lines), 2)
        restored = self.after
        for line in added_lines:
            restored = restored.replace(line, '', 1)
        self.assertEqual(restored, self.before)
        self.assertIn('"$ip6tables" -w -I OUTPUT 1 -m owner --uid-owner "$turn_uid" -j REJECT', self.after)
        self.assertIn('"$iptables" -w -I OUTPUT 1 -m owner --uid-owner "$turn_uid" -j "$chain"', self.after)
        self.assertIn('/usr/sbin/iptables-restore -w --noflush', self.after)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-script', type=Path, default=SOURCE)
    args, unittest_args = parser.parse_known_args()
    SOURCE = args.source_script
    unittest.main(argv=[__file__, *unittest_args], verbosity=2)
