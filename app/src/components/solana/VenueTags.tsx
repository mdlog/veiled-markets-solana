// The pm-AMM facts a market card states on Solana (NEAR-PORT §2.8): the venue badge, whether the market is open for
// private buys (ARCHITECTURE §12, F-05), the 10 % private-buy cap and the relayer fee ceiling. Used by the NEAR
// MarketCard and MarketRow; renders nothing for a venue market or one without a pm-AMM address.
import type { Market } from '@/lib/store'
import { formatUsdc } from '@/lib/solana/format'
import { MAX_FEE_CEILING, OPEN_LABEL, openForPrivateBuy, UNLISTED_LABEL, UNLISTED_WHY } from '@/lib/solana/listing'
import { cn } from '@/lib/utils'

export const PMAMM_VENUE_LABEL = 'pm-AMM · Spark'

export function VenueTags({ market, className }: { market: Market; className?: string }) {
  // A venue market has an address too (its Market PDA), but none of these pm-AMM facts.
  if (!market.address || market.venue) return null
  const open = openForPrivateBuy(market)
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-surface-400', className)}>
      <span className="rounded-sm border border-white/15 px-1.5 py-0.5">{PMAMM_VENUE_LABEL}</span>
      {open ? (
        <span className="text-yes-400">{OPEN_LABEL}</span>
      ) : (
        <span data-testid="unlisted-tag" title={UNLISTED_WHY}>{UNLISTED_LABEL}</span>
      )}
      {open && market.maxBuy !== undefined && <span>Max private buy {formatUsdc(market.maxBuy)}</span>}
      <span>Relayer fee ≤ {formatUsdc(MAX_FEE_CEILING)}</span>
    </div>
  )
}
