import { Slot } from '@radix-ui/react-slot'
import { AlertTriangle, CheckCircle2, Info, Octagon } from 'lucide-react'
import { forwardRef, useId, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { SETUP_LEVEL } from '@/lib/solana/config'
import { cn } from '@/lib/solana/cn'
import { EyeGlyph, VeilGlyph } from './glyphs'

// ---------------------------------------------------------------------------------------------------- Button

type Variant = 'primary' | 'secondary' | 'ghost' | 'day' | 'danger'
type Size = 'sm' | 'md' | 'lg'

const VARIANT: Record<Variant, string> = {
  // The primary action is always a private action, so it carries the lamp.
  primary: 'bg-lamp text-ink-0 hover:bg-[rgb(236_204_120)] active:bg-lamp-dim disabled:bg-lamp/40',
  secondary: 'border border-line-strong text-ivory hover:bg-white/[0.04] active:bg-white/[0.06]',
  ghost: 'text-text hover:bg-white/[0.05] hover:text-ivory',
  day: 'border border-day/40 text-day hover:bg-day/10',
  danger: 'border border-no/50 text-no hover:bg-no/10',
}
const SIZE: Record<Size, string> = {
  sm: 'h-9 px-3 text-body-sm gap-1.5',
  md: 'h-11 px-4 text-body-sm gap-2 sm:h-10',
  lg: 'h-12 px-6 text-body gap-2',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  asChild?: boolean
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', asChild, className, ...rest },
  ref,
) {
  const Comp = asChild ? Slot : 'button'
  return (
    <Comp
      ref={ref}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap rounded-ctl font-semibold transition-colors duration-[120ms] disabled:cursor-not-allowed disabled:opacity-60',
        VARIANT[variant],
        SIZE[size],
        className,
      )}
      {...rest}
    />
  )
})

// ---------------------------------------------------------------------------------------------------- The two inks

export type Visibility = 'public' | 'private' | 'relayer'

/** Stamp that says who can see a surface. */
export function VisibilityTag({ kind, className }: { kind: Visibility; className?: string }) {
  if (kind === 'public')
    return (
      <span className={cn('inline-flex items-center gap-1.5 rounded-stamp border border-day/35 px-1.5 py-1 font-mono text-tag uppercase text-day', className)}>
        <EyeGlyph className="h-3 w-3" />
        Anyone can see
      </span>
    )
  if (kind === 'private')
    return (
      <span className={cn('inline-flex items-center gap-1.5 rounded-stamp border border-lamp/40 px-1.5 py-1 font-mono text-tag uppercase text-lamp', className)}>
        <VeilGlyph className="h-3 w-3" />
        Only you
      </span>
    )
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-stamp border border-line-strong px-1.5 py-1 font-mono text-tag uppercase text-muted', className)}>
      Relayer signs
    </span>
  )
}

interface PanelProps {
  title?: ReactNode
  /** Extra controls on the title row. */
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
  tag?: boolean
  as?: 'section' | 'div' | 'aside'
}

function Frame({ ink, title, actions, children, className, bodyClassName, tag = true, as = 'section' }: PanelProps & { ink: 'record' | 'hand' }) {
  const id = useId()
  const Tag = as
  return (
    <Tag aria-labelledby={title ? id : undefined} className={cn(ink === 'record' ? 'frame-record' : 'frame-hand', className)}>
      {(title || tag || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-1 pt-5">
          {title ? (
            <h2 id={id} className="text-heading text-ivory">
              {title}
            </h2>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            {actions}
            {tag && <VisibilityTag kind={ink === 'record' ? 'public' : 'private'} />}
          </div>
        </div>
      )}
      <div className={cn('px-5 pb-5 pt-3', bodyClassName)}>{children}</div>
    </Tag>
  )
}

/** The record: what the chain prints for anyone. */
export const RecordPanel = (p: PanelProps) => <Frame ink="record" {...p} />
/** The hand: what only you hold. */
export const HandPanel = (p: PanelProps) => <Frame ink="hand" {...p} />

/** Where the record and the hand meet. */
export function Seam({ orientation = 'vertical', className }: { orientation?: 'vertical' | 'horizontal'; className?: string }) {
  return <div aria-hidden className={cn(orientation === 'vertical' ? 'seam-v self-stretch' : 'seam-h w-full', className)} />
}

/** The hatched bar that stands in for hidden data. Always has an accessible label. */
export function Veil({ label = 'Veiled pool', className, children }: { label?: string; className?: string; children?: ReactNode }) {
  return (
    <span role="img" aria-label={label} className={cn('veil veil-shimmer inline-flex h-6 min-w-[7rem] items-center px-2', className)}>
      {children ?? <span className="font-mono text-tag uppercase text-lamp">{label}</span>}
    </span>
  )
}

// ---------------------------------------------------------------------------------------------------- Notice

type Tone = 'error' | 'warn' | 'info' | 'success'
const TONE: Record<Tone, { icon: typeof Info; cls: string }> = {
  error: { icon: Octagon, cls: 'border-no/40 bg-no/[0.06] text-no' },
  warn: { icon: AlertTriangle, cls: 'border-warn/40 bg-warn/[0.06] text-warn' },
  info: { icon: Info, cls: 'border-day/30 bg-day/[0.05] text-day' },
  success: { icon: CheckCircle2, cls: 'border-yes/35 bg-yes/[0.06] text-yes' },
}

/** The one error / warning / info pattern: what happened, what to do next, optional action. */
export function Notice({
  tone = 'info',
  title,
  children,
  action,
  detail,
  className,
}: {
  tone?: Tone
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  detail?: string
  className?: string
}) {
  const { icon: Icon, cls } = TONE[tone]
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn('flex gap-3 rounded-panel border p-4', cls, className)}>
      <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
      <div className="min-w-0 flex-1 text-body-sm">
        <p className="font-semibold text-ivory">{title}</p>
        {children && <div className="mt-1 text-text">{children}</div>}
        {detail && (
          <details className="mt-2 text-caption text-muted">
            <summary className="cursor-pointer">Technical detail</summary>
            <p className="mt-1 break-all font-mono">{detail}</p>
          </details>
        )}
        {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
      </div>
    </div>
  )
}

export function EmptyState({ title, body, action, icon, className }: { title: string; body?: ReactNode; action?: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center gap-3 rounded-panel border border-dashed border-line-strong px-6 py-10 text-center', className)}>
      {icon && <div className="text-muted">{icon}</div>}
      <p className="text-heading text-ivory">{title}</p>
      {body && <p className="max-w-md text-body-sm text-muted">{body}</p>}
      {action && <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cn('skeleton block h-4', className)} />
}

/** A labelled figure. */
export function Stat({ label, value, sub, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="font-mono text-tag uppercase text-muted">{label}</dt>
      <dd className="mt-1.5 truncate font-mono text-ledger tabular text-ivory">{value}</dd>
      {sub && <dd className="mt-0.5 text-caption text-muted">{sub}</dd>}
    </div>
  )
}

/** States the trusted-setup level until the ceremony is done (required on every page). */
export function SetupBadge({ className }: { className?: string }) {
  if (SETUP_LEVEL === 'ceremony') return null
  return (
    <Link
      to="/trust#ceremony"
      className={cn('inline-flex items-center gap-1.5 rounded-stamp border border-warn/45 px-1.5 py-1 font-mono text-tag uppercase text-warn hover:bg-warn/10', className)}
      title="The proving key comes from a single-contributor setup. A multi-party ceremony is planned before mainnet."
    >
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-warn" />
      Single-contributor setup
    </Link>
  )
}

export function Overline({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('font-mono text-tag uppercase text-muted', className)}>{children}</p>
}

/** Marks a row that comes from the in-browser demo pool, not from chain. */
export function DemoTag({ className, title }: { className?: string; title?: string }) {
  return (
    <span
      title={title ?? 'From the demo pool in this browser, not on chain'}
      className={cn('ml-2 inline-block rounded-stamp border border-warn/40 px-1 align-middle font-mono text-tag uppercase text-warn', className)}
    >
      Demo
    </span>
  )
}
