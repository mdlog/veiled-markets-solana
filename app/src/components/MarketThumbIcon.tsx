import { cn } from '@/lib/utils'
import { isContainThumbnail, thumbnailFallback } from '@/lib/market-thumbnails'

/**
 * A market's picture as a small square, as its card shows it (lib/market-thumbnails: the creator's image, a matched
 * coin logo or photo, else the category's): a coin logo fitted inside, a photo filling the square. A broken image
 * falls back to the category's, then hides. Used by the feeds that scroll a list of markets (the dashboard's Recent
 * Activity, the market page's Other Markets), sized by `className`.
 */
export function MarketThumbIcon({ url, category, className, testId }: { url: string; category: number; className?: string; testId?: string }) {
  const contain = isContainThumbnail(url)
  return (
    <div
      className={cn('shrink-0 overflow-hidden rounded-lg bg-surface-800', contain && 'flex items-center justify-center p-1', className)}
      data-testid={testId}
    >
      <img
        src={url}
        alt=""
        decoding="async"
        className={cn('h-full w-full', contain ? 'object-contain' : 'object-cover')}
        onError={thumbnailFallback(category)}
      />
    </div>
  )
}
