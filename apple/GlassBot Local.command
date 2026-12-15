#!/bin/zsh
# A separate local chat workspace for a trusted home Wi-Fi network.
set -eu
cd "${0:A:h}/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
export OLLAMA_HOST=127.0.0.1:11434
export GLASSBOT_WATCH_IP="${GLASSBOT_WATCH_IP:-$(ipconfig getifaddr en0 || true)}"
[[ -n "$GLASSBOT_WATCH_IP" ]] || { echo 'Подключите Mac к домашней сети Wi-Fi.'; exit 1; }
export GLASSBOT_WATCH_AGENT=agent_assistant
export GLASSBOT_WATCH_AGENTS=agent_researcher,agent_engineer,agent_writer
if [[ ! -d node_modules ]]; then npm ci; fi
if ! curl -sf --max-time 3 "http://$OLLAMA_HOST/api/version" >/dev/null; then
  OLLAMA_KEEP_ALIVE=2m OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1 nice -n 15 ollama serve >/dev/null 2>&1 &
  server=$!
  trap 'kill "$server" 2>/dev/null || true' EXIT
  for i in {1..30}; do
    curl -sf --max-time 1 "http://$OLLAMA_HOST/api/version" >/dev/null && break
    sleep 0.4
  done
fi
ollama show qwen2.5:1.5b >/dev/null 2>&1 || ollama pull qwen2.5:1.5b
if [[ " $* " != *" --no-open "* ]]; then
  export GLASSBOT_NATIVE_PAIRING=1
  echo 'GlassBot · в панели окна нажмите значок iPhone, чтобы скопировать ключ. Оставьте этот терминал открытым. Для остановки нажмите Control+C.'
  build=(xcodebuild -jobs 1 -project apple/GlassBot.xcodeproj -scheme GlassBotMac -configuration Debug -destination platform=macOS,arch=arm64)
  nice -n 15 "${build[@]}" -quiet build
  dir=$("${build[@]}" -showBuildSettings | sed -n 's/^ *TARGET_BUILD_DIR = //p' | head -1)
  open -n --env GLASSBOT_WATCH_LOCAL=1 --env "GLASSBOT_WATCH_IP=$GLASSBOT_WATCH_IP" \
    --env "GLASSBOT_WATCH_AGENT=$GLASSBOT_WATCH_AGENT" --env "GLASSBOT_WATCH_AGENTS=$GLASSBOT_WATCH_AGENTS" \
    "$dir/GlassBotMac.app"
fi
nice -n 10 node src/daemon/index.ts --watch-local --no-open "$@"
