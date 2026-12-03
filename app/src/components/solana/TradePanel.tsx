// The private trade panel of a pm-AMM market: buy or sell YES/NO with a quote, the fee breakdown, the buy cap,
// proof progress and the receipt.
//
// NEAR-origin: web/src/components/TradePanel.tsx, re-skinned in this app's design system and wired to this app's
// vault, quote reader and engine. Same rules: BUY only in listed markets and within the buy cap, SELL/REDEEM always,
// the relayer fee never below min_fee nor above max_fee, and a split order says how many private actions it needs.
import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import * as Popover from '@radix-ui/react-popover';
import * as Toggle from '@radix-ui/react-toggle-group';
import { Settings2 } from 'lucide-react';
import { KIND, USDC_ASSET } from '@veiled/sdk/constants';
import { FEATURES } from '@/lib/solana/config';
import { boundFee, DEFAULT_MAX_BUY_BPS, maxPrivateBuy, openForPrivateBuy, SUNSET_LABEL, SUNSET_WHY, UNLISTED_LABEL, UNLISTED_WHY } from '@/lib/solana/listing';
import { minOutput } from '@/lib/solana/pmamm-math';
import type { Market } from '@/lib/solana/types';
import { cn } from '@/lib/solana/cn';
import { explainError, type Explained } from '@/lib/solana/errors';
import { formatBps, formatCents, formatPct, formatShares, formatUsdc, fromMicro, parseAmount } from '@/lib/solana/format';
import type { ActionResult, StepId } from '@/lib/solana/engine';
import { usePrivateConfig } from '@/lib/solana/mode';
import { selectInputs } from '@/lib/solana/selection';
import { useVault } from '@/lib/solana/vault';
import { useQuote } from '@/lib/solana/market-hooks';
import { marketStatus } from './market-bits';
import { Button, HandPanel, Notice } from './primitives';
import { ProofProgress, tradeSteps, useRun } from './ProofProgress';
import { Receipt } from './Receipt';
import { UnlockGate } from './UnlockGate';

const SLIPPAGE = [50, 100, 200, 500];

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function SegButton({ value, children, tone, disabled }: { value: string; children: React.ReactNode; tone?: 'yes' | 'no'; disabled?: boolean }) {
  return (
    <Toggle.Item
      value={value}
      disabled={disabled}
      className={cn(
        'flex h-11 flex-1 items-center justify-center gap-2 rounded-lg text-sm font-semibold text-surface-400 transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-50',
        tone === 'yes' && 'data-[state=on]:bg-yes-500/15 data-[state=on]:text-yes-300',
        tone === 'no' && 'data-[state=on]:bg-no-500/15 data-[state=on]:text-no-300',
        !tone && 'data-[state=on]:bg-white/[0.07] data-[state=on]:text-white',
      )}
    >
      {children}
    </Toggle.Item>
  );
}

export function TradePanel({ market, className }: { market: Market; className?: string }) {
  const vault = useVault();
  const cfg = usePrivateConfig();
  const now = Math.floor(Date.now() / 1000);
  const [action, setAction] = useState<'buy' | 'sell'>('buy');
  const [side, setSide] = useState<'yes' | 'no'>('yes');
  const [input, setInput] = useState('');
  const [slippage, setSlippage] = useState(100);
  const [error, setError] = useState<Explained | null>(null);
  const [result, setResult] = useState<{ r: ActionResult; mine: { label: string; value: string }[] } | null>(null);
  const run = useRun();
  const amountId = useId();

  const status = marketStatus(market, now);
  const open = status === 'live' || status === 'closing';
  const foreign = open && market.tradable === false;
  const dry = open && !foreign && !market.pool && market.liquidity === 0;
  const tradable = open && !foreign && !dry;
  // pm-AMM sunset (FEATURES.pmamm off): no new private buys; shares already held still sell here and redeem on Portfolio.
  const listed = FEATURES.pmamm && openForPrivateBuy(market);
  const closedLabel = FEATURES.pmamm ? UNLISTED_LABEL : SUNSET_LABEL;
  const closedWhy = FEATURES.pmamm ? UNLISTED_WHY : SUNSET_WHY;
  const heldHere = vault.snapshot?.positions.some((p) => p.marketId === market.marketId && p.shares > 0n) ?? false;
  const sellOnly = tradable && !listed;
  useEffect(() => {
    if (sellOnly && action === 'buy') setAction('sell');
  }, [sellOnly, action]);
  const amount = parseAmount(input);
  const debounced = useDebounced(amount, 250);
  const quote = useQuote(tradable && debounced && debounced > 0 ? { market: market.address, action, side, amount: debounced, slippageBps: slippage, marketData: market } : null);
  const q = quote.data;
  const fresh = amount === debounced && !quote.isFetching;
  const maxFee = Math.min(q?.maxFee ?? cfg?.maxFee ?? 1_000_000, 1_000_000);
  const fee = boundFee(q?.relayerFee, cfg ? { minFee: cfg.minFee, maxFee } : undefined);
  const buyCap = q?.buyCap ?? maxPrivateBuy(market, cfg);
  const capPct = ((cfg?.maxBuyBps ?? DEFAULT_MAX_BUY_BPS) / 100).toFixed(0);
  const overCap = action === 'buy' && amount !== null && amount > 0 && amount - fee > buyCap;
  const steps = tradeSteps(market.registered);
  const [runSteps, setRunSteps] = useState<StepId[]>(steps);

  const position = vault.snapshot?.positions.find((p) => p.marketId === market.marketId && p.side === side);
  const available = action === 'buy' ? vault.snapshot?.balance : position?.shares;
  const unlocked = vault.status === 'ready' && !!vault.snapshot;
  const tooMuch = unlocked && amount !== null && available !== undefined && BigInt(amount) > available;
  const belowFee = amount !== null && amount > 0 && amount <= fee && action === 'buy';
  const grossOut = q ? (action === 'sell' ? q.out + q.relayerFee : q.out) : 0;
  const minOut = q ? (q.minOutput && !q.local ? q.minOutput : minOutput(grossOut, slippage)) : 0;
  const minNet = action === 'sell' ? Math.max(minOut - fee, 0) : minOut;
  const proceedsBelowFee = action === 'sell' && !!q && amount !== null && amount > 0 && minOut <= fee;
  const busy = run.state.status === 'running';

  const selection = useMemo(() => {
    if (!unlocked || !vault.snapshot || amount === null || amount <= 0) return null;
    const cls = action === 'buy' ? { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 } : { kind: KIND.SHARES, asset: BigInt(market.marketId), sub: side === 'yes' ? 1 : 2 };
    try {
      return selectInputs(vault.snapshot.notes, cls, BigInt(amount), { minPart: action === 'buy' ? BigInt(fee) : 0n });
    } catch {
      return null;
    }
  }, [unlocked, vault.snapshot, amount, action, market.marketId, side, fee]);
  const actions = selection?.kind === 'split' ? selection.parts.length : 1;

  const sideLabel = side === 'yes' ? 'YES' : 'NO';
  const sidePrice = side === 'yes' ? market.price : 1 - market.price;

  const submit = async () => {
    if (!q || amount === null) return;
    setError(null);
    setResult(null);
    setRunSteps(steps);
    run.start(steps);
    try {
      const r = await vault.trade({ market: tradeMarket(market), action, side, amount: BigInt(amount), minOutput: BigInt(Math.max(minOut, 1)), fee: BigInt(fee) }, run.on);
      run.finish(true);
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
      });
      setInput('');
    } catch (e) {
      run.finish(false);
      setError(explainError(e));
    }
  };

  // Back to an empty form after a finished trade (the receipt and the finished progress go).
  const done = () => {
    run.reset();
    setResult(null);
    setError(null);
  };

  const max = () => {
    if (available === undefined) return;
    setInput(String(fromMicro(available)));
  };

  const quoteError = quote.error ? explainError(quote.error) : null;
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
  );
  const fees = useMemo(() => {
    if (!q) return [];
    return [
      { k: 'pm-AMM fee (2%)', v: formatUsdc(q.poolFee), sub: false },
      { k: `Relayer fee (capped at ${formatUsdc(maxFee)})`, v: actions > 1 ? `${formatUsdc(fee)} × ${actions}` : formatUsdc(fee), sub: false },
      { k: q.createsTokenAccount ? 'Network rent: 2 nullifier accounts + 1 token account' : 'Network rent: 2 nullifier accounts', v: `${(q.networkRentLamports / 1e9).toFixed(4)} SOL`, sub: true },
    ];
  }, [q, fee, maxFee, actions]);

  return (
    <HandPanel title="Trade privately" className={className}>
      {result ? (
        // A finished trade: what happened, then one way back to the form.
        <div className="space-y-4" data-testid="trade-done">
          <ProofProgress steps={runSteps} state={run.state} />
          <Receipt result={result.r} mine={result.mine} />
          <Button variant="primary" size="lg" className="w-full" onClick={done}>
            Done
          </Button>
        </div>
      ) : foreign ? (
        <Notice tone="info" title="Veiled cannot trade this market.">
          It settles in a token other than the pool&apos;s USDC.{FEATURES.pmamm && ' Its holders are still public on Radar.'}
        </Notice>
      ) : dry ? (
        <Notice tone="info" title="This market has no liquidity in its pool.">
          pm-AMM cannot price a trade until someone adds liquidity. Pick another live market.
        </Notice>
      ) : !tradable ? (
        <Notice tone="info" title={status === 'resolved' ? 'This market is resolved.' : 'This market has stopped trading.'}>
          {status === 'resolved' ? 'Winning shares redeem at 1 USDC each from your Portfolio.' : 'pm-AMM accepts no trades after the end time. It will redeem once resolved.'}
        </Notice>
      ) : sellOnly && unlocked && !heldHere ? (
        <Notice tone="info" title={closedLabel}>
          <span data-testid="unlisted-notice">{closedWhy}</span>
        </Notice>
      ) : (
        <div className="space-y-4">
          {sellOnly && (
            <Notice tone="info" title={closedLabel}>
              <span data-testid="unlisted-notice">{closedWhy}</span>
            </Notice>
          )}
          <Toggle.Root type="single" value={action} onValueChange={(v) => v && setAction(v as 'buy' | 'sell')} aria-label="Buy or sell" className="flex gap-1 rounded-lg border border-white/10 p-1">
            <SegButton value="buy" disabled={sellOnly}>Buy</SegButton>
            <SegButton value="sell">Sell</SegButton>
          </Toggle.Root>
          <Toggle.Root type="single" value={side} onValueChange={(v) => v && setSide(v as 'yes' | 'no')} aria-label="Outcome" className="flex gap-1 rounded-lg border border-white/10 p-1">
            <SegButton value="yes" tone="yes">
              YES <span className="font-mono font-normal tabular-nums">{formatCents(market.price)}</span>
            </SegButton>
            <SegButton value="no" tone="no">
              NO <span className="font-mono font-normal tabular-nums">{formatCents(1 - market.price)}</span>
            </SegButton>
          </Toggle.Root>

          <div>
            <div className="mb-1.5 flex items-baseline justify-between">
              <label htmlFor={amountId} className="text-xs text-surface-400">
                {action === 'buy' ? 'Amount (USDC)' : `Shares (${sideLabel})`}
              </label>
              {unlocked && available !== undefined ? (
                <button type="button" onClick={max} className="font-mono text-xs text-brand-300 hover:underline">
                  {action === 'buy' ? `Private: ${formatUsdc(available)}` : `Held: ${formatShares(available, side)}`}
                </button>
              ) : (
                <span className="font-mono text-xs text-surface-500">Balance hidden until unlocked</span>
              )}
            </div>
            <div className="flex items-center rounded-lg border border-white/15 bg-surface-950 focus-within:border-brand-400/60">
              <input
                id={amountId}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                aria-invalid={amount === null && input !== ''}
                className="h-12 min-w-0 flex-1 bg-transparent px-3 font-mono text-lg tabular-nums text-white placeholder:text-surface-600 focus:outline-none"
              />
              <span className="pr-3 font-mono text-xs text-surface-400">{action === 'buy' ? 'USDC' : sideLabel}</span>
            </div>
            {input !== '' && amount === null && <p className="mt-1 text-xs text-no-400">Enter a number with at most 6 decimals.</p>}
            {action === 'buy' && listed && (
              <p className={cn('mt-1 text-xs', overCap ? 'text-no-400' : 'text-surface-500')} data-testid="buy-cap">
                {overCap
                  ? `Too large for a private buy here. The most is ${formatUsdc(buyCap + fee)}: ${capPct}% of this market's liquidity, plus the relayer fee.`
                  : `Largest private buy here: ${formatUsdc(buyCap + fee)} (${capPct}% of the market's liquidity).`}
              </p>
            )}
            {belowFee && <p className="mt-1 text-xs text-no-400">Enter more than {formatUsdc(fee, { unit: false })} (the relayer fee).</p>}
            {proceedsBelowFee && <p className="mt-1 text-xs text-no-400">This sale would not cover the {formatUsdc(fee)} relayer fee. Sell more shares.</p>}
            {tooMuch && (
              <p className="mt-1 text-xs text-no-400">
                More than you hold privately.{' '}
                {action === 'buy' && (
                  <Link to="/portfolio#deposit" className="text-brand-300 underline">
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

          <div className="rounded-lg border border-white/10 bg-surface-950/40 p-3" aria-live="polite">
            <div className="mb-2 flex items-center justify-between">
              <p className="font-mono text-xs uppercase tracking-wider text-surface-400">Quote</p>
              <Popover.Root>
                <Popover.Trigger className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-surface-400 hover:bg-white/5 hover:text-white" aria-label={`Slippage ${formatBps(slippage)}, change`}>
                  <Settings2 aria-hidden className="h-3.5 w-3.5" /> {formatBps(slippage)}
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="end" sideOffset={6} className="z-50 w-64 rounded-xl border border-white/15 bg-surface-800 p-3 shadow-2xl">
                    <p className="mb-2 text-sm text-white">Slippage limit</p>
                    <p className="mb-3 text-xs text-surface-400">If the price moves more than this before the trade lands, it does not happen and your notes are not spent.</p>
                    <Toggle.Root type="single" value={String(slippage)} onValueChange={(v) => v && setSlippage(Number(v))} className="flex gap-1">
                      {SLIPPAGE.map((s) => (
                        <Toggle.Item key={s} value={String(s)} className="h-9 flex-1 rounded-md border border-white/10 text-xs text-surface-200 data-[state=on]:border-brand-400 data-[state=on]:text-brand-300">
                          {formatBps(s)}
                        </Toggle.Item>
                      ))}
                    </Toggle.Root>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </div>
            {quoteError ? (
              <p className="text-sm text-no-400">{quoteError.title}</p>
            ) : !q || !amount ? (
              <p className="text-sm text-surface-400">
                {sideLabel} is {formatCents(sidePrice)}. Enter an amount to see the exact quote from the pm-AMM curve.
              </p>
            ) : (
              <div className={cn('transition-opacity', !fresh && 'opacity-60')}>
                <dl className="space-y-1.5">
                  {detail.map((d) => (
                    <div key={d.k} className="flex justify-between gap-4 text-sm">
                      <dt className="text-surface-400">{d.k}</dt>
                      <dd className="font-mono tabular-nums text-white">{d.v}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mb-1.5 mt-3 border-t border-white/10 pt-3 font-mono text-xs uppercase tracking-wider text-surface-400" id={`${amountId}-fees`}>Fees</p>
                <dl className="space-y-1.5" aria-labelledby={`${amountId}-fees`} data-testid="fee-breakdown">
                  {fees.map((d) => (
                    <div key={d.k} className={cn('flex justify-between gap-4', d.sub ? 'pl-3 text-xs' : 'text-sm')}>
                      <dt className={d.sub ? 'text-surface-500' : 'text-surface-400'}>{d.sub && <span aria-hidden>· </span>}{d.k}</dt>
                      <dd className={cn('shrink-0 whitespace-nowrap font-mono tabular-nums', d.sub ? 'text-surface-400' : 'text-white')}>{d.v}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-xs text-surface-500">
                  Fees go to the Veiled Treasury, which pays the relayer&apos;s network costs in SOL; you never need SOL.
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
          <p className="text-xs text-surface-400">Your wallet does not sign this trade. A relayer submits it; the chain records the Veiled pool as the trader.</p>
        </div>
      )}
    </HandPanel>
  );
}

/** The market in the shape the engine takes it (a pm-AMM market, always binary). */
export function tradeMarket(m: Market) {
  return {
    address: m.address,
    marketId: m.marketId,
    name: m.name,
    registered: m.registered,
    listed: m.listed,
    endTs: m.endTs,
    price: m.price,
    liquidity: m.liquidity,
  };
}
