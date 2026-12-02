#!/usr/bin/env bash
# Builds services/keeper (the turbo keeper: opens, settles, cancels and closes veiled_venue's turbo rounds from Pyth)
# and runs it against devnet, detached, like run-resolver.sh, with GET /health on 127.0.0.1:${KEEPER_PORT:-18792}.
#
# The keypair is read by path and never printed: KEEPER_KEYPAIR_PATH, default $DEVNET_KEYS/devnet-keeper.json. Create
# and fund it first: it signs every keeper transaction and pays each round's rent (~0.0012 SOL) until close_round
# returns it. The feeds must be set first (node scripts/devnet/run.mjs turbo-feeds).
# Pass-through settings: KEEPER_DRY_RUN=1 (log what it would send, send nothing; no key needed), KEEPER_SYMBOLS=SOL,BTC
# (allowlist), KEEPER_PRIORITY_FEE (micro-lamports per CU, default 10000), KEEPER_RPC_PER_10S (default 40),
# VENUE_PROGRAM_ID, RPC_WS_URL, LOG_LEVEL. The RPC is $DEVNET_RPC (HELIUS_RPC_URL when set; never echoed).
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
  cd "$SVC"
  setsid nohup node --enable-source-maps --disable-warning=ExperimentalWarning dist/main.js >>"$DEVNET_DIR/keeper.log" 2>&1 </dev/null &
  echo $! >"$DEVNET_DIR/keeper.pid"
)
for _ in $(seq 1 20); do curl -sf "http://127.0.0.1:$PORT_/health" >/dev/null && break; sleep 1; done
curl -sf "http://127.0.0.1:$PORT_/health" || { echo "keeper did not start, see $DEVNET_DIR/keeper.log"; tail -20 "$DEVNET_DIR/keeper.log"; exit 1; }
echo
echo "keeper up at http://127.0.0.1:$PORT_/health (pid $(cat "$DEVNET_DIR/keeper.pid")$([ "$DRY" = "1" ] && echo ', dry run'))"
