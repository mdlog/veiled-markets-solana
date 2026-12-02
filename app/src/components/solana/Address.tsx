// A public key or signature in the ledger face: middle-truncated, full value in the accessible name.
//
// NEAR-origin: web/src/components/Address.tsx, with this app's explorer and format helpers.
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { explorerAddress, explorerTx } from '@/lib/solana/explorer';
import { shortAddress } from '@/lib/solana/format';
import { cn } from '@/lib/solana/cn';

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        });
      }}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-surface-400 hover:bg-white/5 hover:text-white"
      aria-label={done ? 'Copied' : `Copy ${label}`}
    >
      {done ? <Check aria-hidden className="h-3.5 w-3.5 text-yes-400" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
    </button>
  );
}

export function Address({
  value,
  kind = 'address',
  head = 4,
  tail = 4,
  full,
  copy = true,
  link = true,
  label,
  className,
}: {
  value: string;
  kind?: 'address' | 'tx';
  head?: number;
  tail?: number;
  full?: boolean;
  copy?: boolean;
  link?: boolean;
  /** e.g. "You", "Relayer" */
  label?: string;
  className?: string;
}) {
  const text = full ? value : shortAddress(value, head, tail);
  const href = kind === 'tx' ? explorerTx(value) : explorerAddress(value);
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 font-mono text-xs', className)}>
      <span title={value} className={cn('truncate', full && 'break-all')}>
        <span className="sr-only">{kind === 'tx' ? 'Signature ' : 'Address '}{value}</span>
        <span aria-hidden>{text}</span>
      </span>
      {label && <span className="rounded-sm border border-white/15 px-1 py-0.5 font-mono text-[11px] uppercase text-surface-400">{label}</span>}
      {copy && <CopyButton value={value} label={kind === 'tx' ? 'signature' : 'address'} />}
      {link && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-surface-400 hover:bg-white/5 hover:text-sky-300"
          aria-label={`Open ${kind === 'tx' ? 'transaction' : 'address'} in Solana Explorer`}
        >
          <ExternalLink aria-hidden className="h-3.5 w-3.5" />
        </a>
      )}
    </span>
  );
}
