import * as Popover from '@radix-ui/react-popover'
import * as Toggle from '@radix-ui/react-toggle-group'
import { Settings2 } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { KIND, USDC_ASSET } from '@veiled/sdk/constants'
import { feeParts, formatSol } from '@/data/fees'
import { useQuote } from '@/data/hooks'
import { boundFee, DEFAULT_MAX_BUY_BPS, maxPrivateBuy, openForPrivateBuy, UNLISTED_LABEL, UNLISTED_WHY } from '@/data/listing'
import { mockChain } from '@/data/mock/chain'
import { minOutput } from '@/data/pmamm-math'
import type { Market } from '@/data/types'
import { useNow } from '@/hooks/useNow'
import { cn } from '@/lib/cn'
import { explainError, type Explained } from '@/lib/errors'
import { formatBps, formatCents, formatPct, formatShares, formatUsdc, fromMicro, parseAmount, type Side } from '@/lib/format'
import type { ActionResult, StepId } from '@/private/engine'
import { usePrivateConfig, usePrivateMode } from '@/private/mode'
import { selectInputs } from '@/private/selection'
import { useVault } from '@/private/vault'
import { marketStatus } from './market-bits'
import { Button, HandPanel, Notice } from './primitives'
import { ProofProgress, tradeSteps, useRun } from './ProofProgress'
import { Receipt } from './Receipt'
import { UnlockGate } from './UnlockGate'

const SLIPPAGE = [50, 100, 200, 500]

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

function SegButton({ value, children, tone, disabled }: { value: string; children: React.ReactNode; tone?: 'yes' | 'no'; disabled?: boolean }) {
  return (
    <Toggle.Item
      value={value}
      disabled={disabled}
      className={cn(
        'flex h-11 flex-1 items-center justify-center gap-2 rounded-ctl text-body-sm font-semibold text-muted transition-colors hover:text-ivory disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-muted',
        tone === 'yes' && 'data-[state=on]:bg-yes/15 data-[state=on]:text-yes',
        tone === 'no' && 'data-[state=on]:bg-no/15 data-[state=on]:text-no',
        !tone && 'data-[state=on]:bg-white/[0.07] data-[state=on]:text-ivory',
      )}
    >
      {children}
    </Toggle.Item>
  )
}

export function TradePanel({ market, className }: { market: Market; className?: string }) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const mode = usePrivateMode()
  const qc = useQueryClient()
  const now = useNow()
  const [action, setAction] = useState<'buy' | 'sell'>('buy')
  const [side, setSide] = useState<Side>('yes')
  const [input, setInput] = useState('')
  const [slippage, setSlippage] = useState(100)
  const [error, setError] = useState<Explained | null>(null)
  const [result, setResult] = useState<{ r: ActionResult; mine: { label: string; value: string }[] } | null>(null)
  const run = useRun()
  const amountId = useId()

  const status = marketStatus(market, now)
  const open = status === 'live' || status === 'closing'
  // Veiled trades only markets whose collateral is the pool's USDC.
  const foreign = open && market.tradable === false
  // An empty curve cannot price a swap (some devnet markets hold collateral but no pool liquidity).
  const dry = open && !foreign && !market.pool && market.liquidity === 0
  const tradable = open && !foreign && !dry
  // F-05: new private buys only in listed markets (curated, or external ones Veiled vetted). Selling what you hold
  // never depends on it.
  const listed = openForPrivateBuy(market)
  const heldHere = vault.snapshot?.positions.some((p) => p.marketId === market.marketId && p.shares > 0n) ?? false
  const sellOnly = tradable && !listed
  useEffect(() => {
    if (sellOnly && action === 'buy') setAction('sell')
  }, [sellOnly, action])
  const amount = parseAmount(input)
  const debounced = useDebounced(amount, 250)
  const quote = useQuote(
    tradable && debounced && debounced > 0
      ? { market: market.address, action, side, amount: debounced, slippageBps: slippage, marketData: market }
      : null,
  )
  const q = quote.data
  const fresh = amount === debounced && !quote.isFetching
  // The fee bound into the proof: the relayer's quote (it covers the network costs below), never below min_fee,
  // never above the program's max_fee (≤ 1 USDC, F-01).
  const maxFee = Math.min(q?.maxFee ?? cfg?.maxFee ?? 1_000_000, 1_000_000)
  const fee = boundFee(q?.relayerFee, cfg ? { minFee: cfg.minFee, maxFee } : undefined)
  // F-05: a private BUY puts at most max_buy_bps of the market's liquidity into the swap (out_amount − fee).
  const buyCap = q?.buyCap ?? maxPrivateBuy(market, cfg)
  const capPct = ((cfg?.maxBuyBps ?? DEFAULT_MAX_BUY_BPS) / 100).toFixed(0)
  const overCap = action === 'buy' && amount !== null && amount > 0 && amount - fee > buyCap
  const steps = tradeSteps(market.registered)
  // Frozen per run: the market refetches as registered while the run is still showing its steps.
  const [runSteps, setRunSteps] = useState<StepId[]>(steps)

  const position = vault.snapshot?.positions.find((p) => p.marketId === market.marketId && p.side === side)
  const available = action === 'buy' ? vault.snapshot?.balance : position?.shares
  const unlocked = vault.status === 'ready' && !!vault.snapshot
  const tooMuch = unlocked && amount !== null && available !== undefined && BigInt(amount) > available
  // The program requires out_amount > fee for every action (shares for a sell, USDC for a buy).
  const belowFee = amount !== null && amount > 0 && amount <= fee && action === 'buy'
  // min_output bounds the pm-AMM swap output: shares for a buy, gross USDC proceeds for a sell (the relayer fee comes
  // out of the proceeds). The relayer's quote computes it at our slippage; a local quote is sized here.
  const grossOut = q ? (action === 'sell' ? q.out + q.relayerFee : q.out) : 0
  const minOut = q ? (q.minOutput && !q.local ? q.minOutput : minOutput(grossOut, slippage)) : 0
  const minNet = action === 'sell' ? Math.max(minOut - fee, 0) : minOut
  // A sale must cover the relayer fee even at the worst price allowed.
  const proceedsBelowFee = action === 'sell' && !!q && amount !== null && amount > 0 && minOut <= fee
  const busy = run.state.status === 'running'

  // F-02: one private action spends up to two notes of one tree. Tell before submitting when an order needs more.
  const selection = useMemo(() => {
    if (!unlocked || !vault.snapshot || amount === null || amount <= 0) return null
    const cls =
      action === 'buy'
        ? { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 }
        : { kind: KIND.SHARES, asset: BigInt(market.marketId), sub: side === 'yes' ? 1 : 2 }
    try {
      return selectInputs(vault.snapshot.notes, cls, BigInt(amount), { minPart: action === 'buy' ? BigInt(fee) : 0n })
    } catch {
      return null
    }
  }, [unlocked, vault.snapshot, amount, action, market.marketId, side, fee])
  const actions = selection?.kind === 'split' ? selection.parts.length : 1

  const sideLabel = side === 'yes' ? 'YES' : 'NO'
  const sidePrice = side === 'yes' ? market.price : 1 - market.price

  const submit = async () => {
    if (!q || amount === null) return
    setError(null)
    setResult(null)
    setRunSteps(steps)
    run.start()
    try {
      const r = await vault.trade(
        { market, action, side, amount: BigInt(amount), minOutput: BigInt(Math.max(minOut, 1)), fee: BigInt(fee) },
        run.on,
      )
      run.finish(true)
      setResult({
        r,
        mine:
          action === 'buy'
            ? [
                { label: 'You bought', value: `about ${formatShares(q.out, side)}${actions > 1 ? `, in ${actions} private actions` : ''}` },
                { label: 'Paid from your private balance', value: formatUsdc(amount) },
              ]
            : [
                { label: 'You sold', value: formatShares(amount, side) },
                { label: 'Added to your private balance', value: `about ${formatUsdc(q.out)}` },
              ],
      })
      setInput('')
    } catch (e) {
      run.finish(false)
      setError(explainError(e))
    }
  }

  const max = () => {
    if (available === undefined) return
    setInput(String(fromMicro(available)))
  }

  const quoteError = quote.error ? explainError(quote.error) : null
  const detail = useMemo(
    () =>
      q
        ? [
            { k: 'Average price', v: formatCents(q.avgPrice) },
            { k: 'You receive', v: action === 'buy' ? formatShares(q.out, side) : formatUsdc(q.out) },
            { k: `Price after (${sideLabel})`, v: `${formatCents(side === 'yes' ? q.priceAfter : 1 - q.priceAfter)} (${q.impact >= 0 ? '+' : ''}${formatPct(q.impact)})` },
            { k: `Minimum at ${formatBps(slippage)} slippage`, v: action === 'buy' ? formatShares(minNet, side) : formatUsdc(minNet) },
          ]
        : [],
    [q, action, side, sideLabel, slippage, minNet],
  )
  // §12 decision 2: every fee, by who takes it. The relayer pays the network in SOL and charges it back in USDC.
  const fees = useMemo(() => {
    if (!q) return []
    const network = q.networkFee ?? 0
    const rows: { k: string; v: string; sub?: boolean; hint?: string }[] = [
      { k: 'pm-AMM fee (2%)', v: formatUsdc(q.poolFee), hint: 'Taken by the market on the USDC leg.' },
      {
        k: `Relayer fee (capped at ${formatUsdc(maxFee)})`,
        v: actions > 1 ? `${formatUsdc(fee)} × ${actions}` : formatUsdc(fee),
        hint: 'Bound into your proof and paid to the Veiled Treasury. The program refuses any fee above the cap.',
      },
      {
        k: q.createsTokenAccount ? 'Network rent: 2 nullifier accounts + 1 token account' : 'Network rent: 2 nullifier accounts',
        v: formatSol(q.networkRentLamports),
        sub: true,
        hint: 'Locked on chain for good, so a note can never be spent twice.',
      },
    ]
    if (q.networkTxLamports !== undefined) rows.push({ k: 'Transaction fees', v: formatSol(q.networkTxLamports), sub: true })
    if (q.networkFee !== undefined) {
      // The sub-rows add up to the fee actually bound into the proof (capped), not to the relayer's quote.
      const part = feeParts(network, fee)
      rows.push({ k: 'Network costs, charged in USDC', v: formatUsdc(part.charged), sub: true })
      if (part.uncharged > 0) {
        rows.push({ k: 'Network costs above the cap, not charged', v: formatUsdc(part.uncharged), sub: true, hint: 'The fee cap protects you; the relayer absorbs the rest.' })
      }
      rows.push({ k: 'Relayer margin', v: formatUsdc(part.margin), sub: true })
    }
    return rows
  }, [q, fee, maxFee, actions])

  const listAsDemoAdmin = () => {
    mockChain.update((s) => {
      s.listed = { ...s.listed, [market.address]: true }
    })
    void qc.invalidateQueries()
  }

  const unlistedNotice = (
    <Notice tone="info" title={UNLISTED_LABEL}>
      <span data-testid="unlisted-notice">{UNLISTED_WHY}</span>
      {mode === 'mock' && (
        <span className="mt-2 block">
          <Button size="sm" variant="ghost" className="-ml-2 text-lamp" onClick={listAsDemoAdmin}>
            Demo: vet and list it as the admin
          </Button>
        </span>
      )}
    </Notice>
  )

  return (
    <HandPanel title="Trade privately" className={className}>
      {foreign ? (
        <Notice tone="info" title="Veiled cannot trade this market.">
          It settles in a token other than the pool's USDC. Its holders are still public on Radar.
        </Notice>
      ) : dry ? (
        <Notice tone="info" title="This market has no liquidity in its pool.">
          pm-AMM cannot price a trade until someone adds liquidity. Pick another live market.
        </Notice>
      ) : !tradable ? (
        <Notice tone="info" title={status === 'resolved' ? 'This market is resolved.' : 'This market has stopped trading.'}>
          {status === 'resolved'
            ? 'Winning shares redeem at 1 USDC each from your Portfolio.'
            : 'pm-AMM accepts no trades after the end time. It will redeem once resolved.'}
        </Notice>
      ) : sellOnly && unlocked && !heldHere ? (
        unlistedNotice
      ) : (
        <div className="space-y-4">
          {sellOnly && unlistedNotice}
          <Toggle.Root type="single" value={action} onValueChange={(v) => v && setAction(v as 'buy' | 'sell')} aria-label="Buy or sell" className="flex gap-1 rounded-ctl border border-line p-1">
            <SegButton value="buy" disabled={sellOnly}>Buy</SegButton>
            <SegButton value="sell">Sell</SegButton>
          </Toggle.Root>
          <Toggle.Root type="single" value={side} onValueChange={(v) => v && setSide(v as Side)} aria-label="Outcome" className="flex gap-1 rounded-ctl border border-line p-1">
            <SegButton value="yes" tone="yes">
              YES <span className="font-mono font-normal tabular">{formatCents(market.price)}</span>
            </SegButton>
            <SegButton value="no" tone="no">
              NO <span className="font-mono font-normal tabular">{formatCents(1 - market.price)}</span>
            </SegButton>
          </Toggle.Root>

          <div>
            <div className="mb-1.5 flex items-baseline justify-between">
              <label htmlFor={amountId} className="text-caption text-muted">
                {action === 'buy' ? 'Amount (USDC)' : `Shares (${sideLabel})`}
              </label>
              {unlocked && available !== undefined ? (
                <button type="button" onClick={max} className="font-mono text-caption text-lamp hover:underline">
                  {action === 'buy' ? `Private: ${formatUsdc(available)}` : `Held: ${formatShares(available, side)}`}
                </button>
              ) : (
                <span className="font-mono text-caption text-faint">Balance hidden until unlocked</span>
              )}
            </div>
            <div className="flex items-center rounded-ctl border border-line-strong bg-ink-0 focus-within:border-lamp/60">
              <input
                id={amountId}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                aria-invalid={amount === null && input !== ''}
                className="h-12 min-w-0 flex-1 bg-transparent px-3 font-mono text-[1.125rem] tabular text-ivory placeholder:text-faint focus:outline-none"
              />
              <span className="pr-3 font-mono text-caption text-muted">{action === 'buy' ? 'USDC' : sideLabel}</span>
            </div>
            {input !== '' && amount === null && <p className="mt-1 text-caption text-no">Enter a number with at most 6 decimals.</p>}
            {action === 'buy' && listed && (
              <p className={cn('mt-1 text-caption', overCap ? 'text-no' : 'text-faint')} data-testid="buy-cap">
                {overCap
                  ? `Too large for a private buy here. The most is ${formatUsdc(buyCap + fee)}: ${capPct}% of this market's liquidity, plus the relayer fee.`
                  : `Largest private buy here: ${formatUsdc(buyCap + fee)} (${capPct}% of the market's liquidity).`}
              </p>
            )}
            {belowFee && <p className="mt-1 text-caption text-no">Enter more than {formatUsdc(fee, { unit: false })} (the relayer fee).</p>}
            {proceedsBelowFee && <p className="mt-1 text-caption text-no">This sale would not cover the {formatUsdc(fee)} relayer fee. Sell more shares.</p>}
            {tooMuch && (
              <p className="mt-1 text-caption text-no">
                More than you hold privately.{' '}
                {action === 'buy' && (
                  <Link to="/portfolio#deposit" className="text-lamp underline">
                    Deposit
                  </Link>
                )}
              </p>
            )}
          </div>

          {selection?.kind === 'split' && !tooMuch && (
            <Notice tone="info" title={`This trade needs ${actions} private actions`}>
              <span data-testid="split-notice">
                {selection.reason === 'more-than-two-notes'
                  ? 'Your balance sits in more than two notes, and one private action spends at most two.'
                  : 'Your notes sit in more than one tree (the pool opens a new tree when one fills up), and one private action spends notes of one tree.'}{' '}
                They run one after another, each with its own proof and relayer fee ({formatUsdc(fee * actions)} in all).
              </span>
            </Notice>
          )}

          <div className="rounded-ctl border border-line bg-ink-0/40 p-3" aria-live="polite">
            <div className="mb-2 flex items-center justify-between">
              <p className="font-mono text-tag uppercase text-muted">Quote</p>
              <Popover.Root>
                <Popover.Trigger className="inline-flex h-8 items-center gap-1 rounded-ctl px-2 text-caption text-muted hover:bg-white/5 hover:text-ivory" aria-label={`Slippage ${formatBps(slippage)}, change`}>
                  <Settings2 aria-hidden className="h-3.5 w-3.5" /> {formatBps(slippage)}
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-panel border border-line-strong bg-ink-2 p-3 shadow-dialog">
                    <p className="mb-2 text-body-sm text-ivory">Slippage limit</p>
                    <p className="mb-3 text-caption text-muted">If the price moves more than this before the trade lands, it does not happen and your notes are not spent.</p>
                    <Toggle.Root type="single" value={String(slippage)} onValueChange={(v) => v && setSlippage(Number(v))} className="flex gap-1">
                      {SLIPPAGE.map((s) => (
                        <Toggle.Item key={s} value={String(s)} className="h-9 flex-1 rounded-ctl border border-line text-caption text-text data-[state=on]:border-lamp data-[state=on]:text-lamp">
                          {formatBps(s)}
                        </Toggle.Item>
                      ))}
                    </Toggle.Root>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </div>
            {quoteError ? (
              <p className="text-body-sm text-no">{quoteError.title}</p>
            ) : !q || !amount ? (
              <p className="text-body-sm text-muted">
                {sideLabel} is {formatCents(sidePrice)}. Enter an amount to see the exact quote from the pm-AMM curve.
              </p>
            ) : (
              <div className={cn('transition-opacity', !fresh && 'opacity-60')}>
                <dl className="space-y-1.5">
                  {detail.map((d) => (
                    <div key={d.k} className="flex justify-between gap-4 text-body-sm">
                      <dt className="text-muted">{d.k}</dt>
                      <dd className="font-mono tabular text-ivory">{d.v}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mb-1.5 mt-3 border-t border-line pt-3 font-mono text-tag uppercase text-muted" id={`${amountId}-fees`}>Fees</p>
                <dl className="space-y-1.5" aria-labelledby={`${amountId}-fees`} data-testid="fee-breakdown">
                  {fees.map((d) => (
                    <div key={d.k} className={cn('flex justify-between gap-4', d.sub ? 'pl-3 text-caption' : 'text-body-sm')} title={d.hint}>
                      <dt className={d.sub ? 'text-faint' : 'text-muted'}>{d.sub && <span aria-hidden>· </span>}{d.k}</dt>
                      <dd className={cn('shrink-0 whitespace-nowrap font-mono tabular', d.sub ? 'text-muted' : 'text-ivory')}>{d.v}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-caption text-faint">
                  Fees go to the Veiled Treasury, which pays the relayer's network costs in SOL; you never need SOL.
                  {q.local && ' Priced in this browser from the pool curve.'}
                </p>
              </div>
            )}
          </div>

          {!unlocked ? (
            <UnlockGate compact />
          ) : (
            <Button
              variant="primary"
              size="lg"
              className="w-full"
              disabled={busy || !q || !fresh || !amount || tooMuch || belowFee || proceedsBelowFee || overCap || (action === 'buy' && !listed) || !!quoteError}
              onClick={() => void submit()}
            >
              {busy ? 'Working…' : `${action === 'buy' ? 'Buy' : 'Sell'} ${sideLabel} privately`}
            </Button>
          )}

          {run.state.status !== 'idle' && <ProofProgress steps={runSteps} state={run.state} />}
          {error && (
            <Notice tone={error.code === 'slippage' ? 'warn' : 'error'} title={error.title} detail={error.detail}>
              {error.next}
            </Notice>
          )}
          {result && <Receipt result={result.r} mine={result.mine} />}
          <p className="text-caption text-muted">
            Your wallet does not sign this trade. A relayer submits it; the chain records the Veiled pool as the trader.
          </p>
        </div>
      )}
    </HandPanel>
  )
}
