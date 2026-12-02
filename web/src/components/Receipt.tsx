import type { ReactNode } from 'react'
import type { ActionResult } from '@/private/engine'
import { Address } from './Address'
import { EyeGlyph, VeilGlyph } from './glyphs'
import { Seam } from './primitives'

/** After a private action: what the chain shows anyone, beside what only you see. */
export function Receipt({ result, mine }: { result: ActionResult; mine: { label: string; value: ReactNode }[] }) {
  return (
    <div className="grid gap-0 overflow-hidden rounded-panel border border-line sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      <section aria-label="What the chain shows" className="bg-day/[0.03] p-4">
        <p className="mb-3 flex items-center gap-1.5 font-mono text-tag uppercase text-day">
          <EyeGlyph className="h-3 w-3" /> What the chain shows
        </p>
        <dl className="space-y-2.5">
          {result.footprint.map((l) => (
            <div key={l.label}>
              <dt className="text-caption text-muted">{l.label}</dt>
              <dd className={l.mono ? 'break-all font-mono text-ledger text-ivory' : 'text-body-sm text-ivory'}>{l.value}</dd>
            </div>
          ))}
          <div>
            <dt className="text-caption text-muted">Signature</dt>
            <dd>
              {result.simulated ? (
                <span className="font-mono text-ledger text-muted">simulated (demo pool)</span>
              ) : (
                <Address value={result.signature} kind="tx" head={8} tail={8} />
              )}
            </dd>
          </div>
        </dl>
      </section>
      <Seam className="hidden sm:block" />
      <Seam orientation="horizontal" className="sm:hidden" />
      <section aria-label="What only you see" className="bg-lamp/[0.04] p-4">
        <p className="mb-3 flex items-center gap-1.5 font-mono text-tag uppercase text-lamp">
          <VeilGlyph className="h-3 w-3" /> What only you see
        </p>
        <dl className="space-y-2.5">
          {mine.map((l) => (
            <div key={l.label}>
              <dt className="text-caption text-muted">{l.label}</dt>
              <dd className="font-serif text-[1.375rem] leading-tight text-ivory">{l.value}</dd>
            </div>
          ))}
          {result.proofMs !== undefined && (
            <div>
              <dt className="text-caption text-muted">Proof built in this browser</dt>
              <dd className="font-mono text-ledger text-text">{(result.proofMs / 1000).toFixed(1)} s</dd>
            </div>
          )}
        </dl>
      </section>
    </div>
  )
}
