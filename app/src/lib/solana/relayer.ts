// The relayer: the service that submits private actions (it signs and pays; the proof binds the action).
//
// NEAR-origin: src/lib/near/relayer.ts. On NEAR the relayer was a NEAR account with a /relay endpoint. On Solana it is
// services/api (POST /v1/relay, ARCHITECTURE §8) and the app talks to it through the SDK client in ./api. The names
// the pages import are kept: RelayError, ContractRefusal, explain, relay, relayerHealth.
import { API_URL } from './config';

export interface TransactResult {
  change_index: string;
  new_index: string;
  new_commitment: string;
  new_kind: number;
  new_asset: string;
  new_sub: number;
  new_amount: string;
}

export class RelayError extends Error {
  /** `status`: the relayer's HTTP status; none when it could not be reached. */
  constructor(message: string, readonly code: string, readonly signature?: string, readonly status?: number) {
    super(message);
    this.name = 'RelayError';
  }
}

/** The program's and relayer's error codes in plain sentences. */
export const ERROR_TEXT: Record<string, string> = {
  ERR_SLIPPAGE: 'The price moved past your slippage limit. Nothing was spent; try again.',
  ERR_DEADLINE: 'Trading on this market has closed.',
  ERR_STATUS: 'The market is not in the right state for this action.',
  ERR_MIN_TRADE: 'The amount is below the minimum trade.',
  ERR_MIN_LIQUIDITY: 'The amount is below the minimum liquidity.',
  ERR_NOT_WINNER: 'These shares are not on the winning outcome.',
  ERR_UNKNOWN_ROOT: 'Your view of the private pool is out of date. Refresh and try again.',
  ERR_NULLIFIER_SPENT: 'One of these private notes was already spent. Refresh your balance.',
  ERR_INVALID_PROOF: 'The proof did not verify. Refresh and try again.',
  ERR_PAUSED: 'The protocol is paused.',
  ERR_POOL_UNDERFLOW: 'The pool cannot pay that much; try a smaller amount.',
  ERR_BETTING_CLOSED: 'Betting on this round has closed.',
  ERR_MIN_DEPOSIT: 'The amount is below the minimum deposit. Nothing was taken.',
  unknown_root: 'Your view of the private pool is out of date. Refresh and try again.',
  nullifier_spent: 'One of these private notes was already spent. Refresh your balance.',
  duplicate_nullifier: 'One of these private notes was already spent. Refresh your balance.',
  invalid_proof: 'The proof did not verify. Refresh and try again.',
  slippage: 'The price moved past your slippage limit. Nothing was spent; try again.',
  origin_mismatch: 'Withdrawals go only to the wallet that deposited.',
  market_not_listed: 'This market is not open for private buys yet.',
  market_delisted: 'This market is not open for private buys yet.',
  buy_too_large: 'This buy is larger than a private buy can be here. Enter a smaller amount.',
  fee_too_high: "The relayer fee is above the program's fee cap.",
  fee_too_low: 'The relayer fee went up while your proof was built. Try again.',
  relayer_busy: 'The relayer is busy. Nothing was spent; try again in a moment.',
  relayer_paused: 'The relayer is paused. Nothing was spent.',
  relayer_disabled: 'The relayer is not running on this server.',
  relayer_underfunded: 'The relayer is low on SOL. Try again later.',
  screening_refused: 'Screening refused this wallet.',
  deposits_paused: 'Deposits are paused. Trades and withdrawals still work.',
  expired: 'This order expired before it was sent. Nothing was spent.',
  market_closed: 'This market has stopped trading.',
  market_not_resolved: 'This market has not been resolved yet.',
  losing_side: 'Only the winning side can be redeemed.',
  market_not_registered: 'This market is not registered with Veiled yet. Try again: the relayer registers it first.',
};

/** The program refusals a turbo or parlay quote names, in plain words (VENUE-REPORT, services/api venue/parlay.ts). */
export const VENUE_REFUSAL_TEXT: Record<string, string> = {
  Paused: 'The venue has paused this for now.',
  ParlayDisabled: 'The parlay pool is not taking tickets right now.',
  ParlayMinStake: 'The stake is below the pool’s minimum.',
  ParlayLegCount: 'A parlay has 2 to 4 legs.',
  MarketMismatch: 'A leg is not a venue market.',
  ParlayDuplicateLeg: 'Two legs are on the same market.',
  ParlayLegNotApproved: 'A leg’s market is not approved for parlays.',
  ParlayLegClosed: 'A leg’s market has stopped trading.',
  BadOutcome: 'A leg’s outcome is not one of its market’s outcomes.',
  ParlayLegOdds: 'Each leg’s odds must be above 1× and at most 100×.',
  ParlayCombinedOdds: 'The combined odds are above the pool’s maximum.',
  Overflow: 'The payout is too large.',
  Slippage: 'The odds moved since the quote. Quote again.',
  ParlayMaxPayout: 'The payout is above the pool’s largest single payout. Lower the stake.',
  ParlayPoolCapacity: 'The pool cannot back this payout right now (it keeps 110 % of what open tickets could cost). Lower the stake.',
  ParlayLegLiquidity: 'The payout is above what one of the legs’ markets can back. Lower the stake or pick deeper markets.',
  ParlayLegOddsTooLow: 'A leg is too likely to win: after the house margin its odds are not above 1×. Pick another outcome or market.',
  ParlayLegExposure: 'Open tickets on one of these markets already use most of what it can back. Lower the stake or pick other markets.',
  ParlayNotFinal: 'A leg is not final yet. Claim once every leg is resolved or cancelled.',
  TicketLost: 'A leg lost, so the ticket pays nothing.',
  ParlayAlreadyClaimed: 'This ticket was already claimed.',
  ParlayBadGlobals: 'The parlay pool is not set up on this cluster yet.',
  TurboRoundNotActive: 'This round is not taking bets.',
  TurboBettingClosed: 'Betting on this round has closed. Bet on the next round.',
  TurboRoundMismatch: 'This round changed while your bet was built. Try again.',
  TurboNotSettled: 'This round is not settled yet. Claim once it is settled or cancelled.',
  TurboNotWinner: 'This side lost the round, so the stake pays nothing.',
  TurboOverclaim: 'This claim is more than the stake still owed on this side.',
};

export const explain = (code: string) => ERROR_TEXT[code] ?? VENUE_REFUSAL_TEXT[code] ?? code;

/** The relayer refused (its error carried a code), as opposed to a node or the network failing to answer. */
export class ContractRefusal extends Error {
  constructor(readonly code: string) {
    super(explain(code));
    this.name = 'ContractRefusal';
  }
}

/** What the relayer reports about itself. */
export async function relayerHealth(): Promise<{ ok: boolean; relayer?: string; balanceSol?: number }> {
  try {
    const res = await fetch(`${API_URL}/v1/health`);
    if (!res.ok) return { ok: false };
    const body = (await res.json()) as { relayer?: { balance_sol?: number; fee_payer?: string } };
    return { ok: true, relayer: body.relayer?.fee_payer, balanceSol: body.relayer?.balance_sol };
  } catch {
    return { ok: false };
  }
}
