// Private balance on Solana: moves funds between the wallet and the shielded note pool. Trades spend from the
// private balance, so depositing ahead of time keeps a trade from needing a public top-up at the same moment.
//
// NEAR-origin: the NEAR app's PrivateBalancePanel, kept in its card layout (header, token tab, private and wallet
// tiles, unlock or deposit/withdraw actions, footnote). What changed with the chain (NEAR-PORT §2.5 N-44, N-45, T-5,
// §4.2 "PrivateBalancePanel → vault + FundsDialogs"):
//   - one collateral (USDC, mUSDC on devnet);
//   - keys from one wallet signature held in memory only by the vault (lib/solana/vault.tsx): no seed backup, the
//     same wallet recovers them in any browser;
//   - deposit and withdraw run in web's FundsDialogs (screening, the mUSDC and SOL checks, simulation, proof progress
//     and the receipt), and the devnet faucet is web's.
import { useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, ExternalLink, EyeOff, KeyRound, Loader2, RefreshCw } from 'lucide-react'
import { useWalletStore } from '@/lib/store'
import { cn, formatCredits } from '@/lib/utils'
import { RPC_URL, TOKEN, USDC_FAUCET_URL, tokenLabel } from '@/lib/solana/config'
import { useVault } from '@/lib/solana/vault'
import { usePrivateConfig } from '@/lib/solana/mode'
import { explainError } from '@/lib/solana/errors'
import { formatUsdc } from '@/lib/solana/format'
import { confirmSignature, requestTestUsdc, usdcName } from '@/lib/solana/deposit-tx'
import { DepositDialog, WithdrawDialog } from './solana/FundsDialogs'
import { Notice, Veil } from './solana/primitives'

const TOKENS = [{ id: TOKEN.USDCX, symbol: tokenLabel('USDCX') }]

const VAULT_STEP: Partial<Record<string, string>> = {
  unlocking: 'Waiting for the wallet signature…',
  syncing: 'Reading your private notes…',
}

export function PrivateBalancePanel({ className }: { className?: string } = {}) {
  const { wallet, refreshBalance } = useWalletStore()
  const vault = useVault()
  const cfg = usePrivateConfig()
  const [token, setToken] = useState<number>(TOKEN.USDCX)
  const [depositOpen, setDepositOpen] = useState(false)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [faucet, setFaucet] = useState<'idle' | 'busy' | 'done' | 'blocked' | string>('idle')

  const snap = vault.snapshot
  const unlocked = vault.status === 'ready' && !!snap
  const busy = vault.status === 'unlocking' || vault.status === 'syncing'
  const tokenName = usdcName(cfg?.cluster ?? 'devnet')
  // F-02: notes can sit in several trees once the first one fills up.
  const multiTree = (snap?.trees.length ?? 0) > 1
  const liveNotes = snap ? snap.notes.filter((n) => n.status === 'unspent' && n.amount > 0n).length : 0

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

  return (
    <div className={cn('glass-card p-6', className)}>
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-xl bg-brand-500/10 flex items-center justify-center">
          <EyeOff className="w-5 h-5 text-brand-400" />
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="text-lg font-semibold text-white">Private balance</h2>
          <p className="text-sm text-surface-400">Trades spend from here, so they are not linked to your account</p>
        </div>
        {unlocked && (
          <button
            onClick={() => void vault.refresh()}
            aria-label="Rescan notes"
            className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.04] hover:bg-white/[0.06] transition-colors text-surface-400 hover:text-white"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex gap-2 mb-4">
        {TOKENS.map((t) => (
          <button
            key={t.id}
            onClick={() => setToken(t.id)}
            disabled={busy}
            className={cn(
              'px-3 py-1.5 rounded-lg text-sm transition-colors',
              token === t.id ? 'bg-brand-500/20 text-brand-300' : 'bg-white/[0.03] text-surface-400 hover:text-white',
            )}
          >
            {t.symbol}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 mb-4">
        <div className="p-4 rounded-xl bg-white/[0.02]">
          <p className="text-sm text-surface-400 mb-1">Private</p>
          {unlocked ? (
            <p className="text-lg font-bold text-white" data-testid="private-balance">{formatUsdc(snap.balance)}</p>
          ) : (
            <Veil label="Hidden until unlocked" className="h-7 min-w-0 w-full" />
          )}
        </div>
        <div className="p-4 rounded-xl bg-white/[0.02]">
          <p className="text-sm text-surface-400 mb-1">Wallet</p>
          <p className="text-lg font-bold text-white">{formatCredits(wallet.balance.usdcxPublic)} {tokenName}</p>
        </div>
      </div>

      {unlocked && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-surface-400">
          <span>No test {tokenName}?</span>
          <button
            onClick={getTestUsdc}
            disabled={faucet === 'busy' || !wallet.address}
            className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.08] text-surface-200 transition-colors disabled:opacity-50"
          >
            {faucet === 'busy' ? 'Asking the faucet…' : 'Get test mUSDC'}
          </button>
          <a href={USDC_FAUCET_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-400 hover:text-brand-300">
            <span>pm-AMM devnet app</span>
            <ExternalLink className="w-3 h-3" />
          </a>
          {faucet === 'done' && <span className="text-yes-400">The devnet faucet sent test mUSDC to this wallet.</span>}
          {faucet === 'blocked' && <span className="text-surface-400">This browser could not reach the faucet; use the pm-AMM app.</span>}
          {faucet !== 'idle' && faucet !== 'busy' && faucet !== 'done' && faucet !== 'blocked' && <span className="text-no-400">{faucet}</span>}
        </div>
      )}

      {!unlocked ? (
        <>
        <button
          onClick={() => void vault.unlock()}
          disabled={busy || !wallet.address}
          className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-brand-500/15 border border-brand-500/30 text-brand-300 hover:bg-brand-500/25 transition-all text-sm disabled:opacity-60"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
          <span>{busy ? VAULT_STEP[vault.status] : 'Unlock private balance'}</span>
        </button>
        <p className="mt-2 text-xs text-surface-400" data-testid="locked-note">
          Your deposits stay in the pool. The keys that read them live only in this tab&apos;s memory, so after a reload
          or a wallet reconnect you unlock again with one signature.
        </p>
        </>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={() => setDepositOpen(true)}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-yes-500/10 border border-yes-500/30 text-yes-400 hover:bg-yes-500/20 transition-all text-sm"
            >
              <ArrowDownToLine className="w-4 h-4" />
              <span>Deposit</span>
            </button>
            <button
              onClick={() => setWithdrawOpen(true)}
              disabled={snap.balance === 0n}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.04] border border-white/10 text-surface-200 hover:bg-white/[0.08] transition-all text-sm disabled:opacity-50"
            >
              <ArrowUpFromLine className="w-4 h-4" />
              <span>Withdraw</span>
            </button>
          </div>
          <p className="font-mono text-xs text-surface-500">
            key {vault.keyId} · {liveNotes} notes · {snap.leafCount} leaves scanned{snap.treeCount > 1 ? ` in ${snap.treeCount} trees` : ''}
          </p>
          {multiTree && (
            <p className="text-xs text-surface-400" data-testid="multi-tree">
              Your notes sit in trees {snap.trees.map((t) => `#${t}`).join(' and ')}. Closed trees stay spendable; an order that
              needs notes from more than one runs as several private actions.
            </p>
          )}
        </div>
      )}

      {vault.error && (
        <Notice tone="error" title={vault.error.title} detail={vault.error.detail} className="mt-3">
          {vault.error.next}
        </Notice>
      )}

      <p className="mt-4 text-xs text-surface-500">
        Deposits and withdrawals are public on Solana. Everything in between is private. Keys stay in this tab&apos;s memory:
        a reload locks the balance until the same wallet signs again.
      </p>

      <DepositDialog open={depositOpen} onOpenChange={closed(setDepositOpen)} />
      <WithdrawDialog open={withdrawOpen} onOpenChange={closed(setWithdrawOpen)} />
    </div>
  )
}
