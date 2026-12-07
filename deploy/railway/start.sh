#!/bin/sh
# Entry point of the Railway images (deploy/railway/README.md): turns the secrets Railway passes as variables into the
# files the services read by path (mode 600, in a private tmp dir), seeds the API's SQLite database once from the
# snapshot baked into a cutover image, and starts the service named by $1 (api, resolver, keeper or web).
#
# Secret variables (set with deploy/railway/secrets.sh, never printed):
#   AI_INTERNAL_TOKEN        api, resolver, keeper: the token of the AI judge's internal routes
#   RELAYER_KEYPAIR_JSON     api: the relayer's keypair (Solana CLI JSON)
#   SCREENING_KEYPAIR_JSON   api: the screening attestation key
#   KEEPER_KEYPAIR_JSON      keeper: the turbo keeper's key
#   AI_JUDGE_KEYPAIR_JSON    keeper: the AI judge and voter's key
#   TEAM_VOTER_{1,2,3}_KEYPAIR_JSON  keeper: the team voters' keys (team-voter.ts; absent = no team voting)
#   POT_OPENER_KEYPAIR_JSON  keeper: the venue admin's key for the evidence pot opener (pot-opener.ts; devnet only,
#                            since it is also the upgrade authority; absent = no pot opener)
# and, read directly by the services: RPC_URL (api), ADMIN_TOKEN (api), MARKET_AI_API_KEY (resolver).
# Defaults set here when the variable is absent: api RELAYER_SOL_USD=pyth (relay fees at Pyth's SOL/USD),
# MARKET_STANDARDS=enforce and AI_RESOLVER_URL=http://resolver.railway.internal:8081 (new market texts are checked
# against the market standards by the resolver, with AI_INTERNAL_TOKEN; docs/solana/MARKET-STANDARDS.md).
set -eu
svc="${1:?usage: start.sh api|resolver|keeper|web}"
S="$(mktemp -d /tmp/veiled-secrets.XXXXXX)"
chmod 700 "$S"
umask 077

put() { # put VAR FILE: write $VAR to FILE when set, then drop it from the environment
  eval "v=\${$1:-}"
  if [ -n "$v" ]; then printf '%s' "$v" >"$S/$2"; fi
  unset "$1"
  v=''
}

case "$svc" in
  api)
    put AI_INTERNAL_TOKEN ai-internal-token
    put RELAYER_KEYPAIR_JSON relayer.json
    put SCREENING_KEYPAIR_JSON screening.json
    [ -s "$S/ai-internal-token" ] && export EVIDENCE_INTERNAL_TOKEN_FILE="$S/ai-internal-token"
    [ -s "$S/relayer.json" ] && export RELAYER_KEYPAIR_PATH="$S/relayer.json"
    [ -s "$S/screening.json" ] && export SCREENING_KEYPAIR_PATH="$S/screening.json"
    data="${DATA_DIR:-/data}"
    mkdir -p "$data"
    # A cutover image carries seed/api.db and seed/id. It replaces the volume's database once per seed id; the
    # database it replaces is kept beside it. Images built without a seed never touch the volume.
    if [ -s /app/seed/api.db ] && [ -s /app/seed/id ]; then
      id="$(cat /app/seed/id)"
      if [ "$(cat "$data/.seed-id" 2>/dev/null || true)" != "$id" ]; then
        if [ -f "$data/api.db" ]; then
          for f in api.db api.db-wal api.db-shm; do [ -f "$data/$f" ] && mv "$data/$f" "$data/$f.before-$id"; done
        fi
        cp /app/seed/api.db "$data/api.db"
        printf '%s' "$id" >"$data/.seed-id"
        echo "seeded $data/api.db from snapshot $id"
      fi
    fi
    export DATABASE_URL="${DATABASE_URL:-sqlite:$data/api.db}"
    # Relay fees priced at Pyth's SOL/USD now, as scripts/devnet/run-service.sh does. A RELAYER_SOL_USD variable on the
    # service wins (a number fixes the price, 0 charges only the floors).
    export RELAYER_SOL_USD="${RELAYER_SOL_USD:-pyth}"
    # Market standards: a new market's text is checked by the resolver before it is stored, and the relayer creates only
    # markets whose text passed. A variable on the service wins (MARKET_STANDARDS=off turns both off).
    export MARKET_STANDARDS="${MARKET_STANDARDS:-enforce}"
    export AI_RESOLVER_URL="${AI_RESOLVER_URL:-http://resolver.railway.internal:8081}"
    export VK_PATH="${VK_PATH:-/app/vk/verification_key.json}"
    cd /app && exec node --enable-source-maps --disable-warning=ExperimentalWarning dist/server.js
    ;;
  resolver)
    put AI_INTERNAL_TOKEN ai-internal-token
    [ -s "$S/ai-internal-token" ] && export AI_INTERNAL_TOKEN_FILE="$S/ai-internal-token"
    cd /app && exec node --enable-source-maps --disable-warning=ExperimentalWarning dist/server.js
    ;;
  keeper)
    put AI_INTERNAL_TOKEN ai-internal-token
    put KEEPER_KEYPAIR_JSON keeper.json
    put AI_JUDGE_KEYPAIR_JSON ai-judge.json
    [ -s "$S/ai-internal-token" ] && export AI_INTERNAL_TOKEN_FILE="$S/ai-internal-token"
    [ -s "$S/keeper.json" ] && export KEEPER_KEYPAIR_PATH="$S/keeper.json"
    [ -s "$S/ai-judge.json" ] && export AI_JUDGE_KEYPAIR="$S/ai-judge.json"
    team=''
    for i in 1 2 3; do
      put "TEAM_VOTER_${i}_KEYPAIR_JSON" "team-voter-$i.json"
      [ -s "$S/team-voter-$i.json" ] && team="${team:+$team,}$S/team-voter-$i.json"
    done
    [ -n "$team" ] && export TEAM_VOTER_KEYPAIRS="$team"
    put POT_OPENER_KEYPAIR_JSON pot-opener.json
    [ -s "$S/pot-opener.json" ] && export POT_OPENER_KEYPAIR="$S/pot-opener.json"
    cd /app && exec node --enable-source-maps --disable-warning=ExperimentalWarning dist/main.js
    ;;
  web)
    cd /app && exec node serve-web.mjs
    ;;
  *)
    echo "unknown service: $svc" >&2
    exit 2
    ;;
esac
