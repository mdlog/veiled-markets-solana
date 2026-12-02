// pm-AMM constants (ARCHITECTURE.md §2). The program ID is the same on devnet and mainnet; only the collateral differs.

export const PM_AMM_PROGRAM_ID = 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y';

/** Owner of every `dao_usdc` token account (receives 50% of the 2% swap fee). */
export const PM_AMM_DAO = '4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph';

/** Collateral mints pm-AMM uses per cluster (6 decimals). Localnet markets use whatever mint the harness creates. */
export const PM_AMM_USDC: Readonly<Record<'devnet' | 'mainnet', string>> = {
  devnet: '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ', // mUSDC (mock)
  mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // Circle USDC
};

export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ASSOCIATED_TOKEN_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const METAPLEX_PROGRAM_ID = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';

/** 2% on the USDC leg of every USDC<->YES/NO swap (split 50/50 DAO/creator); YES<->NO is free. */
export const SWAP_FEE_BPS = 200;

/** Account discriminator of `Market` (sha256("account:Market")[0..8]). */
export const MARKET_DISCRIMINATOR = Uint8Array.from([219, 190, 213, 55, 0, 227, 198, 154]);

/** Size of a current-layout `Market` account (older layouts exist on devnet and are skipped). */
export const MARKET_ACCOUNT_SIZE = 443;

/**
 * Byte offsets of the Borsh `Market` layout (IDL of @pm-amm/sdk 0.2.0 == spikes/pmamm-cpi/program/idls/pm_amm.json).
 * Fixed-point numbers: l_zero / reserve_* are I80F48 stored in a u128 (48 fractional bits).
 */
export const MARKET_OFFSETS = {
  authority: 8,
  marketId: 40,
  collateralMint: 48,
  yesMint: 80,
  noMint: 112,
  vault: 144,
  startTs: 176,
  endTs: 184,
  lZero: 192,
  reserveYes: 208,
  reserveNo: 224,
  lastAccrualTs: 240,
  cumYesPerShare: 248,
  cumNoPerShare: 264,
  totalYesDistributed: 280,
  totalNoDistributed: 288,
  totalLpShares: 296,
  resolved: 312,
  winningSide: 313,
  bump: 314,
  name: 315,
  initialPriceBps: 379,
  group: 381,
  unclaimedExcessYes: 413,
  unclaimedExcessNo: 421,
  end: 429,
} as const;

/** PDA seeds (pm-AMM IDL). */
export const PM_AMM_SEEDS = {
  market: 'market',
  yesMint: 'yes_mint',
  noMint: 'no_mint',
  vault: 'vault',
  lp: 'lp',
} as const;

/** Instruction discriminators we decode when indexing swaps (sha256("global:<name>")[0..8]). */
export const PM_AMM_IX = {
  swap: Uint8Array.from([248, 198, 158, 145, 225, 117, 135, 200]),
  claimWinnings: Uint8Array.from([161, 215, 24, 59, 14, 236, 242, 221]),
  resolveMarket: Uint8Array.from([155, 23, 80, 173, 46, 74, 23, 239]),
  initializeMarket: Uint8Array.from([35, 35, 189, 193, 155, 48, 170, 203]),
} as const;

/** `SwapDirection` enum order in the IDL. */
export const SWAP_DIRECTIONS = ['usdcToYes', 'usdcToNo', 'yesToUsdc', 'noToUsdc', 'yesToNo', 'noToYes'] as const;
export type SwapDirection = (typeof SWAP_DIRECTIONS)[number];

/** Side encoding shared with Veiled (§3 sub, §5.3 side) and pm-AMM `winning_side`: 1 = YES, 2 = NO. */
export const YES = 1;
export const NO = 2;
export type SideCode = typeof YES | typeof NO;
