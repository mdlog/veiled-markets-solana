#!/usr/bin/env bash
# Builds the veiled program (SBF), the veiled_venue program, and veiled's Anchor IDL.
#   out: $VEILED_B/deploy/veiled.so, $VEILED_B/deploy/veiled_venue.so, solana/idl/veiled.json, solana/idl/veiled.ts
# Needs: solana CLI (cargo-build-sbf, platform tools v1.52), anchor-cli 1.2.2 for the IDL (`--no-idl` to skip).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"
cd "$here/.."
mkdir -p "$VEILED_B/deploy" idl
cargo-build-sbf --manifest-path programs/veiled/Cargo.toml --sbf-out-dir "$VEILED_B/deploy"
sha256sum "$VEILED_B/deploy/veiled.so"
cargo-build-sbf --manifest-path programs/veiled_venue/Cargo.toml --sbf-out-dir "$VEILED_B/deploy"
sha256sum "$VEILED_B/deploy/veiled_venue.so"
if [ "${1:-}" != "--no-idl" ]; then
  anchor idl build -p veiled -o idl/veiled.json -t idl/veiled.ts
  anchor idl build -p veiled_venue -o idl/veiled_venue.json -t idl/veiled_venue.ts
  echo "IDL: solana/idl/veiled.json, solana/idl/veiled_venue.json"
fi
