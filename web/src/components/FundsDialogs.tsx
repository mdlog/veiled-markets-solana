import { Lock } from 'lucide-react'
import { useId, useState } from 'react'
import { ACTION_RENT_LAMPORTS, formatSol } from '@/data/fees'
import { explainError, type Explained } from '@/lib/errors'
import { formatUsdc, fromMicro, parseAmount } from '@/lib/format'
import type { ActionResult } from '@/private/engine'
import { usePrivateConfig } from '@/private/mode'
import { useVault } from '@/private/vault'
import { Address } from './Address'
import { Dialog } from './Dialog'
import { EyeGlyph, VeilGlyph } from './glyphs'
import { Button, Notice } from './primitives'
import { DEPOSIT_STEPS, ProofProgress, useRun, WITHDRAW_STEPS } from './ProofProgress'
import { Receipt } from './Receipt'

function AmountField({ id, value, onChange, unit, hint }: { id: string; value: string; onChange: (v: string) => void; unit: string; hint?: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between">
        <label htmlFor={id} className="text-caption text-muted">Amount</label>
        {hint}
      </div>
      <div className="flex items-center rounded-ctl border border-line-strong bg-ink-0 focus-within:border-lamp/60">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-12 min-w-0 flex-1 bg-transparent px-3 font-mono text-[1.125rem] tabular text-ivory placeholder:text-faint focus:outline-none"
        />
        <span className="pr-3 font-mono text-caption text-muted">{unit}</span>
      </div>
    </div>
  )
}

function TwoSides({ chain, mine }: { chain: React.ReactNode; mine: React.ReactNode }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-ctl border border-day/20 bg-day/[0.03] p-3">
        <p className="mb-1.5 flex items-center gap-1.5 font-mono text-tag uppercase text-day"><EyeGlyph className="h-3 w-3" /> The chain will show</p>
        <div className="text-body-sm text-text">{chain}</div>
      </div>
      <div className="rounded-ctl border border-lamp/20 bg-lamp/[0.04] p-3">
        <p className="mb-1.5 flex items-center gap-1.5 font-mono text-tag uppercase text-lamp"><VeilGlyph className="h-3 w-3" /> Only you get</p>
        <div className="text-body-sm text-text">{mine}</div>
      </div>
    </div>
  )
}

export function DepositDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const [input, setInput] = useState('')
  const [error, setError] = useState<Explained | null>(null)
  const [result, setResult] = useState<ActionResult | null>(null)
  const run = useRun()
  const id = useId()
  const amount = parseAmount(input)
  const over = cfg && amount !== null && amount > cfg.maxDeposit
  const busy = run.state.status === 'running'

  const submit = async () => {
    if (!amount) return
    setError(null)
    setResult(null)
    run.start()
    try {
      const r = await vault.deposit(BigInt(amount), run.on)
      run.finish(true)
      setResult(r)
      setInput('')
    } catch (e) {
      run.finish(false)
      setError(explainError(e))
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (busy) return
        onOpenChange(o)
        if (!o) {
          run.reset()
          setResult(null)
          setError(null)
        }
      }}
      locked={busy}
      title="Deposit USDC"
      description="Move USDC from your wallet into your private balance."
    >
      <div className="space-y-4">
        {cfg?.depositsPaused && (
          <Notice tone="warn" title="Deposits are paused.">Trades and withdrawals still work. Try again later.</Notice>
        )}
        <AmountField id={id} value={input} onChange={setInput} unit="USDC" hint={cfg && <span className="font-mono text-caption text-muted">max {formatUsdc(cfg.maxDeposit)}</span>} />
        {over && <p className="text-caption text-no">One deposit can be at most {formatUsdc(cfg.maxDeposit)}.</p>}
        <TwoSides
          chain={<>Your wallet deposited {amount ? formatUsdc(amount) : 'this amount'} into the Veiled pool. Deposits are public.</>}
          mine={<>A private note for {amount ? formatUsdc(amount) : 'the amount'}, readable only with your keys.</>}
        />
        <p className="text-caption text-muted">
          Your wallet is screened first, then signs one deposit transaction. Only this wallet can ever withdraw this money.
        </p>
        <Button variant="primary" size="lg" className="w-full" disabled={!amount || !!over || busy || cfg?.depositsPaused} onClick={() => void submit()}>
          {busy ? 'Working…' : 'Deposit'}
        </Button>
        {run.state.status !== 'idle' && <ProofProgress steps={DEPOSIT_STEPS} state={run.state} />}
        {error && <Notice tone="error" title={error.title} detail={error.detail}>{error.next}</Notice>}
        {result && <Receipt result={result} mine={[{ label: 'Added to your private balance', value: 'Deposit confirmed' }]} />}
      </div>
    </Dialog>
  )
}

export function WithdrawDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const [input, setInput] = useState('')
  const [error, setError] = useState<Explained | null>(null)
  const [result, setResult] = useState<ActionResult | null>(null)
  const run = useRun()
  const id = useId()
  const amount = parseAmount(input)
  const fee = cfg?.minFee ?? 0
  const balance = vault.snapshot?.balance ?? 0n
  const tooMuch = amount !== null && BigInt(amount) > balance
  const belowFee = amount !== null && amount > 0 && amount <= fee
  const busy = run.state.status === 'running'

  const submit = async () => {
    if (!amount) return
    setError(null)
    setResult(null)
    run.start()
    try {
      const r = await vault.withdraw({ amount: BigInt(amount), fee: BigInt(fee) }, run.on)
      run.finish(true)
      setResult(r)
      setInput('')
    } catch (e) {
      run.finish(false)
      setError(explainError(e))
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (busy) return
        onOpenChange(o)
        if (!o) {
          run.reset()
          setResult(null)
          setError(null)
        }
      }}
      locked={busy}
      title="Withdraw to your wallet"
      description="Money leaves the pool only to the wallet it came from."
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-ctl border border-line bg-ink-0/50 px-3 py-2">
          <span className="flex items-center gap-2 text-caption text-muted"><Lock aria-hidden className="h-3.5 w-3.5" /> Recipient (fixed)</span>
          {vault.wallet && <Address value={vault.wallet} copy={false} label="You" />}
        </div>
        <AmountField
          id={id}
          value={input}
          onChange={setInput}
          unit="USDC"
          hint={
            <button type="button" className="font-mono text-caption text-lamp hover:underline" onClick={() => setInput(String(fromMicro(balance)))}>
              Private: {formatUsdc(balance)}
            </button>
          }
        />
        {tooMuch && <p className="text-caption text-no">More than your private balance.</p>}
        {belowFee && <p className="text-caption text-no">Withdraw more than the {formatUsdc(fee)} relayer fee.</p>}
        {amount && !tooMuch && !belowFee ? (
          <dl className="space-y-1 text-body-sm">
            <div className="flex justify-between"><dt className="text-muted">Relayer fee</dt><dd className="font-mono text-ivory">{formatUsdc(fee)}</dd></div>
            <div className="flex justify-between pl-3 text-caption"><dt className="text-faint">· Network rent: 2 nullifier accounts, paid by the relayer</dt><dd className="font-mono text-muted">{formatSol(ACTION_RENT_LAMPORTS)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Arrives in your wallet</dt><dd className="font-mono text-ivory">{formatUsdc(amount - fee)}</dd></div>
          </dl>
        ) : null}
        <TwoSides
          chain={<>The Veiled pool paid {amount && amount > fee ? formatUsdc(amount - fee) : 'an amount'} to your wallet. Withdrawals are public.</>}
          mine={<>Which trades this money came from. Nobody else can tell.</>}
        />
        <Button variant="primary" size="lg" className="w-full" disabled={!amount || tooMuch || belowFee || busy} onClick={() => void submit()}>
          {busy ? 'Working…' : 'Withdraw'}
        </Button>
        {run.state.status !== 'idle' && <ProofProgress steps={WITHDRAW_STEPS} state={run.state} />}
        {error && <Notice tone="error" title={error.title} detail={error.detail}>{error.next}</Notice>}
        {result && <Receipt result={result} mine={[{ label: 'Left your private balance', value: 'Withdrawal confirmed' }]} />}
      </div>
    </Dialog>
  )
}
