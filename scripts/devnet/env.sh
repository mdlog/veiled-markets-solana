# Shared settings for the devnet deployment scripts (bootstrap.mts, run-service.sh, smoke.mts). Source it; override any
# variable in your shell. Keys are read by path from $DEVNET_KEYS (mode 600, outside the repo) and never printed;
# everything the scripts write (service DB, logs, state, admin token) goes to $DEVNET_DIR, outside the repo. Both sit
# under $VEILED_CACHE (default ~/.cache/veiled-solana; make it a symlink to put everything on another drive).
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export REPO
export VEILED_CACHE="${VEILED_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/veiled-solana}"
export DEVNET_KEYS="${DEVNET_KEYS:-$VEILED_CACHE/keys}"
export DEVNET_DIR="${DEVNET_DIR:-$VEILED_CACHE/c/devnet}"
# HELIUS_RPC_URL (it carries an API key: never echo it) replaces the rate-limited public endpoint when set.
export DEVNET_RPC="${HELIUS_RPC_URL:-https://api.devnet.solana.com}"
if [ -n "${HELIUS_RPC_URL:-}" ]; then export DEVNET_RPC_NAME=helius; else export DEVNET_RPC_NAME=public; fi
# The service alone (indexer, relayer, venue reads: the heavy, shared-IP traffic) uses Helius when
# $DEVNET_KEYS/helius.env (mode 600) holds HELIUS_API_KEY; the keeper and the scripts keep $DEVNET_RPC, which keeps the
# free plan's monthly credits for the service. The URL carries the key: never echo it.
if [ -z "${DEVNET_SERVICE_RPC:-}" ] && [ -z "${HELIUS_RPC_URL:-}" ] && [ -s "$DEVNET_KEYS/helius.env" ]; then
  DEVNET_SERVICE_RPC="https://devnet.helius-rpc.com/?api-key=$(. "$DEVNET_KEYS/helius.env" && printf %s "$HELIUS_API_KEY")"
  DEVNET_SERVICE_RPC_NAME=helius
fi
export DEVNET_SERVICE_RPC="${DEVNET_SERVICE_RPC:-$DEVNET_RPC}"
export DEVNET_SERVICE_RPC_NAME="${DEVNET_SERVICE_RPC_NAME:-$DEVNET_RPC_NAME}"
export DEVNET_API_PORT="${DEVNET_API_PORT:-18790}"
# Since the move to Railway (deploy/railway) the API runs there: export DEVNET_API=https://veiledmarkets.xyz first.
export DEVNET_API="${DEVNET_API:-http://127.0.0.1:${DEVNET_API_PORT}}"
export VEILED_PROGRAM_ID="${VEILED_PROGRAM_ID:-DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i}"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
mkdir -p "$DEVNET_DIR" && chmod 700 "$DEVNET_DIR"
