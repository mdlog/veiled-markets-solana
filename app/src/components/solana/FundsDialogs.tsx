// Deposit and withdraw dialogs: move USDC between the wallet and the private balance.
//
// NEAR-origin: web/src/components/FundsDialogs.tsx, re-skinned in this app's design system. The funds checks, the
// devnet faucet and the simulation are the same (lib/solana/deposit-tx.ts); the vault is this app's.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Lock } from 'lucide-react';
import { KIND, USDC_ASSET } from '@veiled/sdk/constants';
import { ACTION_RENT_LAMPORTS, formatSol } from '@/lib/solana/fees';
import { boundFee, MAX_FEE_CEILING } from '@/lib/solana/listing';
import { selectInputs } from '@/lib/solana/selection';
import { explainError, type Explained } from '@/lib/solana/errors';
import { formatUsdc, fromMicro, parseAmount } from '@/lib/solana/format';
import type { ActionResult } from '@/lib/solana/engine';
import { usePrivateConfig } from '@/lib/solana/mode';
import { useVault } from '@/lib/solana/vault';
import { RPC_URL } from '@/lib/solana/config';
import { confirmSignature, requestTestUsdc, usdcName } from '@/lib/solana/deposit-tx';
import { closeDeposit, useDepositPrompt } from '@/lib/solana/deposit-prompt';
import { standardDeposits, usePoolActivity } from '@/lib/solana/deposit-privacy';
import { invalidatePublicBalances, readPublicBalances, type PublicBalances } from '@/lib/solana/wallet';
import { Address } from './Address';
import { DepositCrowd, StandardAmounts, WaitAdvice } from './DepositPrivacy';
import { Dialog } from './Dialog';
import { Button, Notice } from './primitives';
import { DEPOSIT_STEPS, ProofProgress, useRun, WITHDRAW_STEPS } from './ProofProgress';
import { Receipt } from './Receipt';

function AmountField({ id, value, onChange, unit, hint }: { id: string; value: string; onChange: (v: string) => void; unit: string; hint?: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between">
        <label htmlFor={id} className="text-xs text-surface-400">Amount</label>
        {hint}
      </div>
      <div className="flex items-center rounded-xl border border-white/15 bg-surface-950 focus-within:border-brand-400/60">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-12 min-w-0 flex-1 bg-transparent px-3 font-mono text-lg tabular-nums text-white placeholder:text-surface-600 focus:outline-none"
        />
        <span className="pr-3 font-mono text-xs text-surface-400">{unit}</span>
      </div>
    </div>
  );
}

function TwoSides({ chain, mine }: { chain: React.ReactNode; mine: React.ReactNode }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-xl border border-sky-400/20 bg-sky-400/[0.03] p-3">
        <p className="mb-1.5 font-mono text-xs uppercase tracking-wider text-sky-300">The chain will show</p>
        <div className="text-sm text-surface-200">{chain}</div>
      </div>
      <div className="rounded-xl border border-brand-400/20 bg-brand-400/[0.04] p-3">
        <p className="mb-1.5 font-mono text-xs uppercase tracking-wider text-brand-300">Only you get</p>
        <div className="text-sm text-surface-200">{mine}</div>
      </div>
    </div>
  );
}

/**
 * The end of a deposit or a withdrawal: the private balance as the vault rescans for the new note (it keeps rescanning
 * in the background until the notes change), then one clear way out. `before` is the balance when the action started.
 */
export function FundsDone({ before, label = 'Done', onDone }: { before: bigint | null; label?: string; onDone: () => void }) {
  const vault = useVault();
  const now = vault.snapshot?.balance ?? null;
  const updated = now !== null && now !== before;
  return (
    <div className="space-y-3">
      <p role="status" data-testid="balance-update" data-updated={updated ? 'true' : 'false'} className="rounded-xl border border-yes-400/25 bg-yes-400/[0.06] px-3 py-2.5 text-sm text-surface-200">
        {now === null ? (
          'Your private balance is locked: unlock it to see the new total.'
        ) : updated ? (
          <>
            Private balance: <span className="font-mono text-white">{formatUsdc(now)}</span>
          </>
        ) : (
          'Updating your private balance…'
        )}
      </p>
      <Button variant="primary" size="lg" className="w-full" onClick={onDone}>
        {label}
      </Button>
    </div>
  );
}

/** SOL a deposit needs: the network fee, plus the one-time rent of the Depositor record (25 bytes) on a first deposit. */
export const DEPOSIT_SOL_LAMPORTS = 1_100_000n;

export function DepositDialog({
  open,
  onOpenChange,
  initialAmount = null,
  reason = null,
  raised = false,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Prefill (micro-USDC): "Deposit X USDC privately first" from a trade ticket. */
  initialAmount?: bigint | null;
  /** What the deposit is for ("for this trade"); the dialog then offers to go back to it. */
  reason?: string | null;
  /** Over the app's own overlays (a ticket in a modal, such as the parlay checkout). */
  raised?: boolean;
}) {
  const vault = useVault();
  const cfg = usePrivateConfig();
  const [input, setInput] = useState('');
  const [error, setError] = useState<Explained | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [before, setBefore] = useState<bigint | null>(null);
  const run = useRun();
  const id = 'deposit-amount';
  const amount = parseAmount(input);
  const over = cfg && amount !== null && amount > cfg.maxDeposit;
  const under = cfg && amount !== null && amount > 0 && amount < cfg.minDeposit;
  const busy = run.state.status === 'running';
  const cluster = cfg?.cluster ?? 'devnet';
  const token = usdcName(cluster);
  const devnet = cluster === 'devnet';
  const wallet = vault.wallet;
  // The wallet's public mUSDC and SOL, read from the Solana RPC before anything is signed.
  const [funds, setFunds] = useState<PublicBalances | null>(null);
  const [fundsError, setFundsError] = useState(false);
  const [faucet, setFaucet] = useState<'idle' | 'busy' | 'done' | 'blocked' | string>('idle');
  const readFunds = useCallback(
    async (fresh = false) => {
      if (!wallet) return;
      if (fresh) invalidatePublicBalances(wallet);
      try {
        setFunds(await readPublicBalances(wallet));
        setFundsError(false);
      } catch {
        setFundsError(true);
      }
    },
    [wallet],
  );
  useEffect(() => {
    if (!open) return;
    void readFunds(true);
    if (initialAmount !== null && initialAmount > 0n) setInput(String(fromMicro(initialAmount)));
  }, [open, initialAmount, readFunds]);

  const lowUsdc = funds !== null && amount !== null && amount > 0 && BigInt(amount) > funds.usdc;
  const lowSol = funds !== null && funds.lamports < DEPOSIT_SOL_LAMPORTS;
  // Privacy: the standard amounts the pool's bounds allow, and how busy the pool is (public counts, no wallet sent).
  const presets = useMemo(() => (cfg ? standardDeposits(BigInt(cfg.minDeposit), BigInt(cfg.maxDeposit)) : []), [cfg]);
  const activity = usePoolActivity(open);
  // This wallet's own deposits, from its notes (null while the balance is locked): the pool's counts include them.
  const history = vault.snapshot?.history;
  const ownDeposits = useMemo(() => (history ? history.filter((h) => h.kind === 'deposit').map((h) => ({ t: h.t, amount: h.usdc })) : null), [history]);
  const getTestUsdc = async () => {
    if (!wallet) return;
    setFaucet('busy');
    try {
      const r = await requestTestUsdc(wallet);
      await confirmSignature(RPC_URL, r.signature);
      setFaucet('done');
      await readFunds(true);
    } catch (e) {
      setFaucet(e instanceof TypeError ? 'blocked' : explainError(e).title);
    }
  };

  const submit = async () => {
    if (!amount) return;
    setError(null);
    setResult(null);
    setBefore(vault.snapshot?.balance ?? null);
    run.start(DEPOSIT_STEPS);
    try {
      const r = await vault.deposit(BigInt(amount), run.on);
      run.finish(true);
      setResult(r);
      setInput('');
      if (wallet) invalidatePublicBalances(wallet);
    } catch (e) {
      run.finish(false);
      setError(explainError(e));
    }
  };

  const handleOpenChange = (o: boolean) => {
    if (busy) return;
    onOpenChange(o);
    if (!o) {
      run.reset();
      setResult(null);
      setError(null);
      setInput('');
      setFaucet('idle');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      locked={busy}
      raised={raised}
      title="Deposit USDC"
      description="Move USDC from your wallet into your private balance."
    >
      <div className="space-y-4">
        {cfg?.depositsPaused && <Notice tone="warn" title="Deposits are paused.">Trades and withdrawals still work. Try again later.</Notice>}
        {reason && (
          <Notice tone="info" title={`Deposit ${initialAmount ? formatUsdc(initialAmount) : 'USDC'} privately first`}>
            {reason} A deposit is public and separate: it is signed by your wallet, then the trade spends only private notes.
          </Notice>
        )}
        {wallet && (
          <div className="rounded-xl border border-white/10 bg-surface-950/50 px-3 py-2.5 text-sm">
            <p data-testid="wallet-usdc" className="text-surface-200">
              Your wallet holds{' '}
              <span className="font-mono text-white">{funds ? `${formatUsdc(funds.usdc, { unit: false })} ${token}` : fundsError ? `unknown ${token}` : `… ${token}`}</span>{' '}
              (public).
              {faucet === 'done' && <span className="ml-1 text-yes-400">The pm-AMM devnet faucet sent test {token} to this wallet.</span>}
            </p>
            <p data-testid="wallet-sol" className="mt-1 text-xs text-surface-400">
              SOL for the network fee: <span className="font-mono">{funds ? formatSol(Number(funds.lamports)) : '…'}</span>
              {' · '}Private balance: <span className="font-mono" data-testid="deposit-private-balance">{vault.snapshot ? formatUsdc(vault.snapshot.balance) : 'locked'}</span>
            </p>
          </div>
        )}
        <AmountField
          id={id}
          value={input}
          onChange={setInput}
          unit="USDC"
          hint={cfg && <span className="font-mono text-xs text-surface-400">{formatUsdc(cfg.minDeposit, { unit: false })} to {formatUsdc(cfg.maxDeposit)}</span>}
        />
        {!result && <StandardAmounts amounts={presets} selected={amount ? BigInt(amount) : null} onPick={(a) => setInput(String(fromMicro(a)))} />}
        {over && <p className="text-xs text-no-400">One deposit can be at most {formatUsdc(cfg.maxDeposit)}.</p>}
        {under && <p className="text-xs text-no-400">One deposit must be at least {formatUsdc(cfg.minDeposit)}.</p>}
        {lowUsdc && funds && (
          <p className="text-xs text-no-400" data-testid="deposit-reason">
            Your wallet holds {formatUsdc(funds.usdc, { unit: false })} {token}, less than this deposit.
          </p>
        )}
        {lowSol && (
          <p className="text-xs text-no-400" data-testid="deposit-reason-sol">
            Your wallet needs a little {devnet ? 'devnet ' : ''}SOL for the network fee. About {formatSol(Number(DEPOSIT_SOL_LAMPORTS))} covers the fee and the one-time rent of your deposit record.
          </p>
        )}
        {devnet && wallet && funds && (lowUsdc || funds.usdc === 0n) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-surface-400">
            <span>No test {token}?</span>
            <button
              type="button"
              onClick={() => void getTestUsdc()}
              disabled={faucet === 'busy'}
              className="rounded-lg bg-white/[0.05] px-2.5 py-1 text-surface-200 transition-colors hover:bg-white/[0.08] disabled:opacity-50"
            >
              {faucet === 'busy' ? 'Asking the faucet…' : 'Get test mUSDC'}
            </button>
            {faucet === 'blocked' && <span>This browser could not reach the faucet; use the pm-AMM devnet app.</span>}
            {faucet !== 'idle' && faucet !== 'busy' && faucet !== 'done' && faucet !== 'blocked' && <span className="text-no-400">{faucet}</span>}
          </div>
        )}
        {!result && <DepositCrowd amount={amount ? BigInt(amount) : null} activity={activity} own={ownDeposits} />}
        <TwoSides
          chain={<>Your wallet deposited {amount ? formatUsdc(amount) : 'this amount'} into the Veiled pool. Deposits are public.</>}
          mine={<>A private note for {amount ? formatUsdc(amount) : 'the amount'}, readable only with your keys.</>}
        />
        <p className="text-xs text-surface-400">
          Your wallet is screened first, then signs one deposit transaction. Only this wallet can ever withdraw this money.
        </p>
        {result ? (
          <>
            <WaitAdvice />
            <FundsDone before={before} label={reason ? 'Back to your trade' : 'Done'} onDone={() => handleOpenChange(false)} />
          </>
        ) : (
          <Button
            variant="primary"
            size="lg"
            className="w-full"
            disabled={!amount || !!over || !!under || lowUsdc || lowSol || busy || cfg?.depositsPaused}
            onClick={() => void submit()}
          >
            {busy ? 'Working…' : 'Deposit'}
          </Button>
        )}
        {run.state.status !== 'idle' && <ProofProgress steps={DEPOSIT_STEPS} state={run.state} />}
        {error && <Notice tone="error" title={error.title} detail={error.detail}>{error.next}</Notice>}
        {result && <Receipt result={result} mine={[{ label: 'Added to your private balance', value: 'Deposit confirmed' }]} />}
      </div>
    </Dialog>
  );
}

/** The one Deposit dialog a trade ticket opens ("Deposit X USDC privately first"), mounted once in App. */
export function DepositPromptHost() {
  const prompt = useDepositPrompt();
  return <DepositDialog open={prompt.open} onOpenChange={(o) => !o && closeDeposit()} initialAmount={prompt.amount} reason={prompt.reason} raised />;
}

export function WithdrawDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const vault = useVault();
  const cfg = usePrivateConfig();
  const [input, setInput] = useState('');
  const [error, setError] = useState<Explained | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [before, setBefore] = useState<bigint | null>(null);
  const run = useRun();
  const id = 'withdraw-amount';
  const amount = parseAmount(input);
  const fee = boundFee(cfg?.minFee, cfg);
  const maxFee = Math.min(cfg?.maxFee ?? MAX_FEE_CEILING, MAX_FEE_CEILING);
  const balance = vault.snapshot?.balance ?? 0n;
  // One private action spends up to two notes of one tree; a larger withdrawal runs as several.
  const selection = useMemo(() => {
    if (!vault.snapshot || amount === null || amount <= 0) return null;
    return selectInputs(vault.snapshot.notes, { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 }, BigInt(amount), { minPart: BigInt(fee) });
  }, [vault.snapshot, amount, fee]);
  const actions = selection?.kind === 'split' ? selection.parts.length : 1;
  const fees = fee * actions;
  const tooMuch = amount !== null && BigInt(amount) > balance;
  const belowFee = amount !== null && amount > 0 && amount <= fee;
  const busy = run.state.status === 'running';

  const submit = async () => {
    if (!amount) return;
    setError(null);
    setResult(null);
    setBefore(vault.snapshot?.balance ?? null);
    run.start(WITHDRAW_STEPS);
    try {
      const r = await vault.withdraw({ amount: BigInt(amount), fee: BigInt(fee) }, run.on);
      run.finish(true);
      setResult(r);
      setInput('');
    } catch (e) {
      run.finish(false);
      setError(explainError(e));
    }
  };

  const handleOpenChange = (o: boolean) => {
    if (busy) return;
    onOpenChange(o);
    if (!o) {
      run.reset();
      setResult(null);
      setError(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      locked={busy}
      title="Withdraw to your wallet"
      description="Money leaves the pool only to the wallet it came from."
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-surface-950/50 px-3 py-2">
          <span className="flex items-center gap-2 text-xs text-surface-400"><Lock aria-hidden className="h-3.5 w-3.5" /> Recipient (fixed)</span>
          {vault.wallet && <Address value={vault.wallet} copy={false} label="You" />}
        </div>
        <AmountField
          id={id}
          value={input}
          onChange={setInput}
          unit="USDC"
          hint={
            <button type="button" className="font-mono text-xs text-brand-300 hover:underline" onClick={() => setInput(String(fromMicro(balance)))}>
              Private: {formatUsdc(balance)}
            </button>
          }
        />
        {tooMuch && <p className="text-xs text-no-400">More than your private balance.</p>}
        {belowFee && <p className="text-xs text-no-400">Withdraw more than the {formatUsdc(fee)} relayer fee.</p>}
        {amount && !tooMuch && !belowFee && selection?.kind === 'split' ? (
          <Notice tone="info" title={`This withdrawal needs ${actions} private actions`}>
            <span data-testid="split-notice">
              Your notes sit in more than one tree, or in more than two notes, and one private action spends at most two notes of one tree. They run one
              after another, each with its own relayer fee.
            </span>
          </Notice>
        ) : null}
        {amount && !tooMuch && !belowFee ? (
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-surface-400">Relayer fee (capped at {formatUsdc(maxFee)})</dt>
              <dd className="font-mono text-white">{actions > 1 ? `${formatUsdc(fee)} × ${actions}` : formatUsdc(fee)}</dd>
            </div>
            <div className="flex justify-between pl-3 text-xs"><dt className="text-surface-500">· Network rent: 2 nullifier accounts, paid by the relayer</dt><dd className="font-mono text-surface-400">{formatSol(ACTION_RENT_LAMPORTS)}</dd></div>
            <div className="flex justify-between"><dt className="text-surface-400">Arrives in your wallet</dt><dd className="font-mono text-white">{formatUsdc(Math.max(amount - fees, 0))}</dd></div>
          </dl>
        ) : null}
        <TwoSides
          chain={<>The Veiled pool paid {amount && amount > fees ? formatUsdc(amount - fees) : 'an amount'} to your wallet. Withdrawals are public.</>}
          mine={<>Which trades this money came from. Nobody else can tell.</>}
        />
        {result ? (
          <FundsDone before={before} onDone={() => handleOpenChange(false)} />
        ) : (
          <Button variant="primary" size="lg" className="w-full" disabled={!amount || tooMuch || belowFee || busy} onClick={() => void submit()}>
            {busy ? 'Working…' : 'Withdraw'}
          </Button>
        )}
        {run.state.status !== 'idle' && <ProofProgress steps={WITHDRAW_STEPS} state={run.state} />}
        {error && <Notice tone="error" title={error.title} detail={error.detail}>{error.next}</Notice>}
        {result && <Receipt result={result} mine={[{ label: 'Left your private balance', value: 'Withdrawal confirmed' }]} />}
      </div>
    </Dialog>
  );
}
