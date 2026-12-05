// The fee and limit settings the market pages read, in the shape they expect.
//
// NEAR-origin: getMarketGovernanceConfig of src/lib/aleo-client.ts (it read governance_values on NEAR). On Solana the
// program's Config holds them; /v1/config serves the fee bounds and caps. The venue's trading fees (protocol,
// creator, LP) belong to the venue release: they read 0 until it is live.

import { readConfig } from './api';
import type { MarketGovernanceConfig } from '../aleo-client-types';
import { FEATURES, VEILED_PROGRAM } from './config';
import { readRelayerFees, relayFeeFor } from './relayer-fees';

export type { MarketGovernanceConfig };

/** The one Veiled program on Solana (the token argument kept for the NEAR-era call shape). */
export const getProgramIdForToken = (_tokenType?: string): string => VEILED_PROGRAM;

/**
 * The least liquidity a form may ask for: the venue's minimum plus the relayer's LP_ADD fee (its fee floor when the
 * relayer has no fee table). The relayer takes its fee from the amount first and the venue checks what reaches the
 * pool (below_min_liquidity otherwise).
 */
export const formMinLiquidity = (venueMin: bigint, relayerMinFee: number): bigint => venueMin + BigInt(Math.max(0, relayerMinFee));

export const DEFAULT_MARKET_GOVERNANCE_CONFIG: MarketGovernanceConfig = {
  protocolFeeBps: 0n,
  creatorFeeBps: 0n,
  lpFeeBps: 0n,
  minTradeAmount: 0n,
  minLiquidity: 0n,
  pauseState: false,
};

/**
 * The settings a trade is checked against. With venue markets on, the venue's VenueConfig: its fees, minimum trade
 * and liquidity, and its trading pause; otherwise the Veiled program's config.
 */
export async function getMarketGovernanceConfig(_programId?: string): Promise<MarketGovernanceConfig> {
  try {
    if (FEATURES.venueMarkets) {
      const { readVenueRules } = await import('./venue');
      const [v, cfg, fees] = await Promise.all([readVenueRules().catch(() => null), readConfig().catch(() => null), readRelayerFees()]);
      if (v) {
        return {
          protocolFeeBps: BigInt(v.protocolFeeBps),
          creatorFeeBps: BigInt(v.creatorFeeBps),
          lpFeeBps: BigInt(v.lpFeeBps),
          minTradeAmount: v.minTrade,
          minLiquidity: formMinLiquidity(v.minLiquidity, relayFeeFor(fees, 'lp_add', cfg?.minFee ?? 0)),
          pauseState: (v.paused & 1) !== 0,
        };
      }
    }
    const cfg = await readConfig();
    return { ...DEFAULT_MARKET_GOVERNANCE_CONFIG, pauseState: cfg.depositsPaused, minTradeAmount: 1n };
  } catch {
    return DEFAULT_MARKET_GOVERNANCE_CONFIG;
  }
}
