#!/usr/bin/env bash
# Copies the devnet deployment's secrets from this machine into the Railway services' variables, through stdin, so no
# value reaches a command line, a log or the terminal. Run it yourself (the operator); it prints only names.
#
#   bash deploy/railway/secrets.sh <railway project id>
#
# Reads (never prints): $DEVNET_KEYS/{helius.env,devnet-relayer.json,devnet-screening.json,devnet-keeper.json,
# devnet-ai-judge.json,market-ai.key,market-ai.env} and $DEVNET_DIR/{admin-token,ai-internal-token}.
# Sets nothing it cannot read; reruns overwrite. Variables are set with --skip-deploys: deploy afterwards.
set -euo pipefail
P="${1:?usage: secrets.sh <railway project id>}"
here="$(cd "$(dirname "$0")/../.." && pwd)"
source "$here/scripts/devnet/env.sh" >/dev/null
RW="${RAILWAY_BIN:-$(command -v railway || echo "$HOME/.nvm/versions/node/v22.10.0/bin/railway")}"

set_from() { # set_from SERVICE NAME FILE
  [ -s "$3" ] || { echo "skip $2 on $1: $(basename "$3") not found"; return 0; }
  "$RW" variables -p "$P" -e production -s "$1" --skip-deploys --set-from-stdin "$2" <"$3" >/dev/null
  echo "set $2 on $1"
}
set_value() { # set_value SERVICE NAME (value on stdin)
  "$RW" variables -p "$P" -e production -s "$1" --skip-deploys --set-from-stdin "$2" >/dev/null
  echo "set $2 on $1"
}

# api: Helius RPC (the URL carries the key), relayer and screening keys, admin token, AI internal token.
if [ -s "$DEVNET_KEYS/helius.env" ]; then
  (. "$DEVNET_KEYS/helius.env" && printf 'https://devnet.helius-rpc.com/?api-key=%s' "$HELIUS_API_KEY") | set_value api RPC_URL
else
  echo "skip RPC_URL on api: helius.env not found (the api then needs RPC_URL set by hand)"
fi
set_from api RELAYER_KEYPAIR_JSON "$DEVNET_KEYS/devnet-relayer.json"
set_from api SCREENING_KEYPAIR_JSON "$DEVNET_KEYS/devnet-screening.json"
set_from api ADMIN_TOKEN "$DEVNET_DIR/admin-token"
for s in api resolver keeper; do set_from "$s" AI_INTERNAL_TOKEN "$DEVNET_DIR/ai-internal-token"; done

# resolver: the model key, and the two settings of market-ai.env (base URL and model; no secret in that file).
if [ -s "$DEVNET_KEYS/market-ai.key" ]; then
  tr -d '\n' <"$DEVNET_KEYS/market-ai.key" | set_value resolver MARKET_AI_API_KEY
else
  echo "skip MARKET_AI_API_KEY on resolver: market-ai.key not found (AI drafting and judging then answer 503)"
fi
if [ -f "$DEVNET_KEYS/market-ai.env" ]; then
  while IFS='=' read -r k v; do
    case "$k" in MARKET_AI_BASE_URL|MARKET_AI_MODEL) printf '%s' "$v" | set_value resolver "$k" ;; esac
  done <"$DEVNET_KEYS/market-ai.env"
fi

# keeper: its own key and the AI judge's.
set_from keeper KEEPER_KEYPAIR_JSON "$DEVNET_KEYS/devnet-keeper.json"
set_from keeper AI_JUDGE_KEYPAIR_JSON "$DEVNET_KEYS/devnet-ai-judge.json"
echo "done: deploy the services to use them"
