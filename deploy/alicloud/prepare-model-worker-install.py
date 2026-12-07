#!/usr/bin/python3 -I
"""从已审核发布物和显式站点快照生成独立模型进程安装候选。"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

SOURCE = Path(__file__).parent
POST_PATHS = (
    '/gateway/v1/chat/completions', '/gateway/v1/responses', '/gateway/v1/messages',
    '/gateway/v1/embeddings', '/gateway/v1/images/generations', '/gateway/v1/images/edits',
)
GET_PATHS = (
    '/api/model-access/models', '/api/model-access/invocation-guide',
    '/api/model-access/invocation-guides', '/api/olume/usage', '/api/olume/balance',
)
MODEL_SLOTS = {'primary': 8790, 'standby': 8795}
NODE = '/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def read_regular(file, limit):
    require(not file.is_symlink() and file.is_file(), '输入必须是普通文件')
    data = file.read_bytes()
    require(len(data) <= limit, '输入文件超出限额')
    return data


def nginx_candidate(original):
    anchor = '    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n'
    require(original.count(anchor) == 1 and 'server_name c.olume.cn;' in original,
            '必须提供国内现有站点的精确快照')
    require('127.0.0.1:8790' not in original, '站点已经含独立模型路由')
    require(not any(re.search(r'location\s*=\s*' + re.escape(route) + r'\s*\{', original)
                    for route in POST_PATHS + GET_PATHS), '站点已有精确模型路由，须先审阅')
    lines = ['    # OLUME 模型进程兼容路由；账户、文件和设备继续由原入口承接。']
    for method, paths in [('POST', POST_PATHS), ('GET', GET_PATHS)]:
        for route in paths:
            lines += [
                f'    location = {route} {{',
                f'        if ($request_method != {method}) {{ return 405; }}',
                '        client_max_body_size 100m;',
                '        proxy_http_version 1.1;',
                '        proxy_set_header Upgrade "";',
                '        proxy_set_header Connection "";',
                '        proxy_set_header Host $host;',
                '        proxy_set_header X-Real-IP $remote_addr;',
                '        proxy_set_header X-Forwarded-For $remote_addr;',
                '        proxy_buffering off;',
                '        proxy_request_buffering off;',
                '        proxy_cache off;',
                '        proxy_ignore_client_abort off;',
                '        proxy_next_upstream off;',
                '        proxy_intercept_errors off;',
                '        proxy_connect_timeout 5s;',
                '        proxy_send_timeout 30s;',
                '        proxy_read_timeout 910s;',
                '        send_timeout 910s;',
                '        gzip off;',
                '        proxy_pass http://127.0.0.1:8790;',
                '    }',
            ]
    return original.replace(anchor, '\n'.join(lines) + '\n' + anchor)


def nginx_slot_candidate(original, source, target):
    require(source in MODEL_SLOTS and target in MODEL_SLOTS and source != target, '模型槽位必须不同')
    require('server_name c.olume.cn;' in original, '必须提供国内现有站点的精确快照')
    before = f'proxy_pass http://127.0.0.1:{MODEL_SLOTS[source]};'
    after = f'proxy_pass http://127.0.0.1:{MODEL_SLOTS[target]};'
    paths = POST_PATHS + GET_PATHS
    require(original.count(before) == len(paths) and after not in original, '旧模型路由数量或新路由状态不符')
    for path in paths:
        blocks = re.findall(rf'^    location = {re.escape(path)} \{{\n(.*?)^    \}}$', original, re.MULTILINE | re.DOTALL)
        require(len(blocks) == 1 and blocks[0].count(before) == 1, '精确模型路由不符')
    return original.replace(before, after)


def read_release(release):
    raw = read_regular(release / 'release.json', 1024 * 1024)
    manifest = json.loads(raw)
    require(manifest.get('name') == 'olume-cloud' and manifest.get('nodeMajor') == 22
            and manifest.get('sourceDirty') is False
            and re.fullmatch(r'[0-9a-f]{40}', manifest.get('sourceCommit', ''))
            and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', manifest.get('version', '')),
            '必须使用干净的明确版本发布物')
    files = manifest.get('files')
    require(isinstance(files, dict), '发布物缺少文件清单')
    names = ['model-gateway.mjs', 'apps/account-service/src/model-gateway-server.mjs', 'LICENSE', 'NOTICE']
    names += [name for name in files if name.startswith('licenses/')]
    payload = {}
    for name in names:
        require('..' not in Path(name).parts and not Path(name).is_absolute(), '发布路径无效')
        data = read_regular(release / name, 64 * 1024 * 1024)
        require(sha256(data) == files.get(name), '发布载荷摘要不匹配')
        payload[name] = data
    require(payload['model-gateway.mjs'] == b'import "./apps/account-service/src/model-gateway-server.mjs";\n',
            '模型入口不匹配')
    return manifest, raw, payload


def build_candidate(release, nginx, unit, output, deployment_id, international, account_release_id=None):
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', deployment_id)
            and deployment_id != 'olume-international', '国内部署标识无效')
    manifest, raw, payload = read_release(release)
    name = account_release_id or manifest['version'] + '-' + manifest['sourceCommit'][:9]
    prefix = name.removeprefix(manifest['version'] + '-')
    require(name.startswith(manifest['version'] + '-') and re.fullmatch(r'[0-9a-f]{8,40}', prefix)
            and manifest['sourceCommit'].startswith(prefix), '账户发布目录与清单版本不匹配')
    original = read_regular(nginx, 128 * 1024)
    cloud_unit = read_regular(unit, 64 * 1024)
    require(b'User=olume\n' in cloud_unit and b'Group=olume\n' in cloud_unit
            and b'/opt/olume-cloud/current/start.mjs' in cloud_unit, '账户服务单元身份或入口不匹配')
    require(not output.exists(), '输出目录必须为新目录')
    output.mkdir(mode=0o700)
    for relative, content in payload.items():
        target = output / 'worker' / relative
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        target.write_bytes(content)
    (output / 'worker' / 'source-release.json').write_bytes(raw)
    (output / 'olume-model.service').write_bytes((SOURCE / 'olume-model.service').read_bytes())
    (output / 'nginx.original.conf').write_bytes(original)
    (output / 'nginx.model.conf').write_text(nginx_candidate(original.decode()))
    (output / 'cloud.original.service').write_bytes(cloud_unit)
    require(cloud_unit.count(b'[Service]\n') == 1 and b'model-bridge.env' not in cloud_unit,
            '账户服务已经配置模型桥接或单元格式不符')
    (output / 'cloud.model.service').write_bytes(cloud_unit.replace(
        b'[Service]\n', b'[Service]\nEnvironmentFile=/etc/olume-cloud/model-bridge.env\n'))
    (output / 'model.env').write_text(
        'OLUME_MODEL_GATEWAY_PUBLIC_URL=https://c.olume.cn\n'
        f'OLUME_MODEL_GATEWAY_CN_DEPLOYMENT_ID={deployment_id}\n'
        f'OLUME_MODEL_GATEWAY_ENABLE_INTERNATIONAL={int(international)}\n'
        'OLUME_MODEL_AUTH_BRIDGE_KEY_FILE=/etc/olume-model/bridge.key\n')
    (output / 'model-bridge.env').write_text(
        'OLUME_MODEL_AUTH_BRIDGE_KEY_FILE=/etc/olume-cloud/model-bridge.key\n')
    files = {str(p.relative_to(output)): sha256(p.read_bytes())
             for p in sorted(output.rglob('*')) if p.is_file()}
    plan = {
        'schemaVersion': 1, 'release': name, 'sourceCommit': manifest['sourceCommit'],
        'sourceManifestSha256': sha256(raw), 'nginxOriginalSha256': sha256(original),
        'cloudUnitSha256': sha256(cloud_unit), 'files': files,
    }
    (output / 'artifact.json').write_text(json.dumps(plan, indent=2) + '\n')
    # 模板将全部载荷复制入 root 私有目录后复算摘要，权限和安装动作有固定路径。
    install = (SOURCE / 'install-model-worker.py.template').read_text()
    install = install.replace('@RELEASE@', name).replace('@ARTIFACT_SHA@', sha256((output / 'artifact.json').read_bytes()))
    (output / 'install-model-worker.py').write_text(install)
    return {'release': name, 'sourceManifestSha256': sha256(raw),
            'installerSha256': sha256(install.encode()), 'files': len(files)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release', type=Path)
    parser.add_argument('nginx_snapshot', type=Path)
    parser.add_argument('cloud_unit_snapshot', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--cn-deployment-id', required=True)
    parser.add_argument('--enable-international', action='store_true')
    parser.add_argument('--account-release-id', help='已审核账户发布目录，版本加同一提交的8至40位前缀')
    args = parser.parse_args()
    print(json.dumps(build_candidate(args.release, args.nginx_snapshot, args.cloud_unit_snapshot,
        args.output, args.cn_deployment_id, args.enable_international, args.account_release_id)))


def main_switch_slot():
    parser = argparse.ArgumentParser(description='从当前国内站点快照生成另一模型槽位的 Nginx 候选')
    parser.add_argument('nginx_snapshot', type=Path)
    parser.add_argument('source', choices=MODEL_SLOTS)
    parser.add_argument('target', choices=MODEL_SLOTS)
    parser.add_argument('output', type=Path)
    args = parser.parse_args(sys.argv[2:])
    original = read_regular(args.nginx_snapshot, 128 * 1024)
    candidate = nginx_slot_candidate(original.decode(), args.source, args.target).encode()
    with args.output.open('xb') as stream:
        stream.write(candidate)
    print(json.dumps({'sourceSha256': sha256(original), 'candidateSha256': sha256(candidate)}))


if __name__ == '__main__':
    if sys.argv[1:2] == ['switch-slot']:
        main_switch_slot()
    else:
        main()
