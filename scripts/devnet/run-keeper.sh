#!/usr/bin/env bash
# Builds services/keeper (the turbo keeper: opens, settles, cancels and closes veiled_venue's turbo rounds from Pyth or
# Chainlink price accounts)
# and runs it against devnet, detached, like run-resolver.sh, with GET /health on 127.0.0.1:${KEEPER_PORT:-18792}.
#
# The keypair is read by path and never printed: KEEPER_KEYPAIR_PATH, default $DEVNET_KEYS/devnet-keeper.json. Create
# and fund it first: it signs every keeper transaction and pays each round's rent (~0.0012 SOL) until close_round
# returns it. The feeds must be set first (node scripts/devnet/run.mjs turbo-feeds).
# Pass-through settings: KEEPER_DRY_RUN=1 (log what it would send, send nothing; no key needed), KEEPER_SYMBOLS=SOL,BTC
# (allowlist), KEEPER_PRIORITY_FEE (micro-lamports per CU, default 10000), KEEPER_RPC_PER_10S (default 40),
# VENUE_PROGRAM_ID, RPC_WS_URL, LOG_LEVEL. The RPC is $DEVNET_RPC (HELIUS_RPC_URL when set; never echoed).
# AI_AGENT=1 also runs the AI judge and voter of the evidence pots (EVIDENCE-DESIGN §5), signed by AI_JUDGE_KEYPAIR
# (default $DEVNET_KEYS/devnet-ai-judge.json: funded with SOL and mUSDC for vote bonds; read by path, never printed),
# asking the resolver (AI_RESOLVER_URL, default http://127.0.0.1:${RESOLVER_PORT:-18791}) and storing receipts in the
# API (VEILED_API_URL, default $DEVNET_API), both with the token in AI_INTERNAL_TOKEN_FILE (default
# $DEVNET_DIR/ai-internal-token, generated once, mode 600, shared with run-service.sh and run-resolver.sh). Start the
# API and the resolver first.
# Logs (JSON lines): $DEVNET_DIR/keeper.log. Stop: kill "$(cat "$DEVNET_DIR/keeper.pid")".
set -euo pipefail
source "$(dirname "$0")/env.sh"
SVC="$REPO/services/keeper"
PORT_="${KEEPER_PORT:-18792}"
KEY="${KEEPER_KEYPAIR_PATH:-$DEVNET_KEYS/devnet-keeper.json}"
DRY="${KEEPER_DRY_RUN:-0}"
if [ "$DRY" != "1" ] && [ ! -s "$KEY" ]; then
  echo "missing $KEY: create and fund the keeper key first (or run with KEEPER_DRY_RUN=1)"
  exit 1
fi
AI="${AI_AGENT:-0}"
AI_KEY="${AI_JUDGE_KEYPAIR:-$DEVNET_KEYS/devnet-ai-judge.json}"
AI_TOKEN="${AI_INTERNAL_TOKEN_FILE:-$DEVNET_DIR/ai-internal-token}"
if [ "$AI" = "1" ]; then
  [ -s "$AI_KEY" ] || { echo "missing $AI_KEY: create and fund the AI judge key first (or run without AI_AGENT=1)"; exit 1; }
  [ -n "${AI_INTERNAL_TOKEN_FILE:-}" ] || [ -s "$AI_TOKEN" ] || (umask 077 && head -c 32 /dev/urandom | base64 | tr -d '/+=\n' >"$AI_TOKEN")
  [ -s "$AI_TOKEN" ] || { echo "missing $AI_TOKEN"; exit 1; }
fi
[ -d "$SVC/node_modules" ] || (cd "$SVC" && npm ci --no-audit --no-fund >/dev/null)
(cd "$SVC" && node build.mjs >/dev/null 2>&1)

if [ -f "$DEVNET_DIR/keeper.pid" ] && kill -0 "$(cat "$DEVNET_DIR/keeper.pid")" 2>/dev/null; then
  old="$(cat "$DEVNET_DIR/keeper.pid")"
  kill "$old"
  # It waits up to 15 s for sends in flight before it exits.
  for _ in $(seq 1 20); do kill -0 "$old" 2>/dev/null || break; sleep 1; done
fi
(
  export NODE_ENV=production RPC_URL="$DEVNET_RPC" KEEPER_PORT="$PORT_" KEEPER_DRY_RUN="$DRY"
  if [ -s "$KEY" ]; then export KEEPER_KEYPAIR_PATH="$KEY"; else unset KEEPER_KEYPAIR_PATH; fi
  export AI_AGENT="$AI"
  if [ "$AI" = "1" ]; then
    export AI_JUDGE_KEYPAIR="$AI_KEY" AI_INTERNAL_TOKEN_FILE="$AI_TOKEN"
    export VEILED_API_URL="${VEILED_API_URL:-$DEVNET_API}" AI_RESOLVER_URL="${AI_RESOLVER_URL:-http://127.0.0.1:${RESOLVER_PORT:-18791}}"
  fi
  cd "$SVC"
  setsid nohup node --enable-source-maps --disable-warning=ExperimentalWarning dist/main.js >>"$DEVNET_DIR/keeper.log" 2>&1 </dev/null &
  echo $! >"$DEVNET_DIR/keeper.pid"
)
for _ in $(seq 1 20); do curl -sf "http://127.0.0.1:$PORT_/health" >/dev/null && break; sleep 1; done
curl -sf "http://127.0.0.1:$PORT_/health" || { echo "keeper did not start, see $DEVNET_DIR/keeper.log"; tail -20 "$DEVNET_DIR/keeper.log"; exit 1; }
echo
echo "keeper up at http://127.0.0.1:$PORT_/health (pid $(cat "$DEVNET_DIR/keeper.pid")$([ "$DRY" = "1" ] && echo ', dry run')$([ "$AI" = "1" ] && echo ', AI judge and voter on'))"
