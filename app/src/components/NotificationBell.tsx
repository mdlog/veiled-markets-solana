// The header's notification bell: an unread count, and a panel of what changed for this wallet and its watchlist,
// newest first (lib/solana/use-notifications.ts works them out in this browser). The panel follows the wallet
// dropdown's look; it opens from the bell, takes focus, moves between items with the arrow keys, and closes on Escape
// (focus back on the bell), on a click outside, or when focus leaves it.
import { motion } from 'framer-motion'
import {
  Bell, CircleDollarSign, Clock, Gavel, Rocket, RotateCcw, ShieldCheck, Sparkles, type LucideIcon,
} from 'lucide-react'
import { forwardRef, useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { relativeTime } from '@/lib/solana/format'
import type { NotificationKind } from '@/lib/solana/notifications'
import { useNotifications, type NotificationView, type SystemPermission } from '@/lib/solana/use-notifications'

const LABEL: Record<NotificationKind, string> = {
  'position-claim': 'Claim ready',
  'position-refund': 'Refund ready',
  'turbo-claim': 'Turbo claim',
  'turbo-refund': 'Turbo refund',
  'launch-opened': 'Launch opened',
  'launch-expired': 'Launch closed',
  'launch-cancelled': 'Launch cancelled',
  'launch-exit': 'Exit ready',
  'closing-soon': 'Closing soon',
  'watch-resolved': 'Watchlist',
  'watch-cancelled': 'Watchlist',
  'launch-new': 'New launch',
}

const TONE = {
  win: 'bg-yes-500/10 text-yes-400',
  refund: 'bg-orange-400/10 text-orange-300',
  brand: 'bg-brand-500/10 text-brand-400',
  muted: 'bg-white/[0.04] text-muted',
} as const

const ICON: Record<NotificationKind, { icon: LucideIcon; tone: keyof typeof TONE }> = {
  'position-claim': { icon: CircleDollarSign, tone: 'win' },
  'turbo-claim': { icon: CircleDollarSign, tone: 'win' },
  'launch-exit': { icon: CircleDollarSign, tone: 'win' },
  'position-refund': { icon: RotateCcw, tone: 'refund' },
  'turbo-refund': { icon: RotateCcw, tone: 'refund' },
  'launch-expired': { icon: RotateCcw, tone: 'refund' },
  'launch-cancelled': { icon: RotateCcw, tone: 'refund' },
  'launch-opened': { icon: Rocket, tone: 'brand' },
  'launch-new': { icon: Sparkles, tone: 'brand' },
  'closing-soon': { icon: Clock, tone: 'brand' },
  'watch-resolved': { icon: Gavel, tone: 'muted' },
  'watch-cancelled': { icon: Gavel, tone: 'muted' },
}

/** The badge's text: the count, or 9+. */
export const badgeText = (unread: number) => (unread > 9 ? '9+' : String(unread))

export const BellButton = forwardRef<HTMLButtonElement, { unread: number; open: boolean; controls: string; onClick: () => void }>(
  function BellButton({ unread, open, controls, onClick }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        onClick={onClick}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? controls : undefined}
        data-testid="notification-bell"
        className={cn(
          'relative p-2.5 rounded-xl transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400',
          open ? 'text-white bg-white/[0.06]' : 'text-surface-400 hover:text-white hover:bg-white/[0.04]',
        )}
      >
        <Bell aria-hidden className="w-[18px] h-[18px]" />
        {unread > 0 && (
          <span
            aria-hidden
            data-testid="notification-badge"
            className="absolute right-1 top-1 h-[17px] min-w-[17px] rounded-full bg-brand-500 px-1 text-center text-[10px] font-semibold leading-[17px] tabular-nums text-on-accent ring-2 ring-surface-950"
          >
            {badgeText(unread)}
          </span>
        )}
      </button>
    )
  },
)

export interface PanelProps {
  id: string
  items: NotificationView[]
  unread: number
  unlocked: boolean
  hasWallet: boolean
  loaded: boolean
  /** Unix seconds, for the relative times. */
  now: number
  onItem: (id: string) => void
  onMarkAllRead: () => void
  system: { permission: SystemPermission; enabled: boolean; onToggle: (on: boolean) => void }
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void
}

/** What the switch says under its label. */
export function systemHint(permission: SystemPermission, enabled: boolean): string {
  if (permission === 'unsupported') return 'This browser does not show notifications from websites.'
  if (permission === 'denied') return 'Blocked in this browser. Allow notifications for this site in its settings to turn them on.'
  if (enabled) return 'On: each new item also shows as a system notification while this site is open.'
  return 'Off. Turn on to get a system notification for each new item while this site is open.'
}

export const NotificationPanel = forwardRef<HTMLDivElement, PanelProps>(function NotificationPanel(p, ref) {
  const titleId = `${p.id}-title`
  const switchId = `${p.id}-system`
  const blocked = p.system.permission === 'unsupported' || p.system.permission === 'denied'
  return (
    <motion.div
      ref={ref}
      id={p.id}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={p.onKeyDown}
      data-testid="notification-panel"
      initial={{ opacity: 0, y: 8, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
      className={cn(
        'fixed left-3 right-3 top-[68px] z-50 rounded-2xl p-1.5 shadow-elevated-lg focus:outline-none',
        'sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[23rem]',
      )}
      // The wallet dropdown's colours, but opaque in both themes (the dropdown is see-through in dark by design): inside
      // the backdrop-blurred header a blur of its own does not reach the page, and the page's text showed through.
      // Secondary text uses the muted token, which keeps its contrast in both themes.
      style={{
        background: 'linear-gradient(135deg, rgb(var(--panel-hi)) 0%, rgb(var(--panel)) 100%)',
        border: '1px solid rgb(var(--ov) / calc(0.06 * var(--ov-gain)))',
      }}
    >
      <div className="flex items-center justify-between gap-3 px-3 pb-2 pt-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 id={titleId} className="text-sm font-semibold text-white">Notifications</h2>
          {p.unread > 0 && (
            <span className="rounded-full bg-brand-500/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-brand-400">{p.unread} new</span>
          )}
        </div>
        <button
          type="button"
          onClick={p.onMarkAllRead}
          disabled={p.unread === 0}
          className="whitespace-nowrap rounded-md px-1.5 py-1 text-xs font-medium text-brand-400 transition-colors hover:text-brand-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-400 disabled:cursor-default disabled:text-faint"
        >
          Mark all as read
        </button>
      </div>

      <div className="border-t border-white/[0.04]">
        {p.items.length > 0 ? (
          <ul aria-label="Newest first" className="max-h-[min(55vh,26rem)] space-y-0.5 overflow-y-auto p-1">
            {p.items.map((n) => {
              const { icon: Icon, tone } = ICON[n.kind]
              return (
                <li key={n.id}>
                  <Link
                    to={n.href}
                    onClick={() => p.onItem(n.id)}
                    data-notification-item
                    data-kind={n.kind}
                    data-read={n.read ? 'true' : 'false'}
                    className="flex gap-3 rounded-xl px-2.5 py-2.5 transition-colors hover:bg-white/[0.04] focus-visible:bg-white/[0.05] focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand-400/50"
                  >
                    <span className={cn('mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', TONE[tone])}>
                      <Icon aria-hidden className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-[10px] leading-4 text-muted">
                        {!n.read && <span className="sr-only">Unread: </span>}
                        <span className="font-semibold uppercase tracking-wider">{LABEL[n.kind]}</span>
                        <span aria-hidden>·</span>
                        <time dateTime={new Date(n.at * 1000).toISOString()}>{relativeTime(n.at, p.now)}</time>
                      </span>
                      <span className={cn('mt-0.5 block text-xs leading-relaxed line-clamp-3', n.read ? 'text-muted' : 'text-white')}>
                        {n.message}
                      </span>
                    </span>
                    {!n.read && <span aria-hidden className="mt-2 h-2 w-2 shrink-0 rounded-full bg-brand-400" />}
                  </Link>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="px-4 py-6 text-center" data-testid="notification-empty">
            <p className="text-sm font-medium text-white">{p.loaded ? 'Nothing new' : 'Checking for updates…'}</p>
            <p className="mx-auto mt-1 max-w-[18rem] text-xs leading-relaxed text-muted">
              {p.unlocked
                ? 'Claims and refunds you can make, news on launches you pledged on, and markets you hold or watch that close within the hour appear here.'
                : 'Markets on your watchlist that close within the hour or resolve, and new launches collecting pledges, appear here.'}
            </p>
          </div>
        )}
      </div>

      {!p.unlocked && (
        <div className="mx-1 mb-1 rounded-xl px-3 py-2.5 text-xs leading-relaxed text-text" style={{ background: 'rgba(201, 168, 76, 0.05)', border: '1px solid rgba(201, 168, 76, 0.1)' }}>
          {p.hasWallet ? (
            <>
              Unlocking your private balance adds your own positions: claims, refunds and launch pledges.{' '}
              <Link to="/portfolio#private-balance" onClick={() => p.onItem('')} className="font-medium text-brand-400 hover:text-brand-300">
                Unlock in Portfolio
              </Link>
            </>
          ) : (
            'Connect a wallet and unlock your private balance to add your own positions: claims, refunds and launch pledges.'
          )}
        </div>
      )}

      <div className="border-t border-white/[0.04] px-3 pb-2 pt-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p id={`${switchId}-label`} className="text-xs font-medium text-text">Browser notifications</p>
            <p id={`${switchId}-hint`} className="mt-0.5 text-[11px] leading-snug text-muted">{systemHint(p.system.permission, p.system.enabled)}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={p.system.enabled}
            aria-labelledby={`${switchId}-label`}
            aria-describedby={`${switchId}-hint`}
            disabled={blocked}
            onClick={() => p.system.onToggle(!p.system.enabled)}
            data-testid="notification-system-switch"
            className={cn(
              'relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400 disabled:cursor-not-allowed disabled:opacity-50',
              p.system.enabled ? 'border-brand-500 bg-brand-500' : 'border-white/[0.1] bg-white/[0.08]',
            )}
          >
            <span
              aria-hidden
              className={cn('inline-block h-3.5 w-3.5 rounded-full bg-[#ffffff] shadow transition-transform', p.system.enabled ? 'translate-x-[18px]' : 'translate-x-[2px]')}
            />
          </button>
        </div>
        <p className="mt-2.5 flex gap-1.5 text-[11px] leading-snug text-muted">
          <ShieldCheck aria-hidden className="mt-px h-3 w-3 shrink-0 text-brand-400" />
          <span>Notifications are worked out in this browser from your own notes and public market data. Nothing you hold is sent to a server.</span>
        </p>
      </div>
    </motion.div>
  )
})

/** The bell with its panel, wired to the wallet's notifications. */
export function NotificationBell() {
  const navigate = useNavigate()
  const open = useCallback((href: string | null) => href && navigate(href), [navigate])
  const n = useNotifications(open)
  const [show, setShow] = useState(false)
  const id = `notifications-${useId().replace(/:/g, '')}`
  const wrap = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  const close = useCallback((focusBell: boolean) => {
    setShow(false)
    if (focusBell) bell.current?.focus()
  }, [])

  useEffect(() => {
    if (!show) return
    panel.current?.focus({ preventScroll: true })
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) close(false)
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [show, close])

  // Up and down (and Home, End) move between the items.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const list = [...(panel.current?.querySelectorAll<HTMLElement>('[data-notification-item]') ?? [])]
    if (!list.length) return
    e.preventDefault()
    const at = list.indexOf(document.activeElement as HTMLElement)
    const next =
      e.key === 'Home' ? 0
        : e.key === 'End' ? list.length - 1
          : e.key === 'ArrowDown' ? (at + 1) % list.length
            : (at <= 0 ? list.length : at) - 1
    list[next]?.focus()
  }

  return (
    <div
      ref={wrap}
      className="relative"
      data-notifications
      onBlur={(e) => {
        // Tabbing out of the panel closes it; a click inside keeps it.
        if (show && e.relatedTarget && !wrap.current?.contains(e.relatedTarget as Node)) setShow(false)
      }}
    >
      <BellButton
        ref={bell}
        unread={n.unread}
        open={show}
        controls={id}
        onClick={() => {
          if (!show) n.refresh()
          setShow(!show)
        }}
      />
      {show && (
        <NotificationPanel
          ref={panel}
          id={id}
          items={n.items}
          unread={n.unread}
          unlocked={n.unlocked}
          hasWallet={n.hasWallet}
          loaded={n.loaded}
          now={n.now}
          onItem={(itemId) => {
            if (itemId) n.markRead(itemId)
            close(false)
          }}
          onMarkAllRead={n.markAllRead}
          system={{ permission: n.system.permission, enabled: n.system.enabled, onToggle: (on) => void n.system.setEnabled(on) }}
          onKeyDown={onKeyDown}
        />
      )}
    </div>
  )
}
