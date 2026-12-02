#!/usr/bin/env bash
# Builds services/api and runs it against the harness localnet (after start-localnet.sh + setup-market.mjs), with
# the indexer and the relayer on. Throwaway relayer / screening keys are generated in $E2E_DIR (never in the repo);
# the relayer is funded from the localnet admin. Logs: $E2E_DIR/api.log.
set -euo pipefail
source "$(dirname "$0")/env.sh"
API="$REPO/services/api"
[ -f "$E2E_DIR/localnet.json" ] || { echo "run setup-market.mjs first"; exit 1; }
USDC=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$E2E_DIR/localnet.json','utf8')).usdcMint)")

(cd "$API" && node build.mjs >/dev/null 2>&1)
for k in relayer screening; do
  [ -f "$E2E_DIR/$k.json" ] || node --disable-warning=ExperimentalWarning "$API/dist/cli.js" keygen "$E2E_DIR/$k.json" >/dev/null
done
RELAYER=$(solana-keygen pubkey "$E2E_DIR/relayer.json")
# Operator token for the admin endpoints (pause, market listing): random, mode 600, read by veiled-flow; never printed.
[ -s "$E2E_DIR/admin-token" ] || (umask 077 && head -c 32 /dev/urandom | base64 | tr -d '/+=\n' >"$E2E_DIR/admin-token")
solana -u "$E2E_RPC" -k "$E2E_DIR/admin.json" transfer --allow-unfunded-recipient "$RELAYER" 10 >/dev/null

if [ -f "$E2E_DIR/api.pid" ]; then kill "$(cat "$E2E_DIR/api.pid")" 2>/dev/null || true; sleep 1; fi
rm -f "$E2E_DIR/api.db" "$E2E_DIR/api.db-wal" "$E2E_DIR/api.db-shm"
(
  export NODE_ENV=production LOG_LEVEL=info HOST=127.0.0.1 PORT="$E2E_API_PORT"
  export CLUSTER=localnet RPC_URL="$E2E_RPC" RPC_WS_URL="ws://127.0.0.1:$((E2E_RPC_PORT + 1))"
  export USDC_MINT="$USDC" DATABASE_URL="sqlite:$E2E_DIR/api.db" VEILED_PROGRAM_ID="$VEILED_PROGRAM_ID"
  export INDEXER_ENABLED=true INDEXER_POLL_SEC=2 INDEXER_FINALIZE_SEC=10 MARKETS_REFRESH_SEC=5
  export RELAYER_ENABLED=true RELAYER_KEYPAIR_PATH="$E2E_DIR/relayer.json" RELAYER_SOL_USD=0 RELAYER_ALERT_SOL=1
  export SCREENING_KEYPAIR_PATH="$E2E_DIR/screening.json" SCREEN_DENYLIST="${E2E_DENYLIST:-}"
  ADMIN_TOKEN="$(cat "$E2E_DIR/admin-token")"
  export ADMIN_TOKEN
  # A newer program build's IDL may be passed in (the service otherwise uses the SDK's copy).
  if [ -n "${VEILED_IDL_PATH:-}" ]; then export VEILED_IDL_PATH; fi
  cd "$API"
  nohup node --enable-source-maps --disable-warning=ExperimentalWarning dist/server.js >"$E2E_DIR/api.log" 2>&1 &
  echo $! >"$E2E_DIR/api.pid"
)
for _ in $(seq 1 30); do curl -sf "$E2E_API/v1/health" >/dev/null && break; sleep 1; done
curl -sf "$E2E_API/v1/health" >/dev/null || { echo "service did not start, see $E2E_DIR/api.log"; tail -20 "$E2E_DIR/api.log"; exit 1; }
echo "service up at $E2E_API (relayer $RELAYER)"
