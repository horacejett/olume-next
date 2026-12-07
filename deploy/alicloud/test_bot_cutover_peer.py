import importlib.util
from pathlib import Path
import tempfile
import unittest


spec = importlib.util.spec_from_file_location('cutover_peer', Path(__file__).with_name('bot-cutover-peer.py'))
peer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(peer)


class TestCutoverPeer(unittest.TestCase):
    def test_only_established_rows_with_matching_endpoints_uid_and_inode_are_candidates(self):
        local = ('127.0.0.1', 8787)
        remote = ('127.0.0.1', 48402)
        lhs = peer.endpoint_text(local)
        rhs = peer.endpoint_text(remote)
        rows = [f'010: {lhs} {rhs} 01 0:0 0:0 0 1999 0 4451',
                f'011: {rhs} {lhs} 01 0:0 0:0 0 999 0 4452',
                f'012: {lhs} {rhs} 0A 0:0 0:0 0 999 0 4453',
                f'013: {lhs} {rhs} 01 0:0 0:0 0 999 0 0']
        self.assertIsNone(peer.socket_inode(rows, local, remote, 999))
        rows.append(f'014: {lhs} {rhs} 01 0:0 0:0 0 999 0 4454')
        self.assertEqual(peer.socket_inode(rows, local, remote, 999), 'socket:[4454]')

    def test_start_tick_parser_tolerates_spaces_and_parenthesis_in_command_name(self):
        with tempfile.TemporaryDirectory() as directory:
            process = Path(directory)
            (process / 'stat').write_text('1999 (name with ) and spaces) ' + ' '.join(str(i) for i in range(3, 31)))
            self.assertEqual(peer.start_ticks(process), 22)


if __name__ == '__main__':
    unittest.main()
