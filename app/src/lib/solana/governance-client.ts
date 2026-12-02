// The fee and limit settings the market pages read, in the shape they expect.
//
// NEAR-origin: getMarketGovernanceConfig of src/lib/aleo-client.ts (it read governance_values on NEAR). On Solana the
// program's Config holds them; /v1/config serves the fee bounds and caps. The venue's trading fees (protocol,
// creator, LP) belong to the venue release: they read 0 until it is live.

import { readConfig } from './api';
import type { MarketGovernanceConfig } from '../aleo-client-types';
import { VEILED_PROGRAM } from './config';

export type { MarketGovernanceConfig };

/** The one Veiled program on Solana (the token argument kept for the NEAR-era call shape). */
export const getProgramIdForToken = (_tokenType?: string): string => VEILED_PROGRAM;

export const DEFAULT_MARKET_GOVERNANCE_CONFIG: MarketGovernanceConfig = {
  protocolFeeBps: 0n,
  creatorFeeBps: 0n,
  lpFeeBps: 0n,
  minTradeAmount: 0n,
  minLiquidity: 0n,
  pauseState: false,
};

/** The settings a trade is checked against, from the program's config. */
export async function getMarketGovernanceConfig(_programId?: string): Promise<MarketGovernanceConfig> {
  try {
    const cfg = await readConfig();
    return { ...DEFAULT_MARKET_GOVERNANCE_CONFIG, pauseState: cfg.depositsPaused, minTradeAmount: 1n };
  } catch {
    return DEFAULT_MARKET_GOVERNANCE_CONFIG;
  }
}
