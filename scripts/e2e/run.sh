#!/usr/bin/env bash
# Full harness: localnet with real pm-AMM / p-token / Metaplex + B's Veiled build → a pm-AMM market with public
# trades → services/api against it → smoke checks of every read endpoint → the private flow end to end plus relayer
# refusals (veiled-flow.mjs, ~6 minutes: it waits for its own market to end). Leaves everything running;
# scripts/e2e/stop.sh stops it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"
"$here/start-localnet.sh" --reset
node "$here/setup-market.mjs"
"$here/run-service.sh"
node "$here/smoke.mjs"
node "$here/veiled-flow.mjs"
