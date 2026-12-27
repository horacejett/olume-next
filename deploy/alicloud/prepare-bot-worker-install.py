#!/usr/bin/python3 -I
"""用明确的国内站点快照与经审核的云发布生成 BOT 隔离安装材料。"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import stat

SOURCE = Path(__file__).parent
WORKER_ENTRY = 'apps/account-service/src/bot-worker-server.mjs'
UNIT_ANCHOR = b'[Service]\n'
ROUTES = ('^~ /v1/', '^~ /objects/', '^~ /public/avatars/', '= /api/oss/presign-put', '= /chat-invite/join')
AUTH_TRANSIT_ROUTES = ('/api/auth/account/authorize', '/api/auth/account/submit',
                       '/api/auth/account/native/authorize', '/api/auth/token', '/api/auth/refresh')


def require(test, code):
    if not test:
        raise ValueError(code)


def digest(data):
    return sha256(data).hexdigest()


def read_regular(file, limit=128 * 1024):
    meta = file.lstat()
    require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_size <= limit, 'INPUT_FILE_UNAPPROVED')
    data = file.read_bytes()
    require(len(data) == meta.st_size, 'INPUT_FILE_CHANGED')
    return data


def nginx_candidate(original, blocked=False):
    anchor = '    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n'
    require(original.count(anchor) == 1 and original.count('server_name c.olume.cn;') == 2
            and '127.0.0.1:8790' in original and '127.0.0.1:8793' not in original, 'NGINX_BASELINE_UNAPPROVED')
    paths = [route.split(' ', maxsplit=1)[1] for route in ROUTES]
    paths += [path.removesuffix('/') for path in paths if path.endswith('/')]
    for suffix in paths:
        require(not re.search(r'(?m)^\s*location\b[^\r\n{]*' + re.escape(suffix) + r'(?=\s|["\x27{])', original),
                'NGINX_BOT_ROUTE_CONFLICT')
    lines = ['    # OLUME BOT 协作入口（包括既有 WebSocket 与媒体路径）。']
    for route in ROUTES:
        lines.extend([f'    location {route} {{',
                      '        return 503;' if blocked else '        proxy_pass http://127.0.0.1:8793;',
                      '    }'])
        if route.startswith('^~ ') and not blocked:
            # Nginx 会为代理前缀自动补尾斜线；保留原来裸路径的账户响应。
            lines.extend([f'    location = {route[3:-1]} {{',
                          '        proxy_pass http://127.0.0.1:8787;', '    }'])
    return original.replace(anchor, '\n'.join(lines) + '\n' + anchor)


def manifest_for(raw):
    data = json.loads(raw)
    require(isinstance(data, dict) and data.get('name') == 'olume-cloud' and data.get('nodeMajor') == 22
            and data.get('sourceDirty') is False and re.fullmatch(r'[0-9a-f]{40}', data.get('sourceCommit', ''))
            and re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', data.get('version', ''))
            and isinstance(data.get('files'), dict), 'RELEASE_MANIFEST_UNAPPROVED')
    return data


def check_id(identifier, manifest):
    prefix = manifest['version'] + '-'
    suffix = identifier.removeprefix(prefix)
    require(identifier.startswith(prefix) and re.fullmatch(r'[0-9a-f]{8,40}', suffix)
            and manifest['sourceCommit'].startswith(suffix), 'RELEASE_ID_MISMATCH')


def transit_nginx(original, async_drain=False):
    anchor = b'    location / {\n        proxy_pass http://127.0.0.1:8787;\n    }\n'
    require(original.count(anchor) == 1 and b'olume_cloud_cutover' not in original and
            b'olume_cutover_auth_log' in original and b'127.0.0.1:8794' not in original,
            'NGINX_AUTH_TRANSIT_BASELINE_UNAPPROVED')
    locations = []
    target = b'        proxy_pass http://127.0.0.1:8794;\n'
    if async_drain:
        target = b'''        set $olume_cutover_peer http://127.0.0.1:8787;
        if (-f /run/olume-bot-cutover/route-live) {
            set $olume_cutover_peer http://127.0.0.1:8794;
        }
        proxy_pass $olume_cutover_peer;
'''
    for route in AUTH_TRANSIT_ROUTES:
        encoded = route.encode()
        require(not re.search(rb'(?m)^\s*location[^\n{]*' + re.escape(encoded) + rb'(?=\s|\{)', original),
                'NGINX_AUTH_TRANSIT_ROUTE_CONFLICT')
        locations.append(b'    location = ' + encoded + b''' {
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Connection close;
        proxy_set_header Upgrade "";
        proxy_next_upstream off;
''' + target + b'    }\n')
    return original.replace(anchor, b''.join(locations) + anchor)


def build_candidate(release, old_release, old_manifest, nginx, unit, output, release_id=None, auth_observer=None,
                    backup_tool=None, backup_capture=None, async_drain=False):
    current_raw = read_regular(old_manifest, 1024 * 1024)
    check_id(old_release, manifest_for(current_raw))
    candidate_raw = read_regular(release / 'release.json', 1024 * 1024)
    candidate = manifest_for(candidate_raw)
    target_id = release_id or candidate['version'] + '-' + candidate['sourceCommit'][:9]
    check_id(target_id, candidate)
    require(old_release != target_id, 'RELEASE_ALREADY_CURRENT')
    originals = read_regular(nginx).decode()
    account_unit = read_regular(unit, 64 * 1024)
    require(account_unit.count(UNIT_ANCHOR) == 1 and b'User=olume\nGroup=olume\n' in account_unit
            and b'model-bridge.env\n' in account_unit and b'bot-bridge.env' not in account_unit
            and b'/opt/olume-cloud/current/start.mjs\n' in account_unit, 'ACCOUNT_UNIT_UNAPPROVED')
    staged = {'nginx.original.conf': originals.encode(), 'nginx.bot.conf': nginx_candidate(originals).encode(),
              'nginx.blocked.conf': nginx_candidate(originals, blocked=True).encode(),
              'account.original.service': account_unit,
              'account.bot.service': account_unit.replace(UNIT_ANCHOR, UNIT_ANCHOR +
                  b'EnvironmentFile=/etc/olume-cloud/bot-bridge.env\n'),
              'olume-bot.service': read_regular(SOURCE / 'olume-bot.service'),
              'worker/start-bot-worker.py': read_regular(SOURCE / 'start-bot-worker.py'),
              'bot-bridge.env': b'OLUME_BOT_AUTH_BRIDGE_KEY_FILE=/etc/olume-cloud/bot-bridge.key\n',
              'bot.env': (b'OLUME_BOT_AUTH_BRIDGE_KEY_FILE=/etc/olume-bot/bridge.key\n'
                          b'OLUME_BOT_PUBLIC_URL=https://c.olume.cn\nOLUME_BOT_REGION=cn\n'
                          b'OLUME_BOT_DATA_DIR=/var/lib/olume-bot/companions\n')}
    if async_drain:
        require(auth_observer is not None and backup_tool is not None, 'ASYNC_DRAIN_REQUIRES_GATED_SNAPSHOT')
        staged['bot-cutover-drain.py'] = read_regular(SOURCE / 'bot-cutover-drain.py')
    if auth_observer is not None:
        for mode in ('original', 'blocked', 'bot'):
            name = f'nginx.{mode}.conf'
            staged[f'nginx.direct-{mode}.conf'] = staged[name]
            staged[name] = transit_nginx(staged[name], async_drain)
        staged['bot-cutover-auth-observation.py'] = read_regular(auth_observer)
        for name in ('bot-cutover-deployment.py', 'bot-cutover-gate.py', 'bot-cutover-peer.py',
                     'olume-bot-cutover-gate.service', 'olume-bot-cutover-peer.service'):
            staged[name] = read_regular(SOURCE / name)
    require((backup_tool is None) == (backup_capture is None), 'BACKUP_INPUTS_REQUIRED_TOGETHER')
    if backup_tool is not None:
        require(auth_observer is not None, 'SNAPSHOT_REQUIRES_CUTOVER_GATE')
        backup_raw = read_regular(backup_tool / 'release.json', 1024 * 1024)
        manifest = manifest_for(backup_raw)
        backup_bundle = read_regular(backup_tool / 'full-backup.mjs', 64 * 1024 * 1024)
        require(digest(backup_bundle) == manifest['files'].get('full-backup.mjs') and b'snapshot-data' in backup_bundle,
                'SNAPSHOT_BACKUP_TOOL_UNAPPROVED')
        staged.update({'bot-cutover-cold-snapshot.py': read_regular(SOURCE / 'bot-cutover-cold-snapshot.py'),
                       'capture-volume.py': read_regular(backup_capture), 'backup-release.json': backup_raw,
                       'snapshot-backup.mjs': backup_bundle})
    entries = candidate['files']
    names = ['bot-worker.mjs', WORKER_ENTRY, 'LICENSE', 'NOTICE']
    names.extend(name for name in entries if name.startswith('licenses/'))
    for name in names:
        relative = Path(name)
        require(not relative.is_absolute() and '..' not in relative.parts, 'RELEASE_PATH_INVALID')
        require((release / relative).resolve(strict=True) == release.resolve(strict=True) / relative, 'RELEASE_SYMLINK')
        data = read_regular(release / relative, 64 * 1024 * 1024)
        require(digest(data) == entries.get(name), 'RELEASE_DIGEST_MISMATCH')
        staged['worker/' + name] = data
    require(staged['worker/bot-worker.mjs'] == f'import "./{WORKER_ENTRY}";\n'.encode(), 'BOT_ENTRY_MISMATCH')
    plan = {'schemaVersion': 1, 'oldRelease': old_release, 'oldManifest': digest(current_raw),
            'release': target_id, 'manifest': digest(candidate_raw), 'sourceCommit': candidate['sourceCommit'],
            'files': {name: digest(data) for name, data in sorted(staged.items())}}
    plan_data = (json.dumps(plan, indent=2) + '\n').encode()
    installer = (SOURCE / 'install-bot-worker.py.template').read_text().replace('@RELEASE@', target_id).replace(
        '@ARTIFACT_SHA@', digest(plan_data)).encode()
    output.mkdir(mode=0o700)
    for name, data in {**staged, 'artifact.json': plan_data, 'install-bot-worker.py': installer}.items():
        filename = output / name
        filename.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
        with filename.open('xb') as handle:
            handle.write(data)
        filename.chmod(0o600)
    return {'release': target_id, 'artifactSha256': digest(plan_data), 'installerSha256': digest(installer)}


def select_sqlite_worker(release, old, prior):
    candidate_raw = read_regular(release / 'release.json', 1024 * 1024)
    candidate = manifest_for(candidate_raw)
    target = candidate['version'] + '-' + candidate['sourceCommit'][:9]
    require(target != old['release'], 'RELEASE_ALREADY_CURRENT')
    paths = ('bot-worker.mjs', 'bot-storage.mjs', WORKER_ENTRY, 'apps/account-service/src/bot-storage-cli.mjs',
             'LICENSE', 'NOTICE', *(name for name in candidate['files'] if name.startswith('licenses/')))
    files = {}
    for name in paths:
        relative = Path(name)
        require(not relative.is_absolute() and '..' not in relative.parts, 'RELEASE_PATH_INVALID')
        require((release / relative).resolve(strict=True) == release.resolve(strict=True) / relative, 'RELEASE_SYMLINK')
        data = read_regular(release / relative, 64 * 1024 * 1024)
        require(digest(data) == candidate['files'].get(name), 'RELEASE_DIGEST_MISMATCH')
        files['worker/' + name] = data
    guard = read_regular(prior / 'worker/start-bot-worker.py')
    require(digest(guard) == old['files']['worker/start-bot-worker.py'], 'SPLIT_GUARD_MISMATCH')
    files['worker/start-bot-worker.py'] = guard
    return target, digest(candidate_raw), files


def build_sqlite_transition(release, split_artifact, output):
    """第二阶段只包含独立 BOT 执行物，沿用第一阶段已批准的系统快照。"""
    old_raw = read_regular(split_artifact / 'artifact.json', 1024 * 1024)
    old = json.loads(old_raw)
    require(old.get('schemaVersion') == 1 and
            re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{8,40}', old.get('release', '')),
            'SPLIT_ARTIFACT_INVALID')
    helper = read_regular(split_artifact / 'install-bot-worker.py')
    require(digest(old_raw).encode() in helper, 'SPLIT_INSTALLER_MISMATCH')
    target, manifest_digest, files = select_sqlite_worker(release, old, split_artifact)
    plan = {'schemaVersion': 1, 'previous': old['release'], 'previousManifest': digest(old_raw),
            'previousInstaller': digest(helper), 'release': target, 'releaseManifest': manifest_digest,
            'files': {name: digest(data) for name, data in sorted(files.items())}}
    raw = (json.dumps(plan, indent=2) + '\n').encode()
    installer = (SOURCE / 'install-bot-sqlite.py.template').read_text().replace('@ARTIFACT_SHA@', digest(raw)).replace(
        '@RELEASE@', target).encode()
    output.mkdir(mode=0o700)
    for name, data in {**files, 'artifact.json': raw, 'install-bot-sqlite.py': installer}.items():
        filename = output / name
        filename.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
        with filename.open('xb') as handle:
            handle.write(data)
        filename.chmod(0o600)
    return {'release': target, 'artifactSha256': digest(raw), 'installerSha256': digest(installer)}


def guarded_installer(release, manifest):
    # 固化管理程序所需的源码。旧版备份器严格匹配 artifact.json，不能向 worker 目录附加管理文件。
    modules = ('bot-release-guard.py', 'bot-handoff-site.py', 'bot-cutover-deployment.py',
               'olume-split-backup.py', 'bot-guarded-switch.py', 'public-catalog-site.py')
    bundle = {name: read_regular(SOURCE / name).decode() for name in modules}
    template = read_regular(SOURCE / 'switch-bot-sqlite-release.py.template').decode()
    script = template.replace('@ARTIFACT_SHA@', manifest).replace('@RELEASE@', release)
    return script.replace("'@HANDOFF@'", repr(bundle)).encode()


def build_sqlite_release(release, installed, output):
    """已生产启用 SQLite 后只准备新版 BOT 和可回到上一版的固定清单。"""
    old_raw = read_regular(installed / 'artifact.json', 1024 * 1024)
    old = json.loads(old_raw)
    previous = old.get('release', '')
    require(old.get('schemaVersion') == 1 and
            re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{8,40}', previous), 'SQLITE_ARTIFACT_INVALID')
    old_manifest = digest(old_raw)
    previous_type = 'release' if 'sqliteBaseline' in old else 'transition'
    installer_name = 'switch-bot-sqlite-release.py' if previous_type == 'release' else 'install-bot-sqlite.py'
    helper = read_regular(installed / installer_name)
    require(old_manifest.encode() in helper, 'SQLITE_INSTALLER_MISMATCH')
    baseline = old.get('sqliteBaseline', {
        'release': previous, 'manifest': old_manifest, 'installer': digest(helper),
    })
    require(set(baseline) == {'release', 'manifest', 'installer'} and
            re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-[a-f0-9]{8,40}', baseline['release']) and
            all(re.fullmatch(r'[a-f0-9]{64}', baseline[key]) for key in ('manifest', 'installer')),
            'SQLITE_BASELINE_INVALID')
    target, release_manifest, files = select_sqlite_worker(release, old, installed)
    plan = {'schemaVersion': 1, 'previous': previous, 'previousManifest': old_manifest,
            'previousInstaller': digest(helper), 'previousType': previous_type, 'sqliteBaseline': baseline,
            'release': target, 'releaseManifest': release_manifest,
            'files': {name: digest(data) for name, data in sorted(files.items())}}
    raw = (json.dumps(plan, indent=2) + '\n').encode()
    installer = guarded_installer(target, digest(raw))
    output.mkdir(mode=0o700)
    for name, data in {**files, 'artifact.json': raw, 'switch-bot-sqlite-release.py': installer}.items():
        filename = output / name
        filename.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
        with filename.open('xb') as handle:
            handle.write(data)
        filename.chmod(0o600)
    return {'release': target, 'artifactSha256': digest(raw), 'installerSha256': digest(installer)}


if __name__ == '__main__':
    import sys

    parser = argparse.ArgumentParser(description=__doc__)
    if sys.argv[1:2] in (['sqlite-transition'], ['sqlite-release']):
        parser.add_argument('release', type=Path)
        parser.add_argument('split_artifact', type=Path)
        parser.add_argument('output', type=Path)
        args = parser.parse_args(sys.argv[2:])
        build = build_sqlite_release if sys.argv[1] == 'sqlite-release' else build_sqlite_transition
        print(json.dumps(build(args.release, args.split_artifact, args.output), ensure_ascii=False))
        sys.exit(0)
    parser.add_argument('release', type=Path)
    parser.add_argument('old_release')
    parser.add_argument('old_manifest', type=Path)
    parser.add_argument('nginx', type=Path)
    parser.add_argument('unit', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--release-id')
    parser.add_argument('--auth-observer', type=Path)
    parser.add_argument('--backup-tool', type=Path)
    parser.add_argument('--backup-capture', type=Path)
    parser.add_argument('--async-drain', action='store_true')
    args = parser.parse_args()
    print(json.dumps(build_candidate(args.release, args.old_release, args.old_manifest, args.nginx, args.unit,
        args.output, args.release_id, args.auth_observer, args.backup_tool, args.backup_capture, args.async_drain), ensure_ascii=False))
