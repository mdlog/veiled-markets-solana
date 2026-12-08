import { describe, expect, it, vi } from 'vitest'
import { watchScrollForMore, type ScrollWindow } from './useLoadMoreOnScroll'

/** A window that only scrolls when the test says so. */
class FakeWindow implements ScrollWindow {
  scrollY = 0
  innerHeight = 900
  listeners = new Map<string, Set<(e: Event) => void>>()
  addEventListener(type: string, fn: (e: Event) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
  }
  removeEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.get(type)?.delete(fn)
  }
  count() {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0)
  }
  scrollTo(y: number) {
    this.scrollY = y
    for (const fn of [...(this.listeners.get('scroll') ?? [])]) fn(new Event('scroll'))
  }
  wheel(deltaY: number) {
    for (const fn of [...(this.listeners.get('wheel') ?? [])]) fn({ deltaY } as WheelEvent)
  }
}

/** The "Load more" row, `top` px from the top of the screen. */
const button = (top: number) => ({ getBoundingClientRect: () => ({ top }) as DOMRect }) as Element

describe('watchScrollForMore', () => {
  it('loads nothing before the visitor scrolls, even with "Load more" on screen', () => {
    const win = new FakeWindow()
    const onMore = vi.fn()
    watchScrollForMore(button(400), onMore, 0, win)
    expect(onMore).not.toHaveBeenCalled()
  })

  it('loads the next page once when the visitor scrolls down to "Load more", then stops listening', () => {
    const win = new FakeWindow()
    const onMore = vi.fn()
    watchScrollForMore(button(800), onMore, 0, win)
    win.scrollTo(40)
    expect(onMore).toHaveBeenCalledTimes(1)
    win.scrollTo(80)
    expect(onMore).toHaveBeenCalledTimes(1)
    expect(win.count()).toBe(0)
  })

  it('waits while "Load more" is still below the screen', () => {
    const win = new FakeWindow()
    const onMore = vi.fn()
    let top = 1500
    watchScrollForMore({ getBoundingClientRect: () => ({ top }) as DOMRect } as Element, onMore, 0, win)
    win.scrollTo(300)
    expect(onMore).not.toHaveBeenCalled()
    top = 880
    win.scrollTo(920)
    expect(onMore).toHaveBeenCalledTimes(1)
  })

  it('never loads while scrolling up', () => {
    const win = new FakeWindow()
    win.scrollY = 500
    const onMore = vi.fn()
    watchScrollForMore(button(600), onMore, 0, win)
    win.scrollTo(420)
    expect(onMore).not.toHaveBeenCalled()
  })

  it('loads on a downward wheel when the page cannot scroll any further', () => {
    const win = new FakeWindow()
    const onMore = vi.fn()
    watchScrollForMore(button(700), onMore, 0, win)
    win.wheel(-120)
    expect(onMore).not.toHaveBeenCalled()
    win.wheel(120)
    expect(onMore).toHaveBeenCalledTimes(1)
  })

  it('cleans up its listeners', () => {
    const win = new FakeWindow()
    const stop = watchScrollForMore(button(700), vi.fn(), 0, win)
    expect(win.count()).toBeGreaterThan(0)
    stop()
    expect(win.count()).toBe(0)
  })
})
