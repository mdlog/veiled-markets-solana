import { useCallback, useEffect, useRef, useState } from 'react'

type ObserverCtor = new (cb: IntersectionObserverCallback, init?: IntersectionObserverInit) => Pick<IntersectionObserver, 'observe' | 'disconnect'>

/**
 * Watches `node` and calls `onMore` once, the first time it comes within `margin` of the viewport's bottom.
 * Returns the cleanup; without IntersectionObserver it does nothing (the list's own button stays).
 */
export function observeForMore(node: Element, onMore: () => void, margin: string, IO: ObserverCtor | undefined = globalThis.IntersectionObserver): () => void {
  if (!IO) return () => {}
  const io = new IO(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect()
        onMore()
      }
    },
    { rootMargin: `0px 0px ${margin} 0px` },
  )
  io.observe(node)
  return () => io.disconnect()
}

/**
 * Loads the next page when the returned sentinel comes within `margin` of the viewport, so a list grows as the
 * visitor scrolls instead of waiting for a "Load more" click. `step` changes after every load (pass the visible
 * count): the observer is made again, so a sentinel still in view on a tall screen loads the next page too.
 */
export function useLoadMoreOnScroll(onMore: () => void, enabled: boolean, step: number, margin = '600px') {
  const [node, setNode] = useState<Element | null>(null)
  const more = useRef(onMore)
  more.current = onMore

  useEffect(() => {
    if (!enabled || !node) return
    return observeForMore(node, () => more.current(), margin)
  }, [enabled, node, step, margin])

  return useCallback((el: Element | null) => setNode(el), [])
}
