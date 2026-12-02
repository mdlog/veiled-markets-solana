# Sourced by the build and ceremony scripts. Heavy intermediates (r1cs, sym, initial zkey, ptau) live outside the
# repo because /home is nearly full; override CIRCUITS_CACHE to put them elsewhere.
export CIRCUITS_CACHE="${CIRCUITS_CACHE:-/media/mdlog/mdlog/build-cache/veiled-solana/a/circuits-build}"
export PTAU_DIR="${PTAU_DIR:-/media/mdlog/mdlog/build-cache/veiled-solana/a/ptau}"
export npm_config_cache="${npm_config_cache:-/media/mdlog/mdlog/build-cache/veiled-solana/a/npm-cache}"
