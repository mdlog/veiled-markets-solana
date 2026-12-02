#!/usr/bin/env bash
# Runs the LiteSVM test suite (solana/tests) against the built program.
#   ./scripts/test.sh                 all tests
#   ./scripts/test.sh --test transact one file; extra args go to `cargo test`
# Needs: node >= 22 (A's prover, circuits/scripts/prove-cli.mjs; run `npm ci` in circuits/ once) and Rust 1.98.1
# (LiteSVM 0.18 / Agave 4.3). The toolchain is installed under $VEILED_B/rustup on first use, so ~/.rustup is untouched.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"
root="$(cd "$here/../.." && pwd)"
export RUSTUP_HOME="${VEILED_RUSTUP_HOME:-$VEILED_B/rustup}"
toolchain=1.98.1
rustup toolchain list | grep -q "^$toolchain" || rustup toolchain install "$toolchain" --profile minimal
export VEILED_SO="${VEILED_SO:-$VEILED_B/deploy/veiled.so}"
export VENUE_SO="${VENUE_SO:-$VEILED_B/deploy/veiled_venue.so}"
if [ ! -f "$VEILED_SO" ] || [ ! -f "$VENUE_SO" ]; then "$here/build.sh" --no-idl; fi
if [ -z "${VEILED_PROGRAMS_DIR:-}" ]; then
  if [ -f "$VEILED_B/programs/pm_amm.so" ]; then export VEILED_PROGRAMS_DIR="$VEILED_B/programs";
  else export VEILED_PROGRAMS_DIR="$root/spikes/pmamm-cpi/programs"; fi
fi
cd "$here/../tests"
cargo "+$toolchain" test --release "$@" -- --nocapture
