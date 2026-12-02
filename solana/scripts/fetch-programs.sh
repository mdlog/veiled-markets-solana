#!/usr/bin/env bash
# Dumps the third-party programs the tests load (read-only RPC; nothing is sent) into $VEILED_B/programs.
# pm-AMM has the same program ID on devnet and mainnet; SPL Token on devnet/mainnet is p-token (pinocchio).
# The spike (spikes/pmamm-cpi/programs) holds a copy dumped on 2026-12-02; tests use it when this was not run.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"
out="$VEILED_B/programs"
mkdir -p "$out"
solana program dump -u devnet GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y "$out/pm_amm.so"
solana program dump -u devnet TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA "$out/spl_token.so"
solana program dump -u devnet metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s "$out/mpl_token_metadata.so"
sha256sum "$out"/*.so
