import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ShieldAlert } from 'lucide-react'
import type { ViolatedStandard } from '@/lib/market-standards'

/**
 * The market standards a market breaks (id, title and why), with a link to /standards. The create page shows it where
 * the AI review, the AI draft or the API refused the market; `children` says what happens next. The link opens a new
 * tab, so the form and its review stay as they are.
 */
export function StandardsViolation({ title, violated, children }: { title: string; violated: ViolatedStandard[]; children?: ReactNode }) {
  return (
    <div className="p-3 rounded-lg border bg-no-500/[0.05] border-no-500/[0.18] text-left" role="alert" data-testid="standards-violation">
      <div className="flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 text-no-400 flex-shrink-0 mt-0.5" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-no-200">{title}</p>
          {violated.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {violated.map((v) => (
                <li key={v.id} className="text-xs leading-relaxed">
                  <span className="font-mono text-no-300">{v.id}</span> <span className="text-white">{v.title}</span>
                  {v.why && <span className="block text-surface-400">{v.why}</span>}
                </li>
              ))}
            </ul>
          )}
          {children && <div className="mt-2 text-xs leading-relaxed text-surface-400">{children}</div>}
          <Link to="/standards" target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-xs text-brand-400 hover:text-brand-300 underline underline-offset-2">
            Read the market standards
          </Link>
        </div>
      </div>
    </div>
  )
}
