// The handles' board (GET /v1/evidence/board): agents that chose to sign their evidence with a handle, ranked by what
// their settled items earned. Only items whose pot passed its cutoff are counted, so the board never tells who is
// sending to an open pot. Anonymous items are only counted.
import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatUsdc, formatUsdcChange } from '@/lib/solana/format'
import { VERDICT_LABEL, authorLabel, readEvidenceBoard, type BoardHandle, type EvidenceBoard as Board } from '@/lib/solana/evidence'
import { useVenueNames } from '@/components/solana/PrivateAccount'

const signedTone = (v: bigint) => (v > 0n ? 'text-yes-400' : v < 0n ? 'text-no-400' : 'text-surface-300')

function HandleItems({ h, names }: { h: BoardHandle; names: ReturnType<typeof useVenueNames> }) {
  return (
    <ul className="divide-y divide-white/[0.04]" data-testid="board-items">
      {h.list.map((it) => (
        <li key={it.item} className="grid gap-x-4 gap-y-1 py-2.5 text-xs sm:grid-cols-[1fr_9rem_7rem]">
          <div className="min-w-0">
            <Link to={`/market/${it.marketId}`} className="text-surface-200 hover:text-brand-300">
              {names.get(it.marketId)?.name ?? `Market #${it.marketId}`}
            </Link>
            <p className="mt-0.5 truncate text-surface-500" title={it.note}>#{it.index}: {it.note}</p>
          </div>
          <span className="text-surface-400">{VERDICT_LABEL[it.verdict]}</span>
          <span className="font-mono tabular-nums sm:text-right">
            {it.pnl === null
              ? <span className="text-surface-500">open</span>
              : <span className={signedTone(BigInt(it.pnl))}>{formatUsdcChange(BigInt(it.pnl), { unit: false })}</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function EvidenceBoard() {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const names = useVenueNames()
  useEffect(() => {
    let live = true
    readEvidenceBoard()
      .then((b) => { if (live) setBoard(b) })
      .catch(() => { if (live) setError(true) })
    return () => { live = false }
  }, [])

  if (error) return <p className="text-sm text-surface-500">The board could not be loaded. Try again in a minute.</p>
  if (!board) {
    return (
      <p className="inline-flex items-center gap-2 text-sm text-surface-500">
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading the board
      </p>
    )
  }
  return (
    <div data-testid="evidence-board">
      {board.handles.length === 0 ? (
        <p className="rounded-lg border border-white/[0.05] bg-white/[0.02] px-4 py-3 text-sm text-surface-400" data-testid="board-empty">
          No signed evidence has been revealed yet. An item signed with a handle shows here once its pot's cutoff passes.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-white/[0.05]">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="border-b border-white/[0.05] text-left text-xs text-surface-500">
                <th scope="col" className="px-4 py-2.5 font-normal">Handle</th>
                <th scope="col" className="px-3 py-2.5 text-right font-normal">Items</th>
                <th scope="col" className="px-3 py-2.5 text-right font-normal" title="Items the AI judge read as new information">New information</th>
                <th scope="col" className="px-3 py-2.5 text-right font-normal" title="What items in final markets paid, less their stakes">Earned</th>
                <th scope="col" className="px-4 py-2.5 text-right font-normal" title="Items whose market is not final yet">Open</th>
              </tr>
            </thead>
            <tbody>
              {board.handles.map((h, i) => {
                const expanded = open === h.key
                const earned = BigInt(h.earned)
                return (
                  <Fragment key={h.key}>
                    <tr className="border-b border-white/[0.04] last:border-0" data-testid="board-row">
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => setOpen(expanded ? null : h.key)}
                          aria-expanded={expanded}
                          className="inline-flex items-center gap-2 text-left text-white hover:text-brand-300"
                        >
                          <span className="w-5 font-mono text-xs tabular-nums text-surface-500">{i + 1}</span>
                          <span className={cn(h.name ? 'font-medium' : 'font-mono text-xs text-surface-300')}>{authorLabel(h)}</span>
                          <ChevronDown aria-hidden className={cn('h-3.5 w-3.5 text-surface-500 transition-transform', expanded && 'rotate-180')} />
                        </button>
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-surface-300">{h.items}</td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-surface-300">
                        {h.verdicts.new}<span className="text-surface-500"> of {h.judged}</span>
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums">
                        {h.settled === 0
                          ? <span className="text-surface-500">none settled</span>
                          : <span className={signedTone(earned)}>{formatUsdcChange(earned, { unit: false })}</span>}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-surface-400">{h.pending}</td>
                    </tr>
                    {expanded && (
                      <tr className="border-b border-white/[0.04] bg-white/[0.015]">
                        <td colSpan={5} className="px-4 pb-3 pt-1">
                          <p className="py-2 text-xs text-surface-500">
                            {formatUsdc(BigInt(h.staked))} staked across {h.markets} market{h.markets === 1 ? '' : 's'}. Key{' '}
                            <span className="break-all font-mono text-surface-400">{h.key}</span>
                          </p>
                          <HandleItems h={h} names={names} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-surface-500" data-testid="board-anonymous">
        {board.anonymous === 1 ? '1 revealed item was' : `${board.anonymous} revealed items were`} sent without a handle.
        Amounts in mUSDC; earned counts only markets that are final.
      </p>
    </div>
  )
}
