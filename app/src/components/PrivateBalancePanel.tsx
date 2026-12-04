// Portfolio's summary strip: what the portfolio is worth, the private balance (cash) with Deposit and Withdraw, and
// what is waiting to be claimed. Locked, the same strip is veiled and offers the one signature that unlocks it.
//
// NEAR-origin: the NEAR app's PrivateBalancePanel. Portfolio was redesigned on 3 Dec 2026 (one summary strip instead
// of four stat cards, a chart and this panel as its own card); what changed with the chain is unchanged
// (NEAR-PORT §2.5 N-44, N-45, T-5, §4.2 "PrivateBalancePanel → vault + FundsDialogs"):
//   - one collateral (USDC, mUSDC on devnet);
//   - keys from one wallet signature held in memory only by the vault (lib/solana/vault.tsx): no seed backup, the
//     same wallet recovers them in any browser;
//   - deposit and withdraw run in web's FundsDialogs (screening, the mUSDC and SOL checks, simulation, proof progress
//     and the receipt), and the devnet faucet is web's.
import { useState } from 'react'
import { KeyRound, Loader2 } from 'lucide-react'
import { useWalletStore } from '@/lib/store'
import { cn, formatCredits } from '@/lib/utils'
import { RPC_URL, USDC_FAUCET_URL } from '@/lib/solana/config'
import { useVault } from '@/lib/solana/vault'
import { usePrivateConfig } from '@/lib/solana/mode'
import { explainError } from '@/lib/solana/errors'
import { formatUsdc } from '@/lib/solana/format'
import { confirmSignature, requestTestUsdc, usdcName } from '@/lib/solana/deposit-tx'
import { DepositDialog, WithdrawDialog } from './solana/FundsDialogs'
import { Notice, Veil } from './solana/primitives'

const VAULT_STEP: Partial<Record<string, string>> = {
  unlocking: 'Waiting for the wallet signature…',
  syncing: 'Reading your private notes…',
}

function Figure({ label, children, foot }: { label: string; children: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col p-6">
      <p className="text-sm text-surface-400">{label}</p>
      <div className="mt-2 flex min-h-[2.25rem] items-center text-[1.75rem] font-semibold leading-none tracking-tight text-white tabular-nums">
        {children}
      </div>
      {foot && <div className="mt-3 text-xs text-surface-500">{foot}</div>}
    </div>
  )
}

export interface PortfolioTotals {
  /** What the open positions are worth at current prices, in micro-USDC (rows whose value is unknown count 0). */
  positions: number
  /** How many positions can be claimed now, and what the claims pay, in micro-USDC. */
  claimCount: number
  claimAmount: number
}

export function PrivateBalancePanel({ totals, onReviewClaims, className }: {
  totals: PortfolioTotals
  onReviewClaims: () => void
  className?: string
}) {
  const { wallet, refreshBalance } = useWalletStore()
  const vault = useVault()
  const cfg = usePrivateConfig()
  const [depositOpen, setDepositOpen] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [faucet, setFaucet] = useState<'idle' | 'busy' | 'done' | 'blocked' | string>('idle')

  const snap = vault.snapshot
  const unlocked = vault.status === 'ready' && !!snap
  const busy = vault.status === 'unlocking' || vault.status === 'syncing'
  const tokenName = usdcName(cfg?.cluster ?? 'devnet')
  // F-02: notes can sit in several trees once the first one fills up.
  const multiTree = (snap?.trees.length ?? 0) > 1

  const getTestUsdc = async () => {
    if (!wallet.address) return
    setFaucet('busy')
    try {
      const r = await requestTestUsdc(wallet.address)
      await confirmSignature(RPC_URL, r.signature)
      await refreshBalance()
      setFaucet('done')
    } catch (e) {
      // A browser that cannot reach the faucet (network or CORS) gets a link to the pm-AMM app instead.
      setFaucet(e instanceof TypeError ? 'blocked' : explainError(e).title)
    }
  }

  const closed = (setOpen: (o: boolean) => void) => (o: boolean) => {
    setOpen(o)
    if (!o) void refreshBalance()
  }

  const veil = <Veil label="Hidden until unlocked" className="h-8 w-60 max-w-full" />
  const claimable = totals.claimCount > 0

  return (
    <div className={className}>
      <section id="private-balance" aria-label="Portfolio summary" className="glass-card scroll-mt-24 overflow-hidden">
        <div className="grid divide-y divide-white/[0.05] md:grid-cols-3 md:divide-x md:divide-y-0">
          <Figure label="Portfolio value" foot={unlocked ? 'Private cash plus positions at current prices' : undefined}>
            {unlocked ? formatUsdc(snap.balance + BigInt(Math.round(totals.positions))) : veil}
          </Figure>
          <Figure
            label="Private cash"
            foot={unlocked ? (
              <div className="flex gap-2">
                <button
                  onClick={() => setDepositOpen(true)}
                  className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-on-accent transition-colors hover:bg-brand-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
                >
                  Deposit
                </button>
                <button
                  onClick={() => setWithdrawOpen(true)}
                  disabled={snap.balance === 0n}
                  className="rounded-lg border border-white/10 px-4 py-2 text-sm text-surface-200 transition-colors hover:border-white/20 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400 disabled:opacity-50"
                >
                  Withdraw
                </button>
              </div>
            ) : undefined}
          >
            {unlocked ? <span data-testid="private-balance">{formatUsdc(snap.balance)}</span> : veil}
          </Figure>
          <Figure
            label="Claimable"
            foot={unlocked ? (
              claimable ? (
                <button onClick={onReviewClaims} className="text-sm text-yes-400 hover:text-yes-300">
                  Claim {totals.claimCount === 1 ? '1 position' : `${totals.claimCount} positions`}
                </button>
              ) : 'Nothing to claim right now'
            ) : undefined}
          >
            {unlocked ? <span className={cn(claimable ? 'text-yes-400' : 'text-surface-300')}>{formatUsdc(totals.claimAmount)}</span> : veil}
          </Figure>
        </div>

        {!unlocked && (
          <div className="flex flex-col gap-4 border-t border-white/[0.05] p-6 md:flex-row md:items-center md:justify-between">
            <p className="max-w-2xl text-sm text-surface-300" data-testid="locked-note">
              Your balance and positions are private notes that only this wallet can read. Unlocking takes one signature,
              not a transaction; the keys stay in this tab&apos;s memory until you reload.
            </p>
            <button
              onClick={() => void vault.unlock()}
              disabled={busy || !wallet.address}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-brand-500 px-5 py-2.5 text-sm font-medium text-on-accent transition-colors hover:bg-brand-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400 disabled:opacity-60"
            >
              {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <KeyRound aria-hidden className="h-4 w-4" />}
              <span>{busy ? VAULT_STEP[vault.status] : 'Unlock private balance'}</span>
            </button>
          </div>
        )}
      </section>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-surface-500">
        <span>Wallet (public): {formatCredits(wallet.balance.usdcxPublic)} {tokenName}</span>
        {unlocked && (
          <>
            <button
              onClick={getTestUsdc}
              disabled={faucet === 'busy' || !wallet.address}
              className="text-brand-400 hover:text-brand-300 disabled:opacity-50"
            >
              {faucet === 'busy' ? 'Asking the faucet…' : 'Get test mUSDC'}
            </button>
            {faucet === 'done' && <span className="text-yes-400">The devnet faucet sent test mUSDC to this wallet.</span>}
            {faucet === 'blocked' && (
              <span>
                This browser could not reach the faucet; use the{' '}
                <a href={USDC_FAUCET_URL} target="_blank" rel="noopener noreferrer" className="text-brand-400 hover:text-brand-300">pm-AMM devnet app</a>.
              </span>
            )}
            {faucet !== 'idle' && faucet !== 'busy' && faucet !== 'done' && faucet !== 'blocked' && <span className="text-no-400">{faucet}</span>}
          </>
        )}
      </div>

      {multiTree && snap && (
        <p className="mt-2 px-1 text-xs text-surface-400" data-testid="multi-tree">
          Your notes sit in trees {snap.trees.map((t) => `#${t}`).join(' and ')}. Closed trees stay spendable; an order that
          needs notes from more than one runs as several private actions.
        </p>
      )}

      {vault.error && (
        <Notice tone="error" title={vault.error.title} detail={vault.error.detail} className="mt-4">
          {vault.error.next}
        </Notice>
      )}

      <DepositDialog open={depositOpen} onOpenChange={closed(setDepositOpen)} />
      <WithdrawDialog open={withdrawOpen} onOpenChange={closed(setWithdrawOpen)} />
    </div>
  )
}
