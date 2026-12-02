import { Check, Copy, ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { explorerAddress, explorerTx } from '@/lib/explorer'
import { shortAddress } from '@/lib/format'
import { cn } from '@/lib/cn'

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1400)
        })
      }}
      className="inline-flex h-7 w-7 items-center justify-center rounded-ctl text-muted hover:bg-white/5 hover:text-ivory"
      aria-label={done ? 'Copied' : `Copy ${label}`}
    >
      {done ? <Check aria-hidden className="h-3.5 w-3.5 text-yes" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
    </button>
  )
}

/** A public key or signature in the ledger face: middle-truncated, full value in the accessible name. */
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
  value: string
  kind?: 'address' | 'tx'
  head?: number
  tail?: number
  full?: boolean
  copy?: boolean
  link?: boolean
  /** e.g. "You", "Relayer" */
  label?: string
  className?: string
}) {
  const text = full ? value : shortAddress(value, head, tail)
  const href = kind === 'tx' ? explorerTx(value) : explorerAddress(value)
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 font-mono text-ledger', className)}>
      <span title={value} className={cn('truncate', full && 'break-all')}>
        <span className="sr-only">{kind === 'tx' ? 'Signature ' : 'Address '}{value}</span>
        <span aria-hidden>{text}</span>
      </span>
      {label && <span className="rounded-stamp border border-line-strong px-1 py-0.5 font-mono text-tag uppercase text-muted">{label}</span>}
      {copy && <CopyButton value={value} label={kind === 'tx' ? 'signature' : 'address'} />}
      {link && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-7 w-7 items-center justify-center rounded-ctl text-muted hover:bg-white/5 hover:text-day"
          aria-label={`Open ${kind === 'tx' ? 'transaction' : 'address'} in Solana Explorer`}
        >
          <ExternalLink aria-hidden className="h-3.5 w-3.5" />
        </a>
      )}
    </span>
  )
}
