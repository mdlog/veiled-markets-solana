// The Share button of the market, turbo and launch pages: a menu to post the page on X or Telegram, copy its link, or
// open the system share sheet where the browser has one. The text comes from lib/share.ts (public data only); the
// link is the page's canonical URL, which serve-web.mjs gives a card with the question and the odds.
//
// Radix's dropdown menu does the keyboard (arrows, Home/End, typeahead, Escape back to the button), the outside click
// and the placement; the panel looks like the wallet menu in DashboardHeader.
import { useEffect, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, Link2, MoreHorizontal, Send, Share2 } from 'lucide-react'
import { copyText, telegramShareUrl, xIntentUrl } from '@/lib/share'
import { cn } from '@/lib/utils'

export interface ShareMenuProps {
  /** The page's absolute, canonical URL. */
  url: string
  /** The post's text, without the URL (lib/share.ts). */
  text: string
  /** The page's title, for the system share sheet. */
  title: string
  className?: string
  /** Tests: open from the first render, in place rather than in a portal. */
  defaultOpen?: boolean
  inline?: boolean
}

const TRIGGER =
  'flex items-center gap-2 px-4 py-2 rounded-lg text-xs text-surface-400 hover:text-white hover:bg-white/[0.04] transition-all duration-200 ' +
  'data-[state=open]:text-white data-[state=open]:bg-white/[0.04] outline-none focus-visible:ring-2 focus-visible:ring-brand-400/50'
const ITEM =
  'flex w-full cursor-pointer select-none items-center gap-3 px-3 py-2.5 rounded-xl text-xs text-surface-300 outline-none transition-colors ' +
  'hover:text-white hover:bg-white/[0.04] data-[highlighted]:text-white data-[highlighted]:bg-white/[0.06]'
const PANEL_STYLE: React.CSSProperties = {
  background: 'linear-gradient(135deg, rgb(var(--panel-hi) / var(--menu-alpha-a)) 0%, rgb(var(--panel) / var(--menu-alpha-b)) 100%)',
  border: '1px solid rgb(var(--ov) / calc(0.06 * var(--ov-gain)))',
  backdropFilter: 'blur(20px)',
}

/** X's mark (the lucide set in this app has only the old bird). */
function XMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={className} fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  )
}

const NEW_TAB = <span className="sr-only"> (opens in a new tab)</span>

export function ShareMenu({ url, text, title, className, defaultOpen, inline }: ShareMenuProps) {
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  const copy = async () => {
    const ok = await copyText(url)
    setCopied(ok ? 'copied' : 'failed')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(null), 2000)
  }
  const more = async () => {
    try {
      await navigator.share({ title, text, url })
    } catch {
      /* closed, or not allowed here */
    }
  }

  const panel = (
    <DropdownMenu.Content
      align="start"
      sideOffset={8}
      collisionPadding={12}
      aria-label="Share this page"
      data-testid="share-menu"
      className="z-50 w-60 max-w-[calc(100vw_-_24px)] rounded-2xl p-1.5 shadow-elevated-lg"
      style={PANEL_STYLE}
    >
      <DropdownMenu.Item asChild className={ITEM}>
        <a href={xIntentUrl(text, url)} target="_blank" rel="noopener noreferrer" data-testid="share-x">
          <XMark className="h-4 w-4 flex-shrink-0" />
          Post on X{NEW_TAB}
        </a>
      </DropdownMenu.Item>
      <DropdownMenu.Item asChild className={ITEM}>
        <a href={telegramShareUrl(text, url)} target="_blank" rel="noopener noreferrer" data-testid="share-telegram">
          <Send aria-hidden className="h-4 w-4 flex-shrink-0" />
          Share on Telegram{NEW_TAB}
        </a>
      </DropdownMenu.Item>
      <DropdownMenu.Item className={ITEM} onSelect={() => void copy()} data-testid="share-copy">
        <Link2 aria-hidden className="h-4 w-4 flex-shrink-0" />
        Copy link
      </DropdownMenu.Item>
      {canShare && (
        <>
          <DropdownMenu.Separator className="mx-2 my-1 h-px bg-white/[0.04]" />
          <DropdownMenu.Item className={ITEM} onSelect={() => void more()} data-testid="share-more">
            <MoreHorizontal aria-hidden className="h-4 w-4 flex-shrink-0" />
            More options…
          </DropdownMenu.Item>
        </>
      )}
    </DropdownMenu.Content>
  )

  return (
    <>
      <DropdownMenu.Root modal={false} defaultOpen={defaultOpen}>
        <DropdownMenu.Trigger className={cn(TRIGGER, className)} data-testid="share-button">
          {copied === 'copied' ? <Check aria-hidden className="w-3.5 h-3.5 text-yes-400" /> : <Share2 aria-hidden className="w-3.5 h-3.5" />}
          {copied === 'copied' ? 'Link copied' : copied === 'failed' ? 'Could not copy' : 'Share'}
        </DropdownMenu.Trigger>
        {inline ? panel : <DropdownMenu.Portal>{panel}</DropdownMenu.Portal>}
      </DropdownMenu.Root>
      <span role="status" aria-live="polite" className="sr-only">
        {copied === 'copied' ? 'Link copied' : copied === 'failed' ? 'Could not copy the link' : ''}
      </span>
    </>
  )
}
