import * as Menu from '@radix-ui/react-dropdown-menu'
import { ChevronDown, ExternalLink, Lock, LogOut, Wallet } from 'lucide-react'
import { useState } from 'react'
import { explainError } from '@/lib/errors'
import { explorerAddress } from '@/lib/explorer'
import { shortAddress } from '@/lib/format'
import { useVault } from '@/private/vault'
import { KNOWN_WALLETS, connectWallet, disconnectWallet, useWallet } from '@/wallet/store'
import { Dialog } from './Dialog'
import { Button, Notice, Skeleton } from './primitives'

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
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Connect a wallet"
      description="Your wallet deposits, withdraws and signs one unlock message. It never signs a private trade."
    >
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
                    className="flex h-14 w-full items-center gap-3 rounded-ctl border border-line-strong px-4 text-left hover:border-lamp/50 hover:bg-white/[0.03] disabled:opacity-60"
                  >
                    {x.icon ? <img src={x.icon} alt="" className="h-7 w-7 rounded-md" /> : <Wallet aria-hidden className="h-6 w-6" />}
                    <span className="flex-1 font-semibold text-ivory">{x.name}</span>
                    <span className="font-mono text-tag uppercase text-muted">{busy === x.name ? 'Check your wallet…' : 'Detected'}</span>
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
              <p className="mb-2 font-mono text-tag uppercase text-muted">Get a wallet</p>
              <ul className="grid grid-cols-2 gap-2">
                {missing.map((k) => (
                  <li key={k.name}>
                    <a
                      href={k.url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex h-11 items-center justify-between rounded-ctl border border-line px-3 text-body-sm text-text hover:border-line-strong hover:text-ivory"
                    >
                      {k.name}
                      <ExternalLink aria-hidden className="h-3.5 w-3.5 text-muted" />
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

export function WalletMenu() {
  const w = useWallet()
  const vault = useVault()
  if (!w.publicKey) return null
  const icon = w.wallets.find((x) => x.name === w.selected)?.icon
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button variant="secondary" size="sm" aria-label={`Wallet ${w.publicKey}`}>
          {icon ? <img src={icon} alt="" className="h-4 w-4 rounded" /> : <Wallet aria-hidden className="h-4 w-4" />}
          <span className="font-mono text-ledger">{shortAddress(w.publicKey)}</span>
          <ChevronDown aria-hidden className="h-3.5 w-3.5 text-muted" />
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" sideOffset={6} className="z-50 min-w-[220px] rounded-panel border border-line-strong bg-ink-2 p-1 shadow-dialog">
          <Menu.Label className="px-3 py-2 font-mono text-tag uppercase text-muted">{w.selected}</Menu.Label>
          <Menu.Item asChild className="flex h-10 cursor-pointer items-center gap-2 rounded-ctl px-3 text-body-sm text-text outline-none data-[highlighted]:bg-white/5 data-[highlighted]:text-ivory">
            <a href={explorerAddress(w.publicKey)} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden className="h-4 w-4" /> View on Explorer
            </a>
          </Menu.Item>
          {vault.status === 'ready' && (
            <Menu.Item
              onSelect={() => vault.lock()}
              className="flex h-10 cursor-pointer items-center gap-2 rounded-ctl px-3 text-body-sm text-text outline-none data-[highlighted]:bg-white/5 data-[highlighted]:text-ivory"
            >
              <Lock aria-hidden className="h-4 w-4" /> Lock private balance
            </Menu.Item>
          )}
          <Menu.Item
            onSelect={() => void disconnectWallet()}
            className="flex h-10 cursor-pointer items-center gap-2 rounded-ctl px-3 text-body-sm text-text outline-none data-[highlighted]:bg-white/5 data-[highlighted]:text-ivory"
          >
            <LogOut aria-hidden className="h-4 w-4" /> Disconnect
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
