# Shared settings for the devnet deployment scripts (bootstrap.mts, run-service.sh, smoke.mts). Source it; override any
# variable in your shell. Keys are read by path from $DEVNET_KEYS (mode 600, outside the repo) and never printed;
# everything the scripts write (service DB, logs, state, admin token) goes to $DEVNET_DIR, outside the repo.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export REPO
export DEVNET_KEYS="${DEVNET_KEYS:-/media/mdlog/mdlog/build-cache/veiled-solana/keys}"
export DEVNET_DIR="${DEVNET_DIR:-/media/mdlog/mdlog/build-cache/veiled-solana/c/devnet}"
# HELIUS_RPC_URL (it carries an API key: never echo it) replaces the rate-limited public endpoint when set.
export DEVNET_RPC="${HELIUS_RPC_URL:-https://api.devnet.solana.com}"
if [ -n "${HELIUS_RPC_URL:-}" ]; then export DEVNET_RPC_NAME=helius; else export DEVNET_RPC_NAME=public; fi
export DEVNET_API_PORT="${DEVNET_API_PORT:-18790}"
export DEVNET_API="http://127.0.0.1:${DEVNET_API_PORT}"
export VEILED_PROGRAM_ID="${VEILED_PROGRAM_ID:-DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i}"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
mkdir -p "$DEVNET_DIR" && chmod 700 "$DEVNET_DIR"
