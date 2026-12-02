#!/usr/bin/env bash
# Typechecks and tests packages/sdk/src/program (the program client) with solana/sdk-tests.
#   ./scripts/test-sdk.sh            unit tests (no network)
#   VEILED_RPC=http://127.0.0.1:8899 ./scripts/test-sdk.sh   + localnet checks (scripts/e2e/start-localnet.sh)
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
sdk="$here/../packages/sdk"
[ -e "$here/sdk-tests/node_modules" ] || ln -s ../../packages/sdk/node_modules "$here/sdk-tests/node_modules"
cd "$here/sdk-tests"
"$sdk/node_modules/.bin/tsc" -p tsconfig.json
"$sdk/node_modules/.bin/vitest" run "$@"
