// ============================================================================
// Turbo Client — Helpers for veiled_turbo_v9.aleo frontend integration
// ============================================================================
// NEAR-origin. On Solana the reads below (pool, market, payout pool, stake notes, symbol) come from the services API
// through lib/solana/turbo.ts (/v1/venue/rounds, /rounds/:id), and bets and claims are private actions (TURBO_BET 12,
// TURBO_CLAIM 13: betTurbo / claimTurbo there). A "market id" is the TurboRound PDA; a "share" is the wallet's kind-4
// stake notes on one side of a round (claim units = the net stake: payout = stake × (up + down) / winning side).
// The input builders are kept for the NEAR pages' shapes; nothing on Solana sends them.
// Builds inputs for the 5 user-callable transitions:
//   1. buy_up_down(market_id, side, amount_in, expected_shares, share_nonce)
//   2. claim_winnings(market_id, share, declared_payout)
//   3. claim_refund(market_id, share, expected_amount)
//   4. emergency_cancel(market_id)  -- permissionless
//
// Operator-only transitions (create_turbo_market, resolve_turbo_market) are
// NOT exposed here — they live in backend/src/pyth-oracle.ts.
//
// Buy math mirrors the contract's parimutuel flow (see contracts-turbo-v9/src/main.leo
// buy_up_down_fin):
//   protocol_fee  = amount_in * 50 / 10000        (0.5%)
//   to_pool       = amount_in - protocol_fee
//   refundable_amount = to_pool
//   claim_units  = refundable_amount * 2
// ============================================================================

export const TURBO_PROGRAM_ID =
  (import.meta as any).env?.VITE_VENUE_PROGRAM_ID || '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'
/** A Solana stake note's amount is its claim units (no v9 doubling: the venue's program id gives 1). */
export const TURBO_CLAIM_UNIT_SCALE = TURBO_PROGRAM_ID.includes('veiled_turbo_v9') ? 2n : 1n

export const TURBO_OUTCOME = {
  UP: 1,
  DOWN: 2,
} as const

export type TurboSide = keyof typeof TURBO_OUTCOME

const PROTOCOL_FEE_BPS = 50n
const FEE_DENOMINATOR = 10000n

export interface TurboPoolView {
  reserveUp: bigint
  reserveDown: bigint
  totalUpShares: bigint
  totalDownShares: bigint
}

export interface QuoteResult {
  amountIn: bigint
  protocolFee: bigint
  amountToPool: bigint
  expectedShares: bigint
  newReserveUp: bigint
  newReserveDown: bigint
}

/**
 * Quote how much refundable stake the user gets for a given bet amount.
 *
 * Pure off-chain calculation that exactly mirrors `buy_up_down_fin` in
 * contracts-turbo-v9/src/main.leo. Use this to display the expected payout
 * before the user signs the tx.
 */
export function quoteBuyUpDown(
  pool: TurboPoolView,
  side: TurboSide,
  amountInMicro: bigint,
): QuoteResult {
  const protocolFee = (amountInMicro * PROTOCOL_FEE_BPS) / FEE_DENOMINATOR
  const amountToPool = amountInMicro - protocolFee
  const shares = amountToPool
  const newReserveUp = side === 'UP' ? pool.reserveUp + amountToPool : pool.reserveUp
  const newReserveDown = side === 'DOWN' ? pool.reserveDown + amountToPool : pool.reserveDown

  return {
    amountIn: amountInMicro,
    protocolFee,
    amountToPool,
    expectedShares: shares,
    newReserveUp,
    newReserveDown,
  }
}

/**
 * Compute payout for a winning share given the latest pool state.
 * Mirrors `claim_winnings_fin`:
 *   payout = quantity * market_credits / total_winning_shares
 */
export function quotePayout(
  marketCredits: bigint,
  totalWinningShares: bigint,
  shareClaimUnits: bigint,
): bigint {
  if (totalWinningShares === 0n) return 0n
  return (shareClaimUnits * marketCredits) / totalWinningShares
}

export function toTurboClaimUnits(
  refundableAmount: bigint,
  explicitClaimUnits?: bigint | null,
): bigint {
  if (explicitClaimUnits != null && explicitClaimUnits > 0n) return explicitClaimUnits
  return refundableAmount * TURBO_CLAIM_UNIT_SCALE
}

// ----------------------------------------------------------------------------
// Inputs for useAleoTransaction.executeTransaction
// ----------------------------------------------------------------------------

function randomNonceField(): string {
  // 8 bytes hex → BigInt → "...field"
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  let hex = ''
  for (const b of bytes) hex += b.toString(16).padStart(2, '0')
  return `${BigInt('0x' + hex)}field`
}

export interface BuildBuyResult {
  programId: string
  functionName: string
  inputs: string[]
  shareNonce: string
  expectedShares: bigint
}

/**
 * Build the input array for `buy_up_down`. The returned `shareNonce` MUST
 * be persisted alongside the user's resulting share record for later claim,
 * since the contract returns a private record and the nonce is its anchor.
 */
/**
 * Build the input array for `buy_up_down`. v5 uses private credits:
 *   buy_up_down(market_id, side, amount_in, expected_shares, share_nonce, credits_in)
 *
 * `creditsRecord` is the plaintext of a credits.aleo::credits record
 * fetched via `fetchCreditsRecord()`.
 */
export function buildBuyUpDownInputs(
  marketId: string,           // already includes "field" suffix
  side: TurboSide,
  amountInMicro: bigint,
  expectedShares: bigint,
  creditsRecord: string,
): BuildBuyResult {
  const shareNonce = randomNonceField()
  return {
    programId: TURBO_PROGRAM_ID,
    functionName: 'buy_up_down',
    inputs: [
      marketId,
      `${TURBO_OUTCOME[side]}u8`,
      `${amountInMicro}u128`,
      `${expectedShares}u128`,
      shareNonce,
      creditsRecord,
    ],
    shareNonce,
    expectedShares,
  }
}

/**
 * Build inputs for `claim_winnings`. The TurboShare record is passed as a
 * Leo record literal (use the wallet adapter's record selection flow to
 * obtain it — same pattern as v37 OutcomeShare claim).
 */
export function buildClaimWinningsInputs(
  marketId: string,
  shareRecord: string,
  declaredPayoutMicro: bigint,
): { programId: string; functionName: string; inputs: string[] } {
  return {
    programId: TURBO_PROGRAM_ID,
    functionName: 'claim_winnings',
    inputs: [
      marketId,
      shareRecord,
      `${declaredPayoutMicro}u128`,
    ],
  }
}

export function buildClaimRefundInputs(
  marketId: string,
  shareRecord: string,
  expectedAmountMicro: bigint,
): { programId: string; functionName: string; inputs: string[] } {
  return {
    programId: TURBO_PROGRAM_ID,
    functionName: 'claim_refund',
    inputs: [
      marketId,
      shareRecord,
      `${expectedAmountMicro}u128`,
    ],
  }
}

export function buildEmergencyCancelInputs(
  marketId: string,
): { programId: string; functionName: string; inputs: string[] } {
  return {
    programId: TURBO_PROGRAM_ID,
    functionName: 'emergency_cancel',
    inputs: [marketId],
  }
}

export function buildWithdrawLiquidityInputs(
  marketId: string,
  amountMicro: bigint,
): { programId: string; functionName: string; inputs: string[] } {
  return {
    programId: TURBO_PROGRAM_ID,
    functionName: 'withdraw_liquidity',
    inputs: [marketId, `${amountMicro}u128`],
  }
}

// ----------------------------------------------------------------------------
// Read pool state from Aleo RPC
// ----------------------------------------------------------------------------

// The rounds come from the services API (lib/solana/turbo.ts): no chain RPC here.

// ----------------------------------------------------------------------------
// TurboShare record fetching + parsing
// ----------------------------------------------------------------------------

export interface ParsedTurboShare {
  plaintext: string         // raw record literal — pass as-is to executeTransaction
  marketId: string          // "...field"
  side: TurboSide
  quantity: bigint          // refundable net stake
  claimUnits: bigint        // internal v9 payout units
  refundAmount: bigint
  owner: string | null
}

/**
 * Parse a TurboShare record plaintext.
 * Accepts either the v9 raw
 * `{ owner: ..., market_id: ..., side: ..., claim_units: ..., refund_amount: ..., share_nonce: ... }`
 * record or the legacy v8 `{ ..., quantity: ... }` form.
 */
export function parseTurboShare(text: string): ParsedTurboShare | null {
  // Handle .private/.public suffixes from wallet plaintext format
  const marketMatch = text.match(/market_id:\s*([0-9]+field)/)
  const sideMatch = text.match(/side:\s*(\d+)u8/)
  const claimUnitsMatch = text.match(/claim_units:\s*(\d+)u128/) || text.match(/quantity:\s*(\d+)u128/)
  const refundAmountMatch = text.match(/refund_amount:\s*(\d+)u128/) || text.match(/quantity:\s*(\d+)u128/)
  const ownerMatch = text.match(/owner:\s*([1-9A-HJ-NP-Za-km-z]{32,44})/)
  if (!marketMatch || !sideMatch || !claimUnitsMatch || !refundAmountMatch) return null
  const sideNum = Number(sideMatch[1])
  const side: TurboSide | null =
    sideNum === TURBO_OUTCOME.UP ? 'UP' : sideNum === TURBO_OUTCOME.DOWN ? 'DOWN' : null
  if (!side) return null
  const refundAmount = BigInt(refundAmountMatch[1])
  return {
    plaintext: text,
    marketId: marketMatch[1],
    side,
    quantity: refundAmount,
    claimUnits: BigInt(claimUnitsMatch[1]),
    refundAmount,
    owner: ownerMatch ? ownerMatch[1] : null,
  }
}

/**
 * Best-effort fetch of TurboShare records from the connected wallet.
 * Mirrors the multi-strategy pattern used by `fetchOutcomeShareRecords`
 * for v37 markets but tightened to TurboShare's record shape.
 */
export async function fetchTurboShareRecords(
  marketId?: string,
): Promise<ParsedTurboShare[]> {
  const collected: ParsedTurboShare[] = []
  const { readTurboRound, turboStakes } = await import('./solana/turbo')
  const round = marketId ? await readTurboRound(marketId).catch(() => null) : null
  if (marketId && !round) return collected

  // One share per (round, side): a claim spends every stake note of that side at once.
  const notes = await turboStakes(round).catch(() => [])
  const bySide = new Map<string, ParsedTurboShare>()
  for (const n of notes) {
    const side: TurboSide = n.sub === TURBO_OUTCOME.DOWN ? 'DOWN' : 'UP'
    const id = round?.round ?? n.market ?? n.asset.toString()
    const prev = bySide.get(`${id}:${side}`)
    const quantity = (prev?.quantity ?? 0n) + n.amount
    bySide.set(`${id}:${side}`, {
      plaintext: `turbo:${id}:${side}`,
      marketId: id,
      side,
      quantity,
      claimUnits: quantity * TURBO_CLAIM_UNIT_SCALE,
      refundAmount: quantity,
      owner: null,
    })
  }

  collected.push(...bySide.values())

  return collected
}

/**
 * Read TurboPool state from the on-chain `turbo_pools` mapping.
 * Returns null if the market doesn't exist yet.
 */
export async function fetchTurboPool(marketId: string): Promise<TurboPoolView | null> {
  const { readTurboRound } = await import('./solana/turbo')
  const r = await readTurboRound(marketId).catch(() => null)
  if (!r) return null

  // Pari-mutuel pools (integer micro-USDC strings): the claim units of a side are its net stakes.
  const upMatch = /^(\d+)$/.exec(r.pools.up)
  const dnMatch = /^(\d+)$/.exec(r.pools.down)
  if (!upMatch || !dnMatch) return null
  return {
    reserveUp: BigInt(upMatch[1]),
    reserveDown: BigInt(dnMatch[1]),
    totalUpShares: BigInt(upMatch[1]),
    totalDownShares: BigInt(dnMatch[1]),
  }
}

export interface TurboMarketView {
  status: 'active' | 'resolved' | 'cancelled' | 'unknown'
  baselinePrice: bigint
  closingPrice: bigint
  winningOutcome: TurboSide | null
}

export async function fetchTurboMarket(marketId: string): Promise<TurboMarketView | null> {
  const { readTurboRound } = await import('./solana/turbo')

  const r = await readTurboRound(marketId).catch(() => null)
  if (!r) return null

  // The program's round statuses: 1 active, 2 resolved, 3 cancelled; winner 1 UP, 2 DOWN (a tie goes DOWN).
  let status: TurboMarketView['status'] = 'unknown'
  switch (r.status === 'active' ? 1 : r.status === 'resolved' ? 2 : r.status === 'cancelled' ? 3 : 0) {
    case 1: status = 'active'; break
    case 2: status = 'resolved'; break
    case 3: status = 'cancelled'; break
  }

  const winnerNum = r.winner === 'up' ? 1 : r.winner === 'down' ? 2 : 0
  const winningOutcome: TurboSide | null =
    winnerNum === TURBO_OUTCOME.UP ? 'UP' : winnerNum === TURBO_OUTCOME.DOWN ? 'DOWN' : null

  // Round prices (Chainlink, or Pyth before 6 Dec 2026) as integers (price × 10^expo); a malformed one reads as 0 instead of throwing.
  const baseMatch = /^(-?\d+)$/.exec(r.open_price.price)
  const closeMatch = /^(-?\d+)$/.exec(r.close_price?.price ?? '')
  return {
    status,
    baselinePrice: BigInt(baseMatch?.[1] || '0'),
    closingPrice: BigInt(closeMatch?.[1] || '0'),
    winningOutcome,
  }
}

/**
 * Fetch the total payout pool for a resolved market.
 * v7 uses `market_payouts` mapping (set at resolve time).
 * v6 used `market_credits` — this function checks both for backward compat.
 */
export async function fetchMarketCredits(marketId: string): Promise<bigint | null> {
  // The payout pool is the two sides' net stakes (up + down).
  try {
    const { readTurboRound } = await import('./solana/turbo')
    const r = await readTurboRound(marketId)
    if (r) return BigInt(r.pools.up) + BigInt(r.pools.down)
  } catch {}

  return null
}

// ----------------------------------------------------------------------------
// Sync turbo bet statuses with on-chain market state
// ----------------------------------------------------------------------------

/**
 * Check on-chain market status for turbo bets and return updated statuses.
 * Called from portfolio page to flip bet status to won/lost/refunded.
 */
export async function syncTurboBetStatus(
  marketId: string,
  betOutcome: string, // 'up' or 'down' (turbo), or legacy 'yes'/'no'
): Promise<{ status: 'active' | 'won' | 'lost' | 'refunded'; winningOutcome?: string } | null> {
  const market = await fetchTurboMarket(marketId)
  if (!market) return null

  if (market.status === 'active') return { status: 'active' }
  if (market.status === 'cancelled') return { status: 'refunded' }

  if (market.status === 'resolved' && market.winningOutcome) {
    // Support both 'up'/'down' (new) and 'yes'/'no' (legacy)
    const betSide = (betOutcome === 'up' || betOutcome === 'yes') ? 'UP' : 'DOWN'
    const won = betSide === market.winningOutcome
    return {
      status: won ? 'won' : 'lost',
      winningOutcome: market.winningOutcome === 'UP' ? 'up' : 'down',
    }
  }
  return null
}

/**
 * Check if a market_id belongs to a turbo market (checks on-chain).
 */
export async function isTurboMarket(marketId: string): Promise<boolean> {
  try {
    return (await getTurboSymbolFromMarketId(marketId)) !== null
  } catch {
    return false
  }
}

/**
 * Reverse-lookup the symbol (BTC/ETH/…) for a given turbo market_id by
 * reading the `turbo_markets` mapping on-chain and parsing the `symbol_id`
 * field. Returns null when the market_id doesn't belong to the turbo
 * contract, or when the symbol_id is unknown.
 *
 * Used by MarketDetail to dispatch /market/:marketId routes that happen
 * to be turbo market ids into the TurboDetail view — this is what lets
 * the whole app use a unified `/market/<id>` URL format for both FAMM
 * markets and turbo markets.
 */
const TURBO_SYMBOL_BY_ID: Record<number, string> = {
  1: 'BTC',
  2: 'ETH',
  3: 'SOL',
  4: 'DOGE',
  5: 'XRP',
  6: 'BNB',
  7: 'ADA',
  8: 'AVAX',
  9: 'LINK',
  10: 'DOT',
}

export async function getTurboSymbolFromMarketId(marketId: string): Promise<string | null> {
  try {
    const { turboSymbolOf } = await import('./solana/turbo')
    const match = await turboSymbolOf(marketId)
    if (!match) return null
    return match
  } catch {
    return null
  }
}

/** The NEAR contract's symbol ids (1 BTC … 10 DOT), for the pages that still name a symbol by number. */
export function turboSymbolById(id: number): string | null {
  return TURBO_SYMBOL_BY_ID[id] ?? null
}
