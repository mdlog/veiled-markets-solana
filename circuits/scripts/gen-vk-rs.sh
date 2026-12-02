#!/usr/bin/env bash
# gen-vk-rs.sh <verification_key.json> <zkey> <out.rs>: runs the Rust generator in vkgen/ (groth16-solana 0.3.1).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
vk="$(realpath "$1")"; zkey="$(realpath "$2")"; out="$(realpath -m "$3")"
export CARGO_HOME="${CARGO_HOME:-/media/mdlog/mdlog/build-cache/veiled-solana/a/cargo-home}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/media/mdlog/mdlog/build-cache/veiled-solana/a/cargo-target}"
cargo run --quiet --release --manifest-path "$here/vkgen/Cargo.toml" --bin gen-vk-rs -- "$vk" "$zkey" "$out"
