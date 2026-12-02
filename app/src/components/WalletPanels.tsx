// The wallet dialog and the wallet menu, on Solana (Wallet Standard through lib/solana/wallet-store).
//
// NEAR-origin: web/src/components/WalletPanels.tsx, re-skinned in this app's design system; the NEAR app's own
// PrivateBalancePanel holds the private balance, so the menu here only shows the wallet, the explorer link and
// Disconnect.
import { ChevronDown, ExternalLink, LogOut, Wallet } from 'lucide-react'
import { useState } from 'react'
import { Dialog } from './solana/Dialog'
import { Button, Notice, Skeleton } from './solana/primitives'
import { KNOWN_WALLETS, connectWallet, disconnectWallet, useWallet } from '@/lib/solana/wallet-store'
import { explainError } from '@/lib/solana/errors'
import { explorerAddress } from '@/lib/solana/explorer'

export function WalletDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const w = useWallet()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<ReturnType<typeof explainError> | null>(null)
  const detected = w.wallets.filter((x) => x.readyState === 'Installed' || x.readyState === 'Loadable')
  const missing = KNOWN_WALLETS.filter((k) => !detected.some((d) => d.name === k.name))

  const pick = async (name: string) => {
    setBusy(name)
    setError(null)
    try {
      await connectWallet(name)
      onOpenChange(false)
    } catch (e) {
      setError(explainError(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Connect a wallet" description="Your wallet deposits, withdraws and signs one unlock message. It never signs a private trade.">
      {!w.ready ? (
        <div className="space-y-2" aria-busy>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : (
        <div className="space-y-4">
          {detected.length > 0 && (
            <ul className="space-y-2" aria-label="Wallets in this browser">
              {detected.map((x) => (
                <li key={x.name}>
                  <button
                    type="button"
                    onClick={() => void pick(x.name)}
                    disabled={!!busy}
                    className="flex h-14 w-full items-center gap-3 rounded-xl border border-white/10 px-4 text-left transition-colors hover:border-brand-400/50 hover:bg-white/[0.03] disabled:opacity-60"
                  >
                    {x.icon ? <img src={x.icon} alt="" className="h-7 w-7 rounded-md" /> : <Wallet aria-hidden className="h-6 w-6" />}
                    <span className="flex-1 font-semibold text-white">{x.name}</span>
                    <span className="font-mono text-xs uppercase text-surface-400">{busy === x.name ? 'Check your wallet…' : 'Detected'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {detected.length === 0 && (
            <Notice tone="info" title="No Solana wallet found in this browser.">
              Install one of these, then reload this page.
            </Notice>
          )}
          {missing.length > 0 && (
            <div>
              <p className="mb-2 font-mono text-xs uppercase text-surface-400">Get a wallet</p>
              <ul className="grid grid-cols-2 gap-2">
                {missing.map((k) => (
                  <li key={k.name}>
                    <a href={k.url} target="_blank" rel="noreferrer" className="flex h-11 items-center justify-between rounded-xl border border-white/10 px-3 text-sm text-surface-200 hover:border-white/20 hover:text-white">
                      {k.name}
                      <ExternalLink aria-hidden className="h-3.5 w-3.5 text-surface-400" />
                      <span className="sr-only">(opens the {k.name} download page)</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {error && (
            <Notice tone="error" title={error.title} detail={error.detail}>
              {error.next}
            </Notice>
          )}
        </div>
      )}
    </Dialog>
  )
}

/** The connected wallet's button and menu (explorer link, disconnect). */
export function WalletMenu() {
  const w = useWallet()
  const [open, setOpen] = useState(false)
  if (!w.publicKey) return null
  const icon = w.wallets.find((x) => x.name === w.selected)?.icon
  return (
    <div className="relative">
      <Button variant="secondary" size="sm" aria-label={`Wallet ${w.publicKey}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {icon ? <img src={icon} alt="" className="h-4 w-4 rounded" /> : <Wallet aria-hidden className="h-4 w-4" />}
        <span className="font-mono text-xs">{w.publicKey.slice(0, 4)}…{w.publicKey.slice(-4)}</span>
        <ChevronDown aria-hidden className="h-3.5 w-3.5 text-surface-400" />
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-1.5 min-w-[220px] rounded-xl border border-white/10 bg-surface-900 p-1 shadow-xl">
          <p className="px-3 py-2 font-mono text-xs uppercase text-surface-400">{w.selected}</p>
          <a href={explorerAddress(w.publicKey)} target="_blank" rel="noreferrer" className="flex h-10 items-center gap-2 rounded-lg px-3 text-sm text-surface-200 hover:bg-white/5 hover:text-white">
            <ExternalLink aria-hidden className="h-4 w-4" /> View on Explorer
          </a>
          <button type="button" onClick={() => void disconnectWallet()} className="flex h-10 w-full items-center gap-2 rounded-lg px-3 text-sm text-surface-200 hover:bg-white/5 hover:text-white">
            <LogOut aria-hidden className="h-4 w-4" /> Disconnect
          </button>
        </div>
      )}
    </div>
  )
}
