#!/usr/bin/python3 -I
"""生成固定发布的 SkillHub 安装或更新候选；不执行安装、不读取线上配置。"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

PAYLOADS = {
    'skillhub-admin.py': 'deploy/alicloud/olume-skillhub-admin.py',
    'skillhub-admin.sudoers': 'deploy/alicloud/olume-skillhub-admin.sudoers.example',
    'skillhub-admin-cli.mjs': 'apps/account-service/src/skillhub-review-cli.mjs',
}
TARGETS = {
    'skillhub-admin.py': '/usr/local/libexec/olume-skillhub-admin',
    'skillhub-admin.sudoers': '/etc/sudoers.d/olume-skillhub-admin',
    'skillhub-admin-cli.mjs': '/usr/local/libexec/olume-skillhub-admin-cli.mjs',
    'skillhub-admin-release.json': '/etc/olume-cloud/skillhub-admin-release.json',
}


def require(value: object, message: str) -> None:
    if not value:
        raise ValueError(message)


def sha256(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def read_regular(filename: Path, maximum: int) -> bytes:
    require(not filename.is_symlink() and filename.is_file(), '输入必须是非链接文件')
    size = filename.stat().st_size
    require(size <= maximum, '输入文件超出上限')
    raw = filename.read_bytes()
    require(len(raw) == size, '输入文件读取期间发生变化')
    return raw


def read_release(directory: Path, release_id: str | None = None) -> tuple[str, dict[str, bytes]]:
    raw = read_regular(directory / 'release.json', 1024 * 1024)
    manifest = json.loads(raw)
    require(isinstance(manifest, dict) and manifest.get('name') == 'olume-cloud'
            and type(manifest.get('nodeMajor')) is int and manifest['nodeMajor'] == 22
            and manifest.get('sourceDirty') is False
            and isinstance(manifest.get('sourceCommit'), str)
            and re.fullmatch('[0-9a-f]{40}', manifest['sourceCommit'])
            and isinstance(manifest.get('version'), str)
            and re.fullmatch('[0-9]+\.[0-9]+\.[0-9]+', manifest['version'])
            and isinstance(manifest.get('files'), dict), '必须提供干净、明确版本的云发布包')
    payload = {}
    for name, relative in PAYLOADS.items():
        data = read_regular(directory / relative, 64 * 1024 * 1024)
        require(sha256(data) == manifest['files'].get(relative), '发布载荷摘要不符')
        payload[name] = data
    entry = read_regular(directory / 'skillhub-review.mjs', 4096)
    require(entry == b'import "./apps/account-service/src/skillhub-review-cli.mjs";\n'
            and sha256(entry) == manifest['files'].get('skillhub-review.mjs'), '审核入口不符')
    # 安装规则必须来自本版已审源码，不让发布目录提供另一套 wrapper/sudoers。
    here = Path(__file__).parent
    require(payload['skillhub-admin.py'] == (here / 'olume-skillhub-admin.py').read_bytes()
            and payload['skillhub-admin.sudoers'] == (here / 'olume-skillhub-admin.sudoers.example').read_bytes(),
            '发布包与本版管理边界不一致')
    version, commit = manifest['version'], manifest['sourceCommit']
    name = version + '-' + commit[:9]
    if release_id is not None:
        match = re.fullmatch(re.escape(version) + r'-([0-9a-f]{8,40})', release_id)
        require(match is not None and commit.startswith(match[1]), '部署目录与固定版本或提交不符')
        name = release_id
    approval = {'schemaVersion': 1, 'release': name, 'sourceCommit': manifest['sourceCommit'], 'manifestSha256': sha256(raw)}
    payload['skillhub-admin-release.json'] = (json.dumps(approval) + '\n').encode()
    return name, payload


def read_previous(directory: Path, payload: dict[str, bytes]) -> dict[str, bytes]:
    previous = {name: read_regular(directory / name, 64 * 1024 * 1024) for name in TARGETS}
    inventory = json.loads(read_regular(directory / 'artifact.json', 65536))
    require(isinstance(inventory, dict) and inventory.get('files') == {name: sha256(raw) for name, raw in previous.items()},
            '前版安装载荷或清单不匹配')
    require(all(previous[name] == payload[name] for name in ('skillhub-admin.py', 'skillhub-admin.sudoers')),
            'wrapper或sudoers变化须单独审查，不能混入发布更新')
    return previous


def script_for(release: str, payload: dict[str, bytes], previous: dict[str, bytes] | None) -> str:
    identity = sha256(payload['skillhub-admin-release.json'])[:16]
    stage = '/root/olume-skillhub-admin-' + identity
    upload = '/home/olume-admin/skillhub-admin-' + identity
    lines = [
        '#!/bin/sh', '# 固定载荷、发布和目标；仅生成待审脚本，不新增通用sudo权限。',
        'set -eu', 'PATH=/usr/sbin:/usr/bin:/sbin:/bin', 'export PATH', 'umask 077',
        'test "$(id -u)" = 0', 'test "$(uname -s)" = Linux',
        f'test "$(readlink -f /opt/olume-cloud/current)" = /opt/olume-cloud/releases/{release}',
        f'stage={stage}', 'test ! -e "$stage"', 'test ! -L "$stage"',
    ]
    if previous:
        lines += ['# 更新只接受上一份明确批准的已安装字节；原规则保持不变。']
        for target in TARGETS.values():
            lines += [f'test -f {target}', f'test ! -L {target}']
        lines += ["sha256sum -c - <<'PREVIOUS'"]
        lines += [sha256(previous[name]) + '  ' + target for name, target in TARGETS.items()]
        lines += ['PREVIOUS']
    else:
        for target in TARGETS.values():
            lines += [f'test ! -e {target}', f'test ! -L {target}']
    lines += ['install -d -o root -g root -m 0700 "$stage"']
    for name in payload:
        lines += [f'install -o root -g root -m 0600 "{upload}/{name}" "$stage/{name}"']
    lines += ["sha256sum -c - <<'PAYLOADS'"]
    lines += [sha256(raw) + '  ' + stage + '/' + name for name, raw in payload.items()]
    lines += ['PAYLOADS', '/usr/sbin/visudo -c -f "$stage/skillhub-admin.sudoers"']
    if previous:
        lines += [
            f'install -o root -g root -m 0600 {TARGETS["skillhub-admin-cli.mjs"]} "$stage/previous-cli"',
            f'install -o root -g root -m 0600 {TARGETS["skillhub-admin-release.json"]} "$stage/previous-approval"',
        ]
    lines += ['installed=false', 'cleanup() {', '  if test "$installed" = false; then']
    if previous:
        lines += [
            f'    install -o root -g root -m 0644 "$stage/previous-cli" {TARGETS["skillhub-admin-cli.mjs"]}',
            f'    install -o root -g olume -m 0640 "$stage/previous-approval" {TARGETS["skillhub-admin-release.json"]}',
        ]
    else:
        lines += ['    rm -f ' + ' '.join(TARGETS.values())]
    lines += ['  fi', '}', 'trap cleanup EXIT', "trap 'exit 1' HUP INT TERM"]
    if not previous:
        lines += [f'install -o root -g root -m 0755 "$stage/skillhub-admin.py" {TARGETS["skillhub-admin.py"]}']
    lines += [
        f'install -o root -g root -m 0644 "$stage/skillhub-admin-cli.mjs" {TARGETS["skillhub-admin-cli.mjs"]}',
        '# 批准记录最后写入；更新中任何不匹配均由 wrapper 拒绝。',
        f'install -o root -g olume -m 0640 "$stage/skillhub-admin-release.json" {TARGETS["skillhub-admin-release.json"]}',
    ]
    if not previous:
        lines += [f'install -o root -g root -m 0440 "$stage/skillhub-admin.sudoers" {TARGETS["skillhub-admin.sudoers"]}']
    lines += ['/usr/sbin/visudo -c', 'installed=true', 'trap - EXIT HUP INT TERM',
              "printf '%s\\n' 'SKILLHUB_ADMIN_" + ('RELEASE_UPDATED' if previous else 'INSTALLED') + "'"]
    return '\n'.join(lines) + '\n'


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release')
    parser.add_argument('output')
    parser.add_argument('--release-id', help='明确指定由固定版本与提交前缀组成的部署目录名')
    parser.add_argument('--previous-bundle', help='显式提供上次候选，仅更新CLI与批准记录')
    args = parser.parse_args()
    require(Path(args.release).is_absolute() and Path(args.output).is_absolute(), '使用绝对路径')
    release, payload = read_release(Path(args.release).resolve(strict=True), args.release_id)
    previous = read_previous(Path(args.previous_bundle).resolve(strict=True), payload) if args.previous_bundle else None
    output = Path(args.output)
    output.mkdir(mode=0o700)
    for name, raw in payload.items():
        (output / name).write_bytes(raw)
        (output / name).chmod(0o600)
    script = script_for(release, payload, previous)
    (output / 'install-skillhub-admin.sh').write_text(script)
    (output / 'install-skillhub-admin.sh').chmod(0o700)
    inventory = {'release': release, 'mode': 'update' if previous else 'install',
                 'files': {name: sha256(raw) for name, raw in payload.items()}, 'installerSha256': sha256(script.encode())}
    (output / 'artifact.json').write_text(json.dumps(inventory, indent=2) + '\n')
    (output / 'artifact.json').chmod(0o600)
    print(json.dumps(inventory))


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
