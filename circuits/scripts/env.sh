# Sourced by the build and ceremony scripts. Heavy intermediates (r1cs, sym, initial zkey, ptau) live outside the
# repo, under $VEILED_CACHE (default ~/.cache/veiled-solana; a symlink can put it on another drive); override
# CIRCUITS_CACHE to put them elsewhere.
export VEILED_CACHE="${VEILED_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/veiled-solana}"
export CIRCUITS_CACHE="${CIRCUITS_CACHE:-$VEILED_CACHE/a/circuits-build}"
export PTAU_DIR="${PTAU_DIR:-$VEILED_CACHE/a/ptau}"
export npm_config_cache="${npm_config_cache:-$VEILED_CACHE/a/npm-cache}"
