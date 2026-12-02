#!/usr/bin/env bash
# Builds veiled-ceremony-kit.tgz for contributors: ceremony/ceremony.mjs + pinned package.json/lock + CONTRIBUTE.md.
# The coordinator sends it with transcript.json and the latest zkey. Usage: ceremony/make-kit.sh [outdir]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="${1:-$here/../../../veiled-ceremony-kit-out}"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
k="$tmp/veiled-ceremony-kit"
mkdir -p "$k/ceremony"
cp "$here/ceremony.mjs" "$k/ceremony/"
cp "$here/kit/package.json" "$here/kit/package-lock.json" "$here/kit/CONTRIBUTE.md" "$k/"
mkdir -p "$out"
tar -C "$tmp" -czf "$out/veiled-ceremony-kit.tgz" veiled-ceremony-kit
sha256sum "$out/veiled-ceremony-kit.tgz"
