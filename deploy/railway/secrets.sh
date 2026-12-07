#!/usr/bin/env bash
# Copies the devnet deployment's secrets from this machine into the Railway services' variables, through stdin, so no
# value reaches a command line, a log or the terminal. Run it yourself (the operator); it prints only names.
#
#   bash deploy/railway/secrets.sh <railway project id>
#   bash deploy/railway/secrets.sh <railway project id> team-voters   # only the team voters' keys (keeper)
#   bash deploy/railway/secrets.sh <railway project id> pot-opener    # only the venue admin's key (keeper)
#
# pot-opener puts $DEVNET_KEYS/devnet-deployer.json on the keeper as POT_OPENER_KEYPAIR_JSON so that the hosted keeper
# opens evidence pots (services/keeper/src/pot-opener.ts). That key is the venue admin and the upgrade authority of both
# programs: devnet only, by the operator's choice (7 Dec 2026). It is never set by the full run below. Mainnet gives
# the pot opener its own role instead.
#
# Reads (never prints): $DEVNET_KEYS/{helius.env,devnet-relayer.json,devnet-screening.json,devnet-keeper.json,
# devnet-ai-judge.json,devnet-voter-{1,2,3}.json,market-ai.key,market-ai.env}, $DEVNET_DIR/{admin-token,ai-internal-token}, and the PYTH_API_KEY
# line of $PYTH_ENV_FILE (default: $DEVNET_KEYS/pyth.env, else the NEAR backend's .env).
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

# keeper: the venue admin's key for the pot opener, only when asked for by name.
if [ "${2:-}" = "pot-opener" ]; then
  set_from keeper POT_OPENER_KEYPAIR_JSON "$DEVNET_KEYS/devnet-deployer.json"
  echo "done: deploy the keeper to use it"
  exit 0
fi
# keeper: the team voters' keys (team-voter.ts). With "team-voters" only these are set.
for i in 1 2 3; do set_from keeper "TEAM_VOTER_${i}_KEYPAIR_JSON" "$DEVNET_KEYS/devnet-voter-$i.json"; done
if [ "${2:-}" = "team-voters" ]; then echo "done: deploy the keeper to use them"; exit 0; fi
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

# api: the Pyth Hermes key (the live turbo price), from the PYTH_API_KEY line of an env file.
pyth_env="${PYTH_ENV_FILE:-}"
if [ -z "$pyth_env" ]; then
  for f in "$DEVNET_KEYS/pyth.env" "$HOME/Project-MDlabs/veiled-markets-near/backend/.env"; do
    if [ -s "$f" ]; then pyth_env="$f"; break; fi
  done
fi
if [ -n "$pyth_env" ] && grep -q '^PYTH_API_KEY=.' "$pyth_env"; then
  grep -m1 '^PYTH_API_KEY=' "$pyth_env" | cut -d= -f2- | tr -d "\"'\r\n" | set_value api PYTH_API_KEY
else
  echo "skip PYTH_API_KEY on api: no PYTH_API_KEY line found (the Turbo chart then shows the on-chain price only)"
fi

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
