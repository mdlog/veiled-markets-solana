// The market and pool types the pages import, kept from the NEAR app's aleo-client.
//
// NEAR-origin: the interfaces of src/lib/aleo-client.ts. On Solana a pm-AMM market is binary and the venue is not
// served yet, so the fields the venue pages read (tally, dispute, committee) are typed but always empty.

export interface MarketGovernanceConfig {
  protocolFeeBps: bigint;
  creatorFeeBps: bigint;
  lpFeeBps: bigint;
  minTradeAmount: bigint;
  minLiquidity: bigint;
  pauseState: boolean;
}

export const MARKET_STATUS = {
  ACTIVE: 1,
  CLOSED: 2,
  RESOLVED: 3,
  CANCELLED: 4,
  PENDING_RESOLUTION: 5,
  PENDING_FINALIZATION: 6,
  DISPUTED: 7,
} as const;

export const OUTCOME = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, YES: 1, NO: 2 } as const;

export const TOKEN_TYPE = { NEAR: 1, USDCX: 2, USAD: 3 } as const;
