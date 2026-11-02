"""真实 coturn 回环验收：合成凭据/证书，无公网、生产配置或服务器登录。"""
import argparse
import base64
import hashlib
import hmac
import importlib.util
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

sys.dont_write_bytecode = True


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools-dir', type=Path, required=True)
    parser.add_argument('--openssl', type=Path, required=True)
    args = parser.parse_args()
    smoke = module('public_smoke', 'turn-public-smoke.py')
    loop = module('loop_smoke', 'turn-loopback-smoke.py')
    tools = args.tools_dir.resolve(strict=True)
    client = tools / 'turnutils_uclient'
    assert smoke.run_tool([str(client), '--olume-probe-version']) == (0, smoke.PROFILE.decode())
    with tempfile.TemporaryDirectory(prefix='turn-public-real-') as temporary:
        root = Path(temporary).resolve()
        certificate, key = root/'cert.pem', root/'key.pem'
        made = subprocess.run([str(args.openssl), 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                               '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
                               '-keyout', str(key), '-out', str(certificate)], capture_output=True, timeout=15)
        assert made.returncode == 0
        secret = 'SYNTHETIC_' + secrets.token_hex(32)
        expiry = int(time.time()) + 600
        username = str(expiry) + ':' + 'a'*64
        password = base64.b64encode(hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()).decode()
        payload = (username+'\n'+password+'\n').encode()
        with loop.reserved_ports() as (port, minimum, maximum, sockets):
            command = loop.server_command(tools/'turnserver', port, minimum, maximum, secret)
            command.remove('--no-tls')
            command += ['--tls-listening-port='+str(port+1), '--cert='+str(certificate), '--pkey='+str(key)]
            for descriptor in sockets: descriptor.close()
            with loop.child(command, root/'server.log', root) as server:
                loop.wait_ready(server, port)
                original = smoke.client_command
                def command_for_local(tool, transport, ca):
                    argv = original(tool, transport, ca)
                    argv[argv.index('-p')+1] = str(port+1 if transport == 'tls' else port)
                    return argv
                with patch.object(smoke, 'HOST', 'localhost'), patch.object(smoke, 'client_command', command_for_local):
                    checks = smoke.execute_cases(client, payload, expiry, certificate)
                    for hostname, ca in (('127.0.0.1', certificate), ('localhost', None)):
                        with patch.object(smoke, 'HOST', hostname):
                            code, log = smoke.run_tool(smoke.client_command(client, 'tls', ca), payload)
                        assert code != 0
                        assert smoke.marker_count(log, 'OLUME_ALLOCATE_AUTHENTICATED') == 0
                        assert smoke.marker_count(log, 'OLUME_TLS_VERIFIED') == 0
                    assert server.poll() is None
        print(json.dumps({'status': 'ok', 'scope': 'real-coturn-loopback-synthetic-only', 'checks': checks,
                          'hostnameMismatchRejected': True, 'untrustedCertificateRejected': True,
                          'uclientSha256': hashlib.sha256(client.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
