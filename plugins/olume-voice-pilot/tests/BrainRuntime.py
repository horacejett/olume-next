"""在一次性目录验收嵌入式解释器。测试入口和干扰文件永不进入发行包。"""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
ENTRY = """
import asyncio, hashlib, json, math, os, socket, ssl, struct, sys, time, zlib
from pathlib import Path
from freefall.brain import Brain, BrainConfig
from freefall.safety.gate import SafetyGate
from freefall.decide.local import LocalDecider
from freefall.capture.ring import FrameRing
from freefall.elements import ElementStore
assert sys.flags.isolated and sys.flags.safe_path and sys.flags.no_site
assert sys.flags.dont_write_bytecode and sys.flags.ignore_environment and sys.flags.no_user_site
assert len(sys.argv) == 1 and sys.argv[0] == __file__
assert len(sys.path) == 3 and all(Path(p).is_relative_to(Path(__file__).parents[1]) for p in sys.path)
assert all([Brain, BrainConfig, SafetyGate, LocalDecider, FrameRing, ElementStore])
assert ssl.OPENSSL_VERSION and zlib.ZLIB_VERSION and asyncio.run(asyncio.sleep(0, result=True))
print(json.dumps({"version": sys.version.split()[0], "machine": os.uname().machine}))
"""


def create(source):
    # 与正式构建使用同一个封装脚本和二进制启动器，替换的只有测试目录内的服务源码。
    for item in ("ghost.json", "vendor/freefall/LICENSE", "vendor/python/runtime.lock.json",
                 "vendor/python/THIRD-PARTY.txt", "scripts/brain-runtime.py", "scripts/brain-runtime/launcher.c"):
        (source / item).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / item, source / item)
    (source / "brain").mkdir()
    (source / "brain/pilot.py").write_text(ENTRY)
    shutil.copytree(ROOT / "vendor/freefall/py", source / "vendor/freefall/py")


def test(cache):
    with tempfile.TemporaryDirectory(prefix="验收 Python ", dir=cache) as directory:
        work = Path(directory)
        source, stage, poison = work / "source", work / "stage/node", work / "untrusted"
        create(source)
        poison.mkdir()
        for name in ("sitecustomize.py", "pilot.py", "json.py", "freefall.py"):
            (poison / name).write_text("raise RuntimeError('不应从外部加载模块')\n")
        env = {"HOME": str(poison), "PATH": "", "PYTHONHOME": str(poison), "PYTHONPATH": str(poison),
               "PYTHONSTARTUP": str(poison / "pilot.py"), "PYTHONINSPECT": "1"}
        subprocess.run([sys.executable, "-I", "-B", source / "scripts/brain-runtime.py",
                        "--stage", stage, "--identity", "-", "--cache", cache], check=True)
        relocated = work / "已安装"
        stage.rename(relocated)
        app = relocated / "PilotBrain.app"
        binary = app / "Contents/MacOS/PilotBrain"
        version = json.loads((source / "vendor/python/runtime.lock.json").read_text())["version"]
        assert not any(p.is_symlink() for p in app.rglob("*"))
        assert not (app / "Contents/MacOS/python").exists()
        kwargs = dict(env=env, cwd=poison, input=b"", capture_output=True, timeout=12)
        archs = ["arm64"]
        if Path("/Library/Apple/usr/libexec/oah/libRosettaRuntime").is_file():
            archs.append("x86_64")
        for arch in archs:
            start = time.monotonic()
            result = subprocess.run(["/usr/bin/arch", "-" + arch, binary], **kwargs)
            assert result.returncode == 0, (result.returncode, result.stderr)
            assert json.loads(result.stdout) == {"version": version, "machine": arch}
            print(f"OK {arch} 隔离启动 {time.monotonic() - start:.3f} 秒")
        for args in (["-c", "print(42)"], ["-m", "venv"], [str(poison / "pilot.py")], ["--version"]):
            result = subprocess.run([binary, *args], **kwargs)
            assert result.returncode == 64 and not result.stdout
        assert not list(app.rglob("*.pyc")) and not list(app.rglob("__pycache__"))
        (app / "Contents/Resources/brain/pilot.py").write_text("print(42)\n")
        result = subprocess.run([binary], **kwargs)
        assert result.returncode == 77 and not result.stdout
        print("OK 已拒绝外部入口与签名资源篡改，未生成任何字节码")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", required=True, type=Path)
    test(parser.parse_args().cache.resolve())
