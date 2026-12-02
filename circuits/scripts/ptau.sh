#!/usr/bin/env bash
# Downloads the PSE Perpetual Powers of Tau file (phase 1, 80 contributions, final beacon) for 2^POWER constraints
# and checks it against the pinned SHA-256. Same source as v1 (near/circuits/scripts/build.sh).
#   https://github.com/privacy-scaling-explorations/perpetualpowersoftau
# Usage: scripts/ptau.sh [POWER]   (default 15; prints the path of the verified file)
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
POWER="${1:-15}"
FILE="ppot_0080_${POWER}.ptau"
URL="https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/${FILE}"
# SHA-256 of the files served at URL (measured 2026-12-02; the 2^15 file matches the copy v1 was built with).
# Other sizes are not pinned: verify them with `npx snarkjs powersoftau verify` before adding a line.
declare -A SHA256=(
  [15]="4a8eb5a754ed4710d6ad603c2e1a89c72325a448e4474f8694d2c71c7c272f3d"
)
want="${SHA256[$POWER]:-}"
mkdir -p "$PTAU_DIR"
dest="$PTAU_DIR/$FILE"
if [ ! -f "$dest" ]; then
  echo "downloading $URL" >&2
  curl -fL --retry 3 -o "$dest.part" "$URL"
  mv "$dest.part" "$dest"
fi
got="$(sha256sum "$dest" | cut -d' ' -f1)"
if [ -z "$want" ]; then
  echo "no pinned SHA-256 for 2^$POWER; got $got. Verify it (npx snarkjs powersoftau verify $dest) and pin it here." >&2
  exit 1
fi
if [ "$got" != "$want" ]; then
  echo "SHA-256 mismatch for $dest: got $got, want $want" >&2
  exit 1
fi
echo "$dest"
