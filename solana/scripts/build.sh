#!/usr/bin/env bash
# Builds the veiled program (SBF), the veiled_venue program, and veiled's Anchor IDL.
#   out: $VEILED_B/deploy/veiled.so, $VEILED_B/deploy/veiled_venue.so, solana/idl/veiled.json, solana/idl/veiled.ts
# Needs: solana CLI (cargo-build-sbf, platform tools v1.52), anchor-cli 1.2.2 for the IDL (`--no-idl` to skip).
# SBF_ARCH (default v3): devnet activated `disable_sbpf_v0_v1_v2_deployment` (B8JJXCy5…, slot 528,768,000, 2 Dec
# 2026), so the loader refuses to deploy v0/v1/v2 ELFs ("Detected sbpf_version required by the executable which
# are not enabled"); SBPFv3 is enabled there (5cC3foj7…, slot 461,808,000). Programs already deployed keep running.
# Deploy with `--skip-feature-verify`: CLI 3.1.14 does not know these feature ids. SBF_ARCH=v0 builds the old format.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"
cd "$here/.."
mkdir -p "$VEILED_B/deploy" idl
ARCH="${SBF_ARCH:-v3}"
# v3 needs a platform-tools release with the sbpfv3 sysroot (v1.52 has none): v1.58, installed once with
# `cargo-build-sbf --install-only --tools-version v1.58` (here into build-cache via a ~/.cache/solana/v1.58 symlink).
TOOLS="${SBF_TOOLS:-$([ "$ARCH" = v3 ] && echo v1.58 || echo v1.52)}"
cargo-build-sbf --tools-version "$TOOLS" --arch "$ARCH" --manifest-path programs/veiled/Cargo.toml --sbf-out-dir "$VEILED_B/deploy"
sha256sum "$VEILED_B/deploy/veiled.so"
cargo-build-sbf --tools-version "$TOOLS" --arch "$ARCH" --manifest-path programs/veiled_venue/Cargo.toml --sbf-out-dir "$VEILED_B/deploy"
sha256sum "$VEILED_B/deploy/veiled_venue.so"
if [ "${1:-}" != "--no-idl" ]; then
  anchor idl build -p veiled -o idl/veiled.json -t idl/veiled.ts
  anchor idl build -p veiled_venue -o idl/veiled_venue.json -t idl/veiled_venue.ts
  echo "IDL: solana/idl/veiled.json, solana/idl/veiled_venue.json"
fi
