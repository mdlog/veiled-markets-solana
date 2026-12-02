import { ChevronDown, Wallet } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { shortAddress } from '@/lib/format'
import { useWallet, walletStore } from '@/wallet/store'
import { Button } from './primitives'

// The dialog and the account menu (Radix dialog, menu, floating-ui) load on first use, not with the page.
const WalletDialog = lazy(() => import('./WalletPanels').then((m) => ({ default: m.WalletDialog })))
const WalletMenu = lazy(() => import('./WalletPanels').then((m) => ({ default: m.WalletMenu })))
const preload = () => {
  walletStore.requestLoad()
  void import('./WalletPanels')
}

export function WalletButton() {
  const w = useWallet()
  const [open, setOpen] = useState(false)

  if (!w.publicKey) {
    return (
      <>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            preload()
            setOpen(true)
          }}
          onPointerEnter={preload}
          onFocus={preload}
          aria-haspopup="dialog"
        >
          <Wallet aria-hidden className="h-4 w-4" />
          {w.connecting ? 'Connecting…' : 'Connect'}
        </Button>
        {open && (
          <Suspense fallback={null}>
            <WalletDialog open={open} onOpenChange={setOpen} />
          </Suspense>
        )}
      </>
    )
  }
  return (
    <Suspense
      fallback={
        <Button variant="secondary" size="sm" aria-label={`Wallet ${w.publicKey}`}>
          <Wallet aria-hidden className="h-4 w-4" />
          <span className="font-mono text-ledger">{shortAddress(w.publicKey)}</span>
          <ChevronDown aria-hidden className="h-3.5 w-3.5 text-muted" />
        </Button>
      }
    >
      <WalletMenu />
    </Suspense>
  )
}
