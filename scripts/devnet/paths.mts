// Where the devnet scripts read keys and write their state, outside the repo: $VEILED_CACHE, default
// ~/.cache/veiled-solana (or $XDG_CACHE_HOME/veiled-solana), as scripts/devnet/env.sh sets it. Keys are read by path
// from $DEVNET_KEYS (mode 600) and never printed; state goes to $DEVNET_DIR. Each can be set on its own.
import { homedir } from 'node:os';
import { join } from 'node:path';

export const VEILED_CACHE = process.env.VEILED_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'veiled-solana');
export const DEVNET_KEYS = process.env.DEVNET_KEYS || join(VEILED_CACHE, 'keys');
export const DEVNET_DIR = process.env.DEVNET_DIR || join(VEILED_CACHE, 'c/devnet');
