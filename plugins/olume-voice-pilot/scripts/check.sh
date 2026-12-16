#!/bin/sh
# 在 Mac 上独立测试插件，不启动 OLUME，不调用真实麦克风、身份验证或其他应用。
set -eu
cd "$(dirname "$0")/.."
out=$(mktemp -d "${TMPDIR:-/tmp}/voice-pilot-check.XXXXXXXX")
trap 'rm -rf "$out"' EXIT
compile() {
  dest=$1
  shift
  xcrun swiftc -swift-version 5 -warnings-as-errors -strict-concurrency=complete \
    -target "$(uname -m)-apple-macosx14.0" "$@" -o "$out/$dest"
}
# Swift 同一模块不能包含两个同名源文件，仅在临时目录为测试入口换名。
cp tests/Cities.swift "$out/CityTests.swift"
compile Cities example/Cities.swift "$out/CityTests.swift"
"$out/Cities"
compile Commands native/PilotCommand.swift vendor/freefall/Safety.swift tests/Commands.swift
compile Access native/PilotAccess.swift tests/Access.swift
compile Session native/PilotCommand.swift native/PilotSessionPlan.swift native/PilotSpeech.swift tests/SessionTests.swift
compile Axis native/PilotCommand.swift native/Axis*.swift tests/AxisTests.swift
compile Preview native/PilotCommand.swift native/Axis*.swift native/PilotWindow.swift tests/WindowPreview.swift
"$out/Commands"
"$out/Access"
"$out/Session"
"$out/Axis"
mkdir -p "$out/home" "${PILOT_PREVIEWS:-$out}"
HOME="$out/home" CFFIXED_USER_HOME="$out/home" "$out/Preview" "${PILOT_PREVIEWS:-$out}"
node --test tests/worker.cjs
