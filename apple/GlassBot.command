#!/bin/zsh
set -eu
cd "${0:A:h}/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -d node_modules ]]; then npm ci; fi
project=apple/GlassBot.xcodeproj
build=(xcodebuild -jobs 1 -project "$project" -scheme GlassBotMac -configuration Debug -destination platform=macOS,arch=arm64)
nice -n 15 "${build[@]}" -quiet build
dir=$("${build[@]}" -showBuildSettings | sed -n 's/^ *TARGET_BUILD_DIR = //p' | head -1)
open "$dir/GlassBotMac.app"
exec node src/daemon/index.ts --no-open
