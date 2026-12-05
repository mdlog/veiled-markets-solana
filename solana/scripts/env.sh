# Source before building or testing. Build output and caches live on the external drive (/home is nearly full).
# Override VEILED_B in your shell to put them elsewhere.
export VEILED_B="${VEILED_B:-/media/mdlog/mdlog/build-cache/veiled-solana/b}"
export CARGO_HOME="${CARGO_HOME_VEILED:-$VEILED_B/cargo-home}"
# VEILED_TARGET / VEILED_DEPLOY give a parallel worktree its own build dir and .so output.
export CARGO_TARGET_DIR="${VEILED_TARGET:-$VEILED_B/target}"
export VEILED_DEPLOY="${VEILED_DEPLOY:-$VEILED_B/deploy}"
export npm_config_cache="$VEILED_B/npm-cache"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
# Anchor CLI 1.2.2 installed under VEILED_B (kept apart from any other anchor on PATH).
if [ -x "$VEILED_B/anchor-1.2.2/bin/anchor" ]; then export PATH="$VEILED_B/anchor-1.2.2/bin:$PATH"; fi
