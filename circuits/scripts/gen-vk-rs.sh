#!/usr/bin/env bash
# gen-vk-rs.sh <verification_key.json> <zkey> <out.rs>: runs the Rust generator in vkgen/ (groth16-solana 0.3.1).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
vk="$(realpath "$1")"; zkey="$(realpath "$2")"; out="$(realpath -m "$3")"
VEILED_CACHE="${VEILED_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/veiled-solana}"
export CARGO_HOME="${CARGO_HOME:-$VEILED_CACHE/a/cargo-home}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$VEILED_CACHE/a/cargo-target}"
cargo run --quiet --release --manifest-path "$here/vkgen/Cargo.toml" --bin gen-vk-rs -- "$vk" "$zkey" "$out"
