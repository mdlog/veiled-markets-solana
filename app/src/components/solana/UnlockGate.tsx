// The one wallet signature that unlocks the private balance, with what it does and does not do.
//
// NEAR-origin: web/src/components/UnlockGate.tsx, re-skinned in this app's design system.
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useVault } from '@/lib/solana/vault';
import { useWallet, walletStore } from '@/lib/solana/wallet-store';
import { cn } from '@/lib/solana/cn';
import { VeilGlyph } from './glyphs';
import { Button, Notice } from './primitives';
import { WalletDialog } from '../../components/WalletPanels';

export function UnlockGate({ compact, className }: { compact?: boolean; className?: string }) {
  const vault = useVault();
  const wallet = useWallet();
  const [walletOpen, setWalletOpen] = useState(false);

  if (!wallet.publicKey) {
    return (
      <div className={cn('space-y-3', className)}>
        {!compact && (
          <p className="text-sm text-surface-200">
            Connect the wallet you deposit from. It only ever signs deposits, withdrawals to itself, and one unlock message.
          </p>
        )}
        <Button
          variant="primary"
          className="w-full"
          onClick={() => {
            walletStore.requestLoad();
            setWalletOpen(true);
          }}
        >
          Connect wallet
        </Button>
        <WalletDialog open={walletOpen} onOpenChange={setWalletOpen} />
      </div>
    );
  }

  const busy = vault.status === 'unlocking' || vault.status === 'syncing';
  return (
    <div className={cn('space-y-3', className)}>
      {!compact && (
        <ul className="space-y-1.5 text-sm text-surface-200">
          <li className="flex gap-2"><VeilGlyph className="mt-1 shrink-0 text-brand-400" /> One signature, no transaction, no fee.</li>
          <li className="flex gap-2"><VeilGlyph className="mt-1 shrink-0 text-brand-400" /> It derives your private keys in this tab. They are never stored or sent.</li>
          <li className="flex gap-2"><VeilGlyph className="mt-1 shrink-0 text-brand-400" /> The same wallet recovers the same balance on any device.</li>
        </ul>
      )}
      <Button variant="primary" className="w-full" onClick={() => void vault.unlock()} disabled={busy}>
        <KeyRound aria-hidden className="h-4 w-4" />
        {vault.status === 'unlocking' ? 'Sign in your wallet…' : vault.status === 'syncing' ? 'Reading your notes…' : 'Unlock private balance'}
      </Button>
      {vault.error && (
        <Notice tone="error" title={vault.error.title} detail={vault.error.detail}>
          {vault.error.next}
        </Notice>
      )}
    </div>
  );
}
