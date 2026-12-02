#!/usr/bin/env bash
# Starts a solana-test-validator with the real pm-AMM, SPL Token (p-token, as on devnet/mainnet) and Metaplex
# binaries at their real addresses, plus B's Veiled program (upgradeable, upgrade authority = the e2e admin key, so
# `initialize` can check it) when solana/... built it. Ledger and keys live in $E2E_DIR. Idempotent: an already
# running harness validator is reused unless --reset is given.
set -euo pipefail
source "$(dirname "$0")/env.sh"
reset=0; [ "${1:-}" = "--reset" ] && reset=1

if solana -u "$E2E_RPC" cluster-version >/dev/null 2>&1 && [ $reset = 0 ]; then
  echo "localnet already running at $E2E_RPC"; exit 0
fi
if [ -f "$E2E_DIR/validator.pid" ]; then kill "$(cat "$E2E_DIR/validator.pid")" 2>/dev/null || true; sleep 1; fi

# Throwaway admin / payer key (never funded anywhere but this localnet).
[ -f "$E2E_DIR/admin.json" ] || solana-keygen new --no-bip39-passphrase --silent -o "$E2E_DIR/admin.json" >/dev/null
chmod 600 "$E2E_DIR/admin.json"
ADMIN=$(solana-keygen pubkey "$E2E_DIR/admin.json")

args=(
  --ledger "$E2E_DIR/ledger" --reset --quiet
  --rpc-port "$E2E_RPC_PORT" --faucet-port "$E2E_FAUCET_PORT" --bind-address 127.0.0.1
  --gossip-port "$E2E_GOSSIP_PORT" --dynamic-port-range "$E2E_DYNAMIC_PORTS"
  --mint "$ADMIN"
  --bpf-program GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y "$E2E_PROGRAMS/pm_amm.so"
  --bpf-program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA "$E2E_PROGRAMS/spl_token.so"
  --bpf-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s "$E2E_PROGRAMS/mpl_token_metadata.so"
)
if [ -f "$VEILED_SO" ]; then
  args+=(--upgradeable-program "$VEILED_PROGRAM_ID" "$VEILED_SO" "$ADMIN")
  echo "loading Veiled $VEILED_PROGRAM_ID from $VEILED_SO"
else
  echo "Veiled program not built ($VEILED_SO missing): markets/Radar/indexer-only harness"
fi

nohup solana-test-validator "${args[@]}" >"$E2E_DIR/validator.log" 2>&1 &
echo $! >"$E2E_DIR/validator.pid"
for _ in $(seq 1 60); do
  solana -u "$E2E_RPC" cluster-version >/dev/null 2>&1 && break
  sleep 1
done
solana -u "$E2E_RPC" cluster-version >/dev/null || { echo "validator did not start, see $E2E_DIR/validator.log"; exit 1; }
# Genesis programs are only invocable a few slots in ("Program is not deployed" before that): wait for slot 10.
for _ in $(seq 1 30); do
  [ "$(solana -u "$E2E_RPC" slot 2>/dev/null || echo 0)" -ge 10 ] && break
  sleep 1
done
echo "localnet up at $E2E_RPC (admin $ADMIN)"
