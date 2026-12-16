#!/usr/bin/env python3
"""将双架构 CPython 和固定的 Freefall 服务入口放进独立、可公证的 PilotBrain.app。

沿用 Freefall v0.2.0 scripts/dmg_brain.py 的锁定校验与由内向外签名顺序。
Copyright (c) 2026 Freefall contributors，MIT 许可见 vendor/freefall/LICENSE。
本脚本只在构建机运行，兼容 macOS 命令行工具自带的 Python 3.9。
"""

import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
LOCK = ROOT / "vendor/python/runtime.lock.json"
PIN = json.loads(LOCK.read_text())
MINOR = ".".join(PIN["version"].split(".")[:2])
LIB = f"libpython{MINOR}.dylib"
APP = "PilotBrain"
ARCHES = {"arm64": "aarch64", "x86_64": "x86_64"}
SKIP = {"site-packages", "test", "tests", "idlelib", "tkinter", "turtledemo", "ensurepip", "pydoc_data"}


def run(*args):
    subprocess.run(args, check=True)


def verify(path, pin):
    if path.is_symlink() or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != pin:
        raise ValueError(f"运行库校验失败：{path.name}")


def runtime(cache, architecture):
    filename = f'cpython-{PIN["version"]}+{PIN["release"]}-{architecture}-apple-darwin-install_only_stripped.tar.gz'
    pin = PIN["sha256"][filename]
    archive = cache / filename
    if not archive.exists():
        url = PIN["checksums"].rsplit("/", 1)[0] + "/" + filename.replace("+", "%2B")
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            part = Path(tmp) / filename
            run("/usr/bin/curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
                "--retry", "3", "--connect-timeout", "20", "--max-time", "1800", "-o", part, url)
            verify(part, pin)
            part.replace(archive)
    verify(archive, pin)
    return archive


def unpack(archive, work, resources):
    """只取普通文件，拒绝链接，不解包命令行程序、pip、第三方包或虚拟环境。"""
    prefix = Path("python/lib") / f"python{MINOR}"
    headers = Path("python/include") / f"python{MINOR}"
    modules = {}
    with tarfile.open(archive, mode="r|gz") as tar:
        for entry in tar:
            path = Path(entry.name)
            if not entry.isfile() or path.is_absolute() or ".." in path.parts:
                continue
            if path == Path("python/lib") / LIB:
                dest = work / LIB
            elif headers in path.parents and path.suffix == ".h":
                dest = work / "include" / path.relative_to(headers)
            elif prefix in path.parents:
                rel = path.relative_to(prefix)
                if rel.name == "LICENSE.txt" and len(rel.parts) == 1:
                    dest = resources / "Python-LICENSE.txt"
                elif path.suffix == ".py" and not SKIP.intersection(rel.parts) and not rel.name.startswith("_sysconfigdata"):
                    modules[rel.as_posix()] = tar.extractfile(entry).read()
                    continue
                else:
                    continue
            else:
                continue
            dest.parent.mkdir(exist_ok=True, parents=True)
            with dest.open("wb") as output:
                shutil.copyfileobj(tar.extractfile(entry), output)
    verify(resources / "Python-LICENSE.txt", PIN["licenseSha256"])
    if "encodings/__init__.py" not in modules:
        raise ValueError("运行库缺少标准库")
    return modules


def compile_arch(archive, arch, root, resources):
    work = root / arch
    work.mkdir()
    modules = unpack(archive, work, resources)
    # 不携带构建机的绝对路径，运行时仅从签名包内解析 libpython。
    run("/usr/bin/install_name_tool", "-id", "@rpath/" + LIB, work / LIB)
    run("/usr/bin/xcrun", "clang", "-arch", arch, "-mmacosx-version-min=14.0", "-Os",
        "-Wall", "-Wextra", "-Werror", "-I", work / "include", ROOT / "scripts/brain-runtime/launcher.c",
        work / LIB, "-Wl,-rpath,@executable_path/../Frameworks", "-framework", "CoreFoundation",
        "-framework", "Security", "-o", work / APP)
    return modules


def copy_sources(source, target):
    if source.is_symlink() or not source.is_dir():
        raise ValueError(f"无效的源码目录：{source}")
    for path in sorted(source.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"源码不能含符号链接：{path}")
        if path.suffix != ".py":
            continue
        dest = target / path.relative_to(source)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, dest)
        dest.chmod(0o644)


def combine(work, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    run("/usr/bin/lipo", "-create", *(work / arch / target.name for arch in ARCHES), "-output", target)
    if set(subprocess.check_output(["/usr/bin/lipo", "-archs", target], text=True).split()) != set(ARCHES):
        raise ValueError(f"运行库架构不完整：{target.name}")
    target.chmod(0o755)


def build(stage, identity, cache):
    if not stage.is_absolute() or not cache.is_absolute():
        raise ValueError("stage 和 cache 必须是绝对路径")
    if identity != "-" and not re.fullmatch(r"[0-9a-fA-F]{40}", identity):
        raise ValueError("请指定开发者证书指纹，或用 - 进行本地自测")
    stage.mkdir(parents=True, exist_ok=True)
    cache = cache / "verified"
    cache.mkdir(parents=True, exist_ok=True)
    target = stage / (APP + ".app")
    if target.is_symlink() or target.exists():
        raise ValueError("请使用全新的构建目录")
    with tempfile.TemporaryDirectory(dir=stage.parent) as tmp:
        work = Path(tmp)
        app = work / target.name
        contents = app / "Contents"
        resources = contents / "Resources"
        resources.mkdir(parents=True)
        for name in ("brain", "vendor/freefall/py/freefall"):
            copy_sources(ROOT / name, resources / name)
        if not (resources / "brain/pilot.py").is_file():
            raise ValueError("缺少固定入口 brain/pilot.py")
        shutil.copyfile(ROOT / "vendor/freefall/LICENSE", resources / "Freefall-LICENSE.txt")
        shutil.copyfile(LOCK, resources / LOCK.name)
        notices = LOCK.parent / "THIRD-PARTY.txt"
        verify(notices, PIN["thirdPartySha256"])
        shutil.copyfile(notices, resources / "Python-THIRD-PARTY.txt")
        version = json.loads((ROOT / "ghost.json").read_text())["version"]
        info = {
            "CFBundleIdentifier": "app.olume.voicepilot.brain",
            "CFBundleName": APP,
            "CFBundleExecutable": APP,
            "CFBundlePackageType": "APPL",
            "CFBundleShortVersionString": version,
            "CFBundleVersion": version,
            "LSMinimumSystemVersion": "14.0",
            "LSBackgroundOnly": True,
        }
        (contents / "Info.plist").write_bytes(plistlib.dumps(info))
        modules = {}
        for arch, distribution in ARCHES.items():
            current = compile_arch(runtime(cache, distribution), arch, work, resources)
            if modules and modules != current:
                raise ValueError("两种架构的 Python 标准库不一致")
            modules = current
        with zipfile.ZipFile(resources / "stdlib.zip", "w") as library:
            for path in sorted(modules):
                library.writestr(zipfile.ZipInfo(path), modules[path], compress_type=zipfile.ZIP_DEFLATED)
        lib = contents / "Frameworks" / LIB
        combine(work, lib)
        combine(work, contents / "MacOS" / APP)
        # 正式签名保持 Hardened Runtime 和库验证。临时签名仅用于本机测试，不发给用户。
        options = ["--timestamp=none"] if identity == "-" else ["--timestamp", "--options", "runtime"]
        for path in (lib, app):
            run("/usr/bin/codesign", "--force", "--sign", identity, *options, path)
        run("/usr/bin/codesign", "--verify", "--strict", "--deep", "--all-architectures", app)
        files = [p for p in app.rglob("*") if p.is_file()]
        size = sum(p.stat().st_size for p in files)
        print(f"PilotBrain 已核验，CPython {PIN['version']}，共 {len(files)} 个文件，{size} 字节")
        app.rename(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", required=True, type=Path)
    parser.add_argument("--identity", required=True)
    parser.add_argument("--cache", required=True, type=Path)
    args = parser.parse_args()
    build(args.stage, args.identity, args.cache)
