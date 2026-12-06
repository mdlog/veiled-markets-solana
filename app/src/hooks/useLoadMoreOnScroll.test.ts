import { describe, expect, it, vi } from 'vitest'
import { observeForMore } from './useLoadMoreOnScroll'

class FakeIO {
  static last: FakeIO
  observed: unknown[] = []
  disconnected = false
  constructor(public cb: IntersectionObserverCallback, public init?: IntersectionObserverInit) { FakeIO.last = this }
  observe(n: unknown) { this.observed.push(n) }
  disconnect() { this.disconnected = true }
  fire(isIntersecting: boolean) { this.cb([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver) }
}

describe('observeForMore', () => {
  const node = {} as Element
  it('loads more once the end of the list nears the viewport, then stops watching', () => {
    const onMore = vi.fn()
    observeForMore(node, onMore, '600px', FakeIO)
    const io = FakeIO.last
    expect(io.observed).toEqual([node])
    expect(io.init?.rootMargin).toBe('0px 0px 600px 0px')
    io.fire(false)
    expect(onMore).not.toHaveBeenCalled()
    io.fire(true)
    expect(onMore).toHaveBeenCalledTimes(1)
    expect(io.disconnected).toBe(true)
  })
  it('cleans up by disconnecting', () => {
    const stop = observeForMore(node, vi.fn(), '600px', FakeIO)
    stop()
    expect(FakeIO.last.disconnected).toBe(true)
  })
  it('does nothing without IntersectionObserver (the button stays)', () => {
    const onMore = vi.fn()
    expect(() => observeForMore(node, onMore, '600px', undefined)()).not.toThrow()
    expect(onMore).not.toHaveBeenCalled()
  })
})
