import { motion } from 'framer-motion'
import { BarChart3 } from 'lucide-react'
import { cn, formatCredits } from '@/lib/utils'
import { formatCents } from '@/lib/solana/format'

// Color config per outcome (1-indexed, matching OutcomeSelector)
const POOL_COLORS = [
  { text: 'text-yes-400', gradient: 'from-yes-600 to-yes-500' },
  { text: 'text-no-400', gradient: 'from-no-600 to-no-500' },
  { text: 'text-purple-400', gradient: 'from-purple-600 to-purple-500' },
  { text: 'text-yellow-400', gradient: 'from-yellow-600 to-yellow-500' },
]

interface OddsChartProps {
  numOutcomes: number
  outcomeLabels: string[]
  reserves: bigint[]        // shares of each outcome the pool holds, base units
  prices: number[]          // [price_1, price_2, ...] 0-1 range
  totalVolume?: bigint      // kept for backwards compat, no longer displayed
  totalBets: number
  tokenSymbol?: string
  className?: string
}

/**
 * The pool: each outcome's price, as a bar, and the shares of it the pool holds. In the pool the two run opposite ways
 * (the more Yes shares it holds, the cheaper Yes is), so the bar shows the price, and the holding is a number beside it.
 */
export function OddsChart({
  numOutcomes,
  outcomeLabels,
  reserves,
  prices,
  totalBets,
  tokenSymbol = 'USDC',
  className,
}: OddsChartProps) {
  const labelOf = (i: number) => outcomeLabels[i] || `Outcome ${i + 1}`
  const priceOf = (i: number) => prices[i] ?? 1 / numOutcomes
  const binary = numOutcomes === 2

  return (
    <div className={cn('', className)}>
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-lg font-semibold text-white">The pool</h3>
        <div className="flex items-center gap-2 text-sm">
          <BarChart3 className="w-4 h-4 text-surface-400" />
          <span className="text-surface-400">On-chain data</span>
        </div>
      </div>
      <p className="text-sm text-surface-400 mb-4 max-w-prose">
        The pool sets each price from the shares it holds: the more {binary ? `${labelOf(0)} shares` : 'shares of an outcome'} it
        holds, the cheaper {binary ? labelOf(0) : 'that outcome'} is.
      </p>

      <div className="relative bg-white/[0.02] rounded-xl p-5 space-y-4" data-testid="pool-prices">
        {Array.from({ length: numOutcomes }, (_, i) => {
          const colors = POOL_COLORS[i] || POOL_COLORS[0]
          const price = priceOf(i)
          return (
            <div key={i}>
              <div className="flex items-baseline justify-between gap-3 text-sm mb-1.5">
                <span className={cn(colors.text, 'font-medium')}>
                  {labelOf(i)} <span className="font-mono">{formatCents(price)}</span>
                </span>
                <span className="text-surface-400">
                  Pool holds <span className="font-mono text-surface-300">{formatCredits(reserves[i] ?? 0n)}</span>{' '}
                  {labelOf(i)} shares
                </span>
              </div>
              <div className="h-6 rounded-lg overflow-hidden bg-surface-800 relative">
                <motion.div
                  className={cn('h-full bg-gradient-to-r rounded-lg', colors.gradient)}
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.min(100, Math.max(0, price * 100))}%` }}
                  transition={{ duration: 0.8, ease: 'easeOut', delay: i * 0.1 }}
                />
                <span className="absolute inset-0 flex items-center justify-center text-xs font-bold text-white drop-shadow-md">
                  {(price * 100).toFixed(1)}% chance
                </span>
              </div>
            </div>
          )
        })}
      </div>

      {/* What a winning share pays per dollar at today's price, and the trade count */}
      <div className={cn('grid gap-4 mt-4',
        numOutcomes === 2 ? 'grid-cols-3' :
        numOutcomes === 3 ? 'grid-cols-4' :
        'grid-cols-3 sm:grid-cols-5'
      )}>
        {Array.from({ length: numOutcomes }, (_, i) => {
          const colors = POOL_COLORS[i] || POOL_COLORS[0]
          const price = priceOf(i)
          const payout = price > 0 ? 1 / price : numOutcomes
          return (
            <div key={i} className="text-center p-3 rounded-lg bg-white/[0.02]">
              <p className="text-xs text-surface-500 mb-1">If {labelOf(i)} wins</p>
              <p className={cn('text-lg font-bold', colors.text)}>{payout.toFixed(2)}×</p>
            </div>
          )
        })}
        <div className="text-center p-3 rounded-lg bg-white/[0.02]">
          <p className="text-xs text-surface-500 mb-1">Trades</p>
          <p className="text-lg font-bold text-surface-300">{totalBets > 0 ? totalBets : '—'}</p>
        </div>
      </div>
      <p className="mt-2 text-xs text-surface-500 text-center">
        What 1 {tokenSymbol} returns if that side wins, at today&apos;s price, before fees.
      </p>
    </div>
  )
}
