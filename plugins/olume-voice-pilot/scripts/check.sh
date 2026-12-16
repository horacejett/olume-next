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
compile Commands native/PilotCommand.swift vendor/freefall/*.swift tests/Commands.swift
compile Access native/PilotAccess.swift tests/Access.swift
compile Session native/PilotCommand.swift native/PilotSessionPlan.swift native/PilotSpeech.swift native/LiveUtterance.swift tests/SessionTests.swift
compile Live native/PilotCommand.swift native/PilotSpeech.swift native/LiveUtterance.swift tests/LiveUtteranceTests.swift
compile Gemini native/PilotCommand.swift native/Axis*.swift native/GeminiLive.swift native/LiveScreen.swift vendor/freefall/*.swift tests/GeminiTests.swift
compile Axis native/PilotCommand.swift native/Axis*.swift native/PilotOpen.swift vendor/freefall/OpenTarget.swift tests/AxisTests.swift
compile Preview native/PilotCommand.swift native/Axis*.swift native/PilotWindow.swift tests/WindowPreview.swift
"$out/Commands"
"$out/Access"
"$out/Session"
"$out/Live"
"$out/Gemini"
"$out/Axis"
mkdir -p "$out/home" "${PILOT_PREVIEWS:-$out}"
HOME="$out/home" CFFIXED_USER_HOME="$out/home" "$out/Preview" "${PILOT_PREVIEWS:-$out}"
node --test tests/worker.cjs

# 上游测试不改源码。只在临时包内将两个模块的导入名统一到插件实际使用的模块。
project="$out/Upstream"
mkdir -p "$project/Sources/FreefallCore" "$project/Tests/UpstreamTests"
cp vendor/freefall/*.swift "$project/Sources/FreefallCore/"
for f in tests/upstream/*.swift; do
  sed 's/import FreefallClient/import FreefallCore/' "$f" > "$project/Tests/UpstreamTests/$(basename "$f")"
done
cat > "$project/Package.swift" <<'EOF'
// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "Upstream", platforms: [.macOS(.v14)], targets: [
    .target(name: "FreefallCore"),
    .testTarget(name: "UpstreamTests", dependencies: ["FreefallCore"])
])
EOF
plugins="$(xcode-select -p)/usr/lib/swift/host/plugins/testing"
if [ -f "$plugins/libTestingMacros.dylib" ]; then
  xcrun swift test --package-path "$project" -Xswiftc -plugin-path -Xswiftc "$plugins"
else
  xcrun swift test --package-path "$project"
fi
