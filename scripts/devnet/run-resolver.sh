#!/usr/bin/env bash
# Builds services/resolver (the create page's AI draft / review / source check) and runs it on
# 127.0.0.1:${RESOLVER_PORT:-18791}, detached, like run-service.sh. serve-web.mjs proxies /ai/* to it when AI_URL is set.
#
# The model key is optional and read by path, never printed: MARKET_AI_KEY_FILE=<file with the key>, by default
# $DEVNET_KEYS/market-ai.key when that file exists (mode 600, the key alone), so a reboot (devnet-boot.sh) keeps it.
# Without a key, /draft and /review answer 503 and /health reports ai: false; /check-source still works.
# MARKET_AI_BASE_URL and MARKET_AI_MODEL pass through (default: the Anthropic API, see services/resolver/README.md);
# $DEVNET_KEYS/market-ai.env, when it exists, may set them (no secrets in it).
# The internal routes of the AI judge and voter (POST /internal/judge, /internal/vote-decision) take the token in
# $DEVNET_DIR/ai-internal-token (AI_INTERNAL_TOKEN_FILE; mode 600, generated once, shared with run-service.sh and
# run-keeper.sh, never printed). AI_INTERNAL_PER_HOUR and AI_INTERNAL_DAILY_CAP pass through.
# Logs: $DEVNET_DIR/resolver.log. Stop: kill "$(cat "$DEVNET_DIR/resolver.pid")".
set -euo pipefail
source "$(dirname "$0")/env.sh"
if [ -z "${MARKET_AI_KEY_FILE:-}" ] && [ -f "$DEVNET_KEYS/market-ai.key" ]; then MARKET_AI_KEY_FILE="$DEVNET_KEYS/market-ai.key"; fi
if [ -f "$DEVNET_KEYS/market-ai.env" ]; then
  # Only the two settings, read line by line: the file is not sourced.
  while IFS='=' read -r k v; do
    case "$k" in MARKET_AI_BASE_URL|MARKET_AI_MODEL) [ -n "${!k:-}" ] || export "$k=$v" ;; esac
  done <"$DEVNET_KEYS/market-ai.env"
fi
SVC="$REPO/services/resolver"
PORT_="${RESOLVER_PORT:-18791}"
[ -d "$SVC/node_modules" ] || (cd "$SVC" && npm ci --no-audit --no-fund >/dev/null)
(cd "$SVC" && node build.mjs >/dev/null 2>&1)
[ -s "$DEVNET_DIR/ai-internal-token" ] || (umask 077 && head -c 32 /dev/urandom | base64 | tr -d '/+=\n' >"$DEVNET_DIR/ai-internal-token")

if [ -f "$DEVNET_DIR/resolver.pid" ] && kill -0 "$(cat "$DEVNET_DIR/resolver.pid")" 2>/dev/null; then
  kill "$(cat "$DEVNET_DIR/resolver.pid")"; sleep 1
fi
(
  export NODE_ENV=production HOST=127.0.0.1 PORT="$PORT_"
  export AI_INTERNAL_TOKEN_FILE="${AI_INTERNAL_TOKEN_FILE:-$DEVNET_DIR/ai-internal-token}"
  export MARKET_AI_ORIGINS="${MARKET_AI_ORIGINS:-https://veiled.mdloglabs.org,http://127.0.0.1:8797}"
  if [ -n "${MARKET_AI_KEY_FILE:-}" ]; then
    [ -s "$MARKET_AI_KEY_FILE" ] || { echo "MARKET_AI_KEY_FILE is empty or missing"; exit 1; }
    MARKET_AI_API_KEY="$(tr -d '\n' <"$MARKET_AI_KEY_FILE")"
    export MARKET_AI_API_KEY
  fi
  cd "$SVC"
  setsid nohup node --enable-source-maps --disable-warning=ExperimentalWarning dist/server.js >>"$DEVNET_DIR/resolver.log" 2>&1 </dev/null &
  echo $! >"$DEVNET_DIR/resolver.pid"
)
for _ in $(seq 1 20); do curl -sf "http://127.0.0.1:$PORT_/health" >/dev/null && break; sleep 1; done
curl -sf "http://127.0.0.1:$PORT_/health" || { echo "resolver did not start, see $DEVNET_DIR/resolver.log"; tail -20 "$DEVNET_DIR/resolver.log"; exit 1; }
echo
echo "resolver up at http://127.0.0.1:$PORT_ (pid $(cat "$DEVNET_DIR/resolver.pid"))"
