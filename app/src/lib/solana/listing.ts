/**
 * Which markets accept private BUYs, and how large one can be (ARCHITECTURE §12, F-05).
 *
 * External pm-AMM markets are registered unlisted: their creator resolves them, so the admin lists one only after
 * vetting the resolver, the liquidity and the time to expiry. Curated (Veiled-created) markets are listed at birth.
 * SELL and REDEEM of shares already held never depend on listing.
 */
import { formatUsdc } from './format'
import { DataError } from './errors'
import type { ApiConfig } from './api'
import type { Market } from './types'

/** Default Config.max_buy_bps: 10 % of the market's liquidity. */
export const DEFAULT_MAX_BUY_BPS = 1_000
/** MAX_FEE_CEILING: no relayer fee above 1 USDC, whatever the config says (F-01). */
export const MAX_FEE_CEILING = 1_000_000

export const OPEN_LABEL = 'Open for private trading'
export const UNLISTED_LABEL = 'Public market · not yet open for private trading'
export const UNLISTED_WHY =
  'The creator of an external market also resolves it, so Veiled opens a market for private buys only after vetting its resolver, liquidity and time to expiry. Selling or redeeming shares you already hold always works.'

/** pm-AMM sunset (FEATURES.pmamm off): what a pm-AMM market page says instead of a buy form. */
export const SUNSET_LABEL = 'pm-AMM markets take no new private buys'
export const SUNSET_WHY =
  'Veiled now trades its own markets only. You can still sell pm-AMM shares you hold here, and redeem winning shares on Portfolio once the market resolves.'

/** Collateral is the pool's USDC (or unknown, which the program checks). */
export const sameCollateral = (m: Market) => m.tradable !== false || m.resolved

/** Open for new private BUYs: listed, or curated (listed when it registers). Takes the store's Market too. */
export function openForPrivateBuy(m: Pick<Market, 'tradable' | 'listed'> & { curated?: boolean }): boolean {
  return m.tradable !== false && (m.listed === true || m.curated === true)
}

/**
 * Largest private BUY here (USDC going into the swap, micro-USDC): Config.max_buy_bps of the market's liquidity.
 * When the API states the cap (`buy_cap`, read from the program's own numbers) that figure is used as is.
 */
export function maxPrivateBuy(m: Market, cfg: Pick<ApiConfig, 'maxBuyBps'> | undefined): number {
  if (m.maxBuy !== undefined) return m.maxBuy
  const bps = cfg?.maxBuyBps ?? DEFAULT_MAX_BUY_BPS
  // The program measures the market vault (ARCHITECTURE §12, F-05); the curve's pool value stands in when unknown.
  const base = m.vaultLiquidity !== undefined && m.vaultLiquidity > 0 ? m.vaultLiquidity : m.liquidity
  return base > 0 ? Math.floor((base * bps) / 10_000) : 0
}

/** The fee bound into a proof: the relayer's quote, never below min_fee, never above max_fee. */
export function boundFee(quoted: number | undefined, cfg: Pick<ApiConfig, 'minFee' | 'maxFee'> | undefined): number {
  const min = cfg?.minFee ?? 0
  const max = Math.min(cfg?.maxFee ?? MAX_FEE_CEILING, MAX_FEE_CEILING)
  return Math.min(Math.max(quoted ?? 0, min), max)
}

/** The program's BUY rules, checked before any proof is built (F-05): listed market, swap within the cap. */
export function assertPrivateBuy(m: Market, cfg: Pick<ApiConfig, 'maxBuyBps'> | undefined, swapIn: bigint | number): void {
  if (!openForPrivateBuy(m)) {
    throw new DataError('market-unlisted', 'This market is not yet open for private buys.', UNLISTED_WHY)
  }
  const cap = maxPrivateBuy(m, cfg)
  if (BigInt(swapIn) > BigInt(cap)) {
    throw new DataError(
      'buy-too-large',
      `A private buy here can put at most ${formatUsdc(cap)} into the market.`,
      `That is ${((cfg?.maxBuyBps ?? DEFAULT_MAX_BUY_BPS) / 100).toFixed(0)}% of its liquidity. Enter a smaller amount.`,
    )
  }
}
