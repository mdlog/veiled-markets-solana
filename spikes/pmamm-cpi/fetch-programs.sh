#!/usr/bin/env bash
# Dumps the third-party programs the harness loads (read-only RPC; nothing is sent). Output: programs/*.so
# pm-AMM: same program ID on devnet and mainnet; on 2026-12-02 both ELFs were identical after trimming padding
# (sha256 of the trimmed ELF dab7aee15bab8578...). SPL Token on devnet/mainnet is p-token (pinocchio).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p programs
solana program dump -u devnet GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y programs/pm_amm.so
solana program dump -u devnet TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA programs/spl_token.so
solana program dump -u devnet metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s programs/mpl_token_metadata.so
sha256sum programs/*.so
