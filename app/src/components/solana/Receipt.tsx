// After a private action: what the chain shows anyone, beside what only you see.
//
// NEAR-origin: web/src/components/Receipt.tsx, re-skinned in this app's design system.
import type { ReactNode } from 'react';
import type { ActionResult } from '@/lib/solana/engine';
import { Address } from './Address';
import { EyeGlyph, VeilGlyph } from './glyphs';

export function Receipt({ result, mine }: { result: ActionResult; mine: { label: string; value: ReactNode }[] }) {
  return (
    <div className="grid overflow-hidden rounded-xl border border-white/10 sm:grid-cols-2">
      <section aria-label="What the chain shows" className="bg-sky-400/[0.03] p-4">
        <p className="mb-3 flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-sky-300">
          <EyeGlyph className="h-3 w-3" /> What the chain shows
        </p>
        <dl className="space-y-2.5">
          {result.footprint.map((l) => (
            <div key={l.label}>
              <dt className="text-xs text-surface-400">{l.label}</dt>
              <dd className={l.mono ? 'break-all font-mono text-xs text-white' : 'text-sm text-white'}>{l.value}</dd>
            </div>
          ))}
          <div>
            <dt className="text-xs text-surface-400">Signature</dt>
            <dd>
              {result.simulated ? <span className="font-mono text-xs text-surface-400">simulated (demo pool)</span> : <Address value={result.signature} kind="tx" />}
            </dd>
          </div>
        </dl>
      </section>
      <section aria-label="What only you see" className="border-t border-white/10 bg-brand-400/[0.04] p-4 sm:border-l sm:border-t-0">
        <p className="mb-3 flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-brand-300">
          <VeilGlyph className="h-3 w-3" /> What only you see
        </p>
        <dl className="space-y-2.5">
          {mine.map((l) => (
            <div key={l.label}>
              <dt className="text-xs text-surface-400">{l.label}</dt>
              <dd className="font-display text-xl leading-tight text-white">{l.value}</dd>
            </div>
          ))}
          {result.proofMs !== undefined && (
            <div>
              <dt className="text-xs text-surface-400">Proof built in this browser</dt>
              <dd className="font-mono text-xs text-surface-200">{(result.proofMs / 1000).toFixed(1)} s</dd>
            </div>
          )}
        </dl>
      </section>
    </div>
  );
}
