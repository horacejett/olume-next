#!/bin/sh
# Freefall v0.2.0 的 Swift 源码保持独立模块。静态链接，无需安装 Swift 包或启动其他应用。
set -eu
case "$1" in arm64|x86_64) arch=$1 ;; *) echo "请选择 arm64 或 x86_64" >&2; exit 2 ;; esac
case "$2" in /*) out=$2 ;; *) echo "请提供绝对输出目录" >&2; exit 2 ;; esac
embedded=$(cd "$(dirname "$0")/embedded" && pwd)
cd "$(dirname "$0")/../vendor/freefall/swift"
mkdir -p "$out"

# 检查完整清单和文件内容，避免把意外落入源码目录的 Swift 文件一起编入执行器。
echo "2e6626838a9d51a4d5921228c21b9029d029af75b264a4d3ea23f50310630769  SHA256SUMS" | shasum -a256 -c -s
find Package.swift Sources Tests -type f -name '*.swift' | LC_ALL=C sort | xargs shasum -a256 | cmp - SHA256SUMS
if [ -n "$(find Sources -type l -print -quit)" ]; then
    echo "不允许使用源码软链接" >&2
    exit 1
fi

# 修改仅应用于临时构建副本。正式二进制与 swift test 使用同一份 FreefallClient。
stage=$(mktemp -d "$out/Freefall.XXXXXXXX")
cp -R Package.swift Sources Tests "$stage/"
cd "$stage"
for name in Capture Session; do
    /usr/bin/patch -f -F 0 -p1 < "$embedded/$name.patch"
done
for name in WindowCapture LocalSession; do
    if [ -f "$embedded/$name.swift" ]; then cp "$embedded/$name.swift" Sources/FreefallClient/; fi
    cp "$embedded/${name}Tests.swift" Tests/FreefallClientTests/
done
printf '%s\n' "$stage" > "$out/test-package"

compile_module() {
    module=$1
    shift
    xcrun swiftc -swift-version 5 -target "$arch-apple-macosx14.0" \
        -O -parse-as-library -whole-module-optimization -emit-library -static \
        -module-name "$module" -emit-module -emit-module-path "$out/$module.swiftmodule" \
        -o "$out/lib$module.a" "$@"
}
compile_module FreefallCore Sources/FreefallCore/*.swift
compile_module FreefallClient -I "$out" Sources/FreefallClient/*.swift Sources/FreefallClient/UI/*.swift
