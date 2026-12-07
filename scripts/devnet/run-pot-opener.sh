#!/usr/bin/env bash
# Builds services/keeper and runs its evidence pot opener (src/pot-opener.ts) against devnet in the foreground: every
# POT_EVERY_S (600) it opens a pot, with the devnet terms (stake 5, subsidy 50 mUSDC, cutoff = the market's close, the
# AI judge, an equal opening forecast), on each listed venue market that passed the market standards, still trades with
# POT_MIN_WINDOW_H (6) hours or more left, and has no pot yet.
#
# `open_evidence_pot` is the venue admin's, and on devnet the admin key is also the program's upgrade authority. The
# hosted keeper runs the same opener when POT_OPENER_KEYPAIR_JSON is set on Railway (deploy/railway/secrets.sh
# <project> pot-opener); this script is for running it here instead. Run one or the other. The key is read by path and never
# printed: POT_OPENER_KEYPAIR, default $DEVNET_KEYS/devnet-deployer.json. It pays each pot's subsidy from its mUSDC and
# the rent from its SOL; at most POT_PER_ROUND (3) pots a round and POT_PER_DAY (10) a day, none below
# POT_RESERVE_USDC (0) mUSDC or POT_MIN_SOL (0.02) SOL.
# Pass-through: KEEPER_DRY_RUN=1 (simulate each open once, send nothing), POT_STAKE_USDC, POT_SUBSIDY_USDC, POT_JUDGE,
# POT_EVERY_S, VEILED_API_URL (default https://veiledmarkets.xyz), VENUE_PROGRAM_ID, LOG_LEVEL. The RPC is $DEVNET_RPC.
# Logs are JSON lines on stdout (journald under scripts/devnet/veiled-pot-opener.service).
set -euo pipefail
source "$(dirname "$0")/env.sh"
SVC="$REPO/services/keeper"
KEY="${POT_OPENER_KEYPAIR:-$DEVNET_KEYS/devnet-deployer.json}"
if [ "${KEEPER_DRY_RUN:-0}" != "1" ] && [ ! -s "$KEY" ]; then
  echo "missing $KEY: the venue admin key (or run with KEEPER_DRY_RUN=1)" >&2
  exit 1
fi
[ -d "$SVC/node_modules" ] || (cd "$SVC" && npm ci --no-audit --no-fund >/dev/null)
(cd "$SVC" && node build.mjs >/dev/null 2>&1)
export NODE_ENV=production RPC_URL="$DEVNET_RPC" KEEPER_DRY_RUN="${KEEPER_DRY_RUN:-0}"
if [ -s "$KEY" ]; then export POT_OPENER_KEYPAIR="$KEY"; else unset POT_OPENER_KEYPAIR; fi
cd "$SVC"
exec node --enable-source-maps --disable-warning=ExperimentalWarning dist/pot-opener.js
