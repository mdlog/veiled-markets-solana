#!/usr/bin/env bash
# Full harness: localnet with real pm-AMM / p-token / Metaplex (+ Veiled when built) → a pm-AMM market with public
# trades → services/api against it → smoke checks of every read endpoint → the private flow when its
# prerequisites exist (veiled-flow.mjs). Leaves everything running; scripts/e2e/stop.sh stops it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"
"$here/start-localnet.sh" --reset
node "$here/setup-market.mjs"
"$here/run-service.sh"
node "$here/smoke.mjs"
node "$here/veiled-flow.mjs"
