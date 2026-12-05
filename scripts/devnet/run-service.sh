#!/usr/bin/env bash
# Builds services/api and runs it against devnet on 127.0.0.1:$DEVNET_API_PORT, detached (it outlives this shell),
# with the indexer and the relayer on. Keys come from $DEVNET_KEYS by path; the operator token for the admin endpoints
# is generated once into $DEVNET_DIR/admin-token (mode 600) and never printed. The SQLite DB in $DEVNET_DIR is kept
# across restarts (indexer position, lookup tables). Logs: $DEVNET_DIR/api.log. Stop with stop.sh.
# Evidence pots: the token of the internal routes the AI judge and voter use (x-evidence-token) is generated once into
# $DEVNET_DIR/ai-internal-token (mode 600, shared with run-resolver.sh and run-keeper.sh) and never printed.
set -euo pipefail
source "$(dirname "$0")/env.sh"
API="$REPO/services/api"
for k in devnet-relayer devnet-screening; do
  [ -s "$DEVNET_KEYS/$k.json" ] || { echo "missing $DEVNET_KEYS/$k.json"; exit 1; }
done
(cd "$API" && node build.mjs >/dev/null 2>&1)
[ -s "$DEVNET_DIR/admin-token" ] || (umask 077 && head -c 32 /dev/urandom | base64 | tr -d '/+=\n' >"$DEVNET_DIR/admin-token")
[ -s "$DEVNET_DIR/ai-internal-token" ] || (umask 077 && head -c 32 /dev/urandom | base64 | tr -d '/+=\n' >"$DEVNET_DIR/ai-internal-token")

if [ -f "$DEVNET_DIR/api.pid" ] && kill -0 "$(cat "$DEVNET_DIR/api.pid")" 2>/dev/null; then
  kill "$(cat "$DEVNET_DIR/api.pid")"; sleep 2
fi
(
  export NODE_ENV=production LOG_LEVEL=info HOST=127.0.0.1 PORT="$DEVNET_API_PORT"
  export CLUSTER=devnet RPC_URL="$DEVNET_SERVICE_RPC" USDC_MINT=3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ
  export DATABASE_URL="sqlite:$DEVNET_DIR/api.db" VEILED_PROGRAM_ID="$VEILED_PROGRAM_ID"
  # Gentle on the public endpoint (100 requests / 10 s per IP).
  export INDEXER_ENABLED=true INDEXER_POLL_SEC="${DEVNET_INDEXER_POLL_SEC:-5}" INDEXER_FINALIZE_SEC=30
  export MARKETS_REFRESH_SEC="${DEVNET_MARKETS_REFRESH_SEC:-180}"
  export RELAYER_ENABLED=true RELAYER_KEYPAIR_PATH="$DEVNET_KEYS/devnet-relayer.json" RELAYER_ALERT_SOL=0.3
  # Relay fees as mainnet charges them: the SOL the relayer spends (nullifier and account rent, transaction fees) at
  # Pyth's SOL/USD now, plus the 20 % margin, capped at max_fee. DEVNET_SOL_USD=<price> fixes the price; 0 charges
  # only the floors (min_fee), as before 5 Dec 2026.
  export RELAYER_SOL_USD="${DEVNET_SOL_USD:-pyth}"
  export VENUE_PROGRAM_ID="${VENUE_PROGRAM_ID:-8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos}"
  # Test and smoke markets kept off the market list (one decimal id per line; # starts a comment). Still readable by id.
  [ -f "$DEVNET_DIR/venue-hidden-markets" ] && export VENUE_HIDDEN_MARKETS="$(sed 's/#.*//' "$DEVNET_DIR/venue-hidden-markets" | tr -s ' \n\t' ',')"
  export SCREENING_KEYPAIR_PATH="$DEVNET_KEYS/devnet-screening.json"
  ADMIN_TOKEN="$(cat "$DEVNET_DIR/admin-token")"
  export ADMIN_TOKEN
  export EVIDENCE_INTERNAL_TOKEN_FILE="$DEVNET_DIR/ai-internal-token"
  # Market standards (docs/solana/MARKET-STANDARDS.md): MARKET_STANDARDS=enforce checks each new market text with the
  # local resolver (run-resolver.sh, same token) before it is stored. Off here unless set; Railway enforces it.
  export MARKET_STANDARDS="${MARKET_STANDARDS:-off}" AI_RESOLVER_URL="${AI_RESOLVER_URL:-http://127.0.0.1:${RESOLVER_PORT:-18791}}"
  cd "$API"
  setsid nohup node --enable-source-maps --disable-warning=ExperimentalWarning dist/server.js >>"$DEVNET_DIR/api.log" 2>&1 </dev/null &
  echo $! >"$DEVNET_DIR/api.pid"
)
for _ in $(seq 1 60); do curl -sf "$DEVNET_API/v1/health" >/dev/null && break; sleep 1; done
curl -sf "$DEVNET_API/v1/health" >/dev/null || { echo "service did not start, see $DEVNET_DIR/api.log"; tail -20 "$DEVNET_DIR/api.log"; exit 1; }
echo "service up at $DEVNET_API (devnet, $DEVNET_SERVICE_RPC_NAME RPC, pid $(cat "$DEVNET_DIR/api.pid"))"
