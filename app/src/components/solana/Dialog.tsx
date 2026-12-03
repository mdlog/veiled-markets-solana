import * as D from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/solana/cn'

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
  trigger,
  locked,
  raised,
}: {
  open?: boolean
  onOpenChange?: (o: boolean) => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  className?: string
  trigger?: ReactNode
  /** While a private action runs the dialog stays open, so its progress and receipt are not lost. */
  locked?: boolean
  /** Above the app's own overlays (the parlay checkout): the deposit a trade ticket asks for opens over it. */
  raised?: boolean
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <D.Trigger asChild>{trigger}</D.Trigger>}
      <D.Portal>
        <D.Overlay
          className={cn('fixed inset-0 z-50 bg-ink-0/75 backdrop-blur-[2px] data-[state=open]:animate-[enter_200ms_ease-out]', raised && '!z-[80]')}
        />
        <D.Content
          onEscapeKeyDown={(e) => locked && e.preventDefault()}
          onPointerDownOutside={(e) => locked && e.preventDefault()}
          className={cn(
            raised && '!z-[80]',
            'fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-panel border border-line-strong bg-ink-1 p-5 shadow-dialog focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-[min(560px,calc(100vw-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-panel sm:p-6',
            className,
          )}
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <D.Title className="text-title text-ivory">{title}</D.Title>
              {description ? (
                <D.Description className="mt-1 text-body-sm text-muted">{description}</D.Description>
              ) : (
                <D.Description className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</D.Description>
              )}
            </div>
            <D.Close
              disabled={locked}
              title={locked ? 'Available when this finishes' : undefined}
              className="-mr-2 -mt-1 inline-flex h-10 w-10 items-center justify-center rounded-ctl text-muted hover:bg-white/5 hover:text-ivory disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Close"
            >
              <X aria-hidden className="h-4 w-4" />
            </D.Close>
          </div>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
