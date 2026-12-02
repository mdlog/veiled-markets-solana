#!/usr/bin/env bash
# Builds spend_v2: R1CS + witness wasm, a DEV Groth16 proving key (one random phase-2 contribution, entropy
# discarded), the verifying key, the Rust vk for the program (groth16-solana 0.3.1 format) and build/MANIFEST.json.
#
# The DEV key is a single-contributor setup: fine for devnet and tests, not for real funds. The multi-party
# ceremony (circuits/ceremony/) produces the key that replaces build/spend_v2_final.zkey at the same path.
#
# Outputs (committed, consumed by the program, SDK, services and web):
#   build/spend_v2.wasm            witness generator
#   build/spend_v2_final.zkey      proving key (DEV until the ceremony finishes)
#   build/verification_key.json    snarkjs verifying key, with "veiled_setup": "single-contributor"
#   build/vk.rs                    groth16-solana Groth16Verifyingkey (12 public inputs) + SETUP_LEVEL
#   build/MANIFEST.json            sha256 of every artifact, constraint count, setup kind
# Intermediates (r1cs, sym, phase-2 initial key) stay in $CIRCUITS_CACHE.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
# Setup level (ARCHITECTURE §12): this script makes a "single-contributor" key; the ceremony makes "ceremony".
SETUP_LEVEL="single-contributor"
PTAU="$(bash scripts/ptau.sh 15)"
mkdir -p build "$CIRCUITS_CACHE"

# --O2: full linear simplification (13,777 constraints instead of 29,458 with the default --O1).
circom spend_v2.circom --O2 --r1cs --wasm --sym -l node_modules -o "$CIRCUITS_CACHE" >/dev/null
R1CS="$CIRCUITS_CACHE/spend_v2.r1cs"
cp "$CIRCUITS_CACHE/spend_v2_js/spend_v2.wasm" build/spend_v2.wasm

if [ "${SKIP_SETUP:-0}" != "1" ]; then
  npx snarkjs groth16 setup "$R1CS" "$PTAU" "$CIRCUITS_CACHE/spend_v2_0000.zkey" >/dev/null
  # One phase-2 contribution with 64 bytes of OS randomness that is never written anywhere.
  ENTROPY="$(head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  npx snarkjs zkey contribute "$CIRCUITS_CACHE/spend_v2_0000.zkey" build/spend_v2_final.zkey \
    --name="veiled-v2 DEV single-contributor key (not a ceremony)" -e="$ENTROPY" >/dev/null
  unset ENTROPY
  npx snarkjs zkey export verificationkey build/spend_v2_final.zkey build/verification_key.json >/dev/null
  node scripts/set-setup-level.mjs build/verification_key.json "$SETUP_LEVEL" >/dev/null
fi

bash scripts/gen-vk-rs.sh build/verification_key.json build/spend_v2_final.zkey build/vk.rs
# Verifies the zkey against the r1cs + ptau and records hashes and contributions.
node scripts/manifest.mjs "$R1CS" "$PTAU"
