#!/bin/sh
# Mac 本地隔离自测。仅用测试入口，不启动 OLUME、真实麦克风、其他目标应用或云模型。
set -eu
export LC_COLLATE=C
cd "$(dirname "$0")/.."
out=$(mktemp -d "${TMPDIR:-/tmp}/voice-pilot-check.XXXXXXXX")
trap 'rm -rf "$out"' EXIT
arch=$(uname -m)
libs="$out/lib"
cache=${PILOT_BRAIN_CACHE:-"$(cd ../.. && pwd)/.codex-audit/voice-pilot/vision-0.1.2/runtime"}
mkdir -p "$out/home" "$cache" "${PILOT_PREVIEWS:-$out}"
node scripts/package.mjs --verify
/usr/bin/python3 -I -B tests/BrainRuntime.py --cache "$cache"
/usr/bin/python3 -I -B scripts/brain-runtime.py --stage "$out/stage/node" --identity - --cache "$cache"
brain="$out/stage/node/PilotBrain.app/Contents/MacOS/PilotBrain"
sh scripts/freefall-swift.sh "$arch" "$libs"
compile() {
  dest=$1
  shift
  xcrun swiftc -swift-version 5 -warnings-as-errors -strict-concurrency=complete \
    -target "$arch-apple-macosx14.0" -I "$libs" -L "$libs" -lFreefallClient -lFreefallCore \
    "$@" -o "$out/$dest"
}
# Swift 同一模块不能包含两个同名源文件，仅在临时目录为测试入口换名。
cp tests/Cities.swift "$out/CityTests.swift"
compile Cities example/Cities.swift "$out/CityTests.swift"
compile Commands native/PilotCommand.swift tests/Commands.swift
compile Access native/PilotAccess.swift tests/Access.swift
compile Session native/PilotCommand.swift native/PilotSessionPlan.swift native/PilotSpeech.swift native/LiveUtterance.swift tests/SessionTests.swift
compile Live native/PilotCommand.swift native/PilotSpeech.swift native/LiveUtterance.swift tests/LiveUtteranceTests.swift
compile Gemini native/PilotCommand.swift native/Axis*.swift native/PilotOpen.swift native/GeminiLive.swift native/LiveScreen.swift tests/GeminiTests.swift
compile Axis native/PilotCommand.swift native/Axis*.swift native/PilotOpen.swift tests/AxisTests.swift
compile Preview native/PilotCommand.swift native/Axis*.swift native/PilotOpen.swift native/PilotWindow.swift tests/WindowPreview.swift
compile Freefall -D PILOT_TEST native/[A-Z]*.swift tests/FreefallTests.swift
compile Vision -D PILOT_TEST native/[A-Z]*.swift tests/VisionTests.swift
for suite in Cities Commands Access Session Live Gemini Axis Freefall; do
  "$out/$suite"
done
HOME="$out/home" CFFIXED_USER_HOME="$out/home" "$out/Vision" "$brain"
HOME="$out/home" CFFIXED_USER_HOME="$out/home" "$out/Preview" "${PILOT_PREVIEWS:-$out}"
node --test tests/worker.cjs

# 用同一份 FreefallCore / FreefallClient 模块的上游离线测试，构建产物隔离在临时目录。
plugins="$(xcode-select -p)/usr/lib/swift/host/plugins/testing"
set -- --package-path "$(cat "$libs/test-package")" --scratch-path "$out/upstream"
if [ -f "$plugins/libTestingMacros.dylib" ]; then
  set -- "$@" -Xswiftc -plugin-path -Xswiftc "$plugins"
fi
xcrun swift test "$@"
