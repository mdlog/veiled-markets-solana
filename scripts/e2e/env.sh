# Shared settings for the services/api end-to-end harness. Source it; override any variable in your shell.
# Everything the harness writes (ledger, throwaway keys, SQLite db, logs) goes to $E2E_DIR, outside the repo.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export REPO
export VEILED_CACHE="${VEILED_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/veiled-solana}"
export E2E_DIR="${E2E_DIR:-$VEILED_CACHE/c/e2e}"
export E2E_RPC_PORT="${E2E_RPC_PORT:-18899}"          # websocket = port + 1
export E2E_FAUCET_PORT="${E2E_FAUCET_PORT:-19900}"
# Gossip and the dynamic range default to 8000 / 8000-10000; separate them so two harness instances can run at once.
export E2E_GOSSIP_PORT="${E2E_GOSSIP_PORT:-18000}"
export E2E_DYNAMIC_PORTS="${E2E_DYNAMIC_PORTS:-18001-18040}"
export E2E_RPC="http://127.0.0.1:${E2E_RPC_PORT}"
export E2E_API_PORT="${E2E_API_PORT:-18787}"
export E2E_API="http://127.0.0.1:${E2E_API_PORT}"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
# Third-party programs dumped from devnet: B's copy if fetched (solana/scripts/fetch-programs.sh), else the spike's.
VEILED_B="${VEILED_B:-$VEILED_CACHE/b}"
if [ -f "$VEILED_B/programs/pm_amm.so" ]; then export E2E_PROGRAMS="$VEILED_B/programs"; else export E2E_PROGRAMS="$REPO/spikes/pmamm-cpi/programs"; fi
# B's Veiled build, loaded when present (the program id is fixed: ARCHITECTURE §2).
export VEILED_SO="${VEILED_SO:-$VEILED_B/deploy/veiled.so}"
export VEILED_PROGRAM_ID="${VEILED_PROGRAM_ID:-DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i}"
mkdir -p "$E2E_DIR"
