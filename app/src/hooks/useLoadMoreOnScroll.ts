import { useCallback, useEffect, useRef, useState } from 'react'

/** The parts of `window` the watcher uses. */
export type ScrollWindow = Pick<Window, 'addEventListener' | 'removeEventListener' | 'scrollY' | 'innerHeight'>

/**
 * Calls `onMore` once, the first time the visitor scrolls down (or turns the wheel down on a page that cannot scroll
 * further) while `node` is within `margin` px of the bottom of the screen; then stops listening. Nothing loads
 * until the visitor scrolls, so a tall screen still starts with one page.
 */
export function watchScrollForMore(node: Element, onMore: () => void, margin: number, win: ScrollWindow | undefined = globalThis.window): () => void {
  if (!win) return () => {}
  let lastY = win.scrollY
  const near = () => node.getBoundingClientRect().top <= win.innerHeight + margin
  const stop = () => {
    win.removeEventListener('scroll', onScroll)
    win.removeEventListener('wheel', onWheel)
  }
  const load = () => {
    stop()
    onMore()
  }
  function onScroll() {
    const down = win!.scrollY > lastY
    lastY = win!.scrollY
    if (down && near()) load()
  }
  function onWheel(e: Event) {
    if ((e as WheelEvent).deltaY > 0 && near()) load()
  }
  win.addEventListener('scroll', onScroll, { passive: true })
  win.addEventListener('wheel', onWheel, { passive: true })
  return stop
}

/**
 * Loads the next page when the visitor scrolls down to the returned sentinel (the list's "Load more" row), one page
 * per scroll. `step` changes after every load (pass the page count): the watcher is made again for the next page.
 */
export function useLoadMoreOnScroll(onMore: () => void, enabled: boolean, step: number, margin = 0) {
  const [node, setNode] = useState<Element | null>(null)
  const more = useRef(onMore)
  more.current = onMore

  useEffect(() => {
    if (!enabled || !node) return
    return watchScrollForMore(node, () => more.current(), margin)
  }, [enabled, node, step, margin])

  return useCallback((el: Element | null) => setNode(el), [])
}
