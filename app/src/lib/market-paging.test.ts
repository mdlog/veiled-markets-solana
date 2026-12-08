import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOAD_MORE_DELAY_MS, MARKETS_PER_PAGE, createPageLoader, marketPage } from './market-paging'

describe('dashboard market pages', () => {
  const markets = Array.from({ length: 30 }, (_, i) => `m${i}`)

  it('shows 12 markets per page', () => {
    expect(MARKETS_PER_PAGE).toBe(12)
    const first = marketPage(markets, 1)
    expect(first.shown).toEqual(markets.slice(0, 12))
    expect(first.remaining).toBe(18)
  })

  it('adds 12 markets for each page loaded', () => {
    expect(marketPage(markets, 2).shown).toHaveLength(24)
    expect(marketPage(markets, 2).remaining).toBe(6)
  })

  it('stops at the end of the list', () => {
    expect(marketPage(markets, 3)).toEqual({ shown: markets, remaining: 0 })
    expect(marketPage([], 1)).toEqual({ shown: [], remaining: 0 })
  })
})

describe('createPageLoader', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const loader = () => {
    const loading: boolean[] = []
    const onPage = vi.fn()
    const l = createPageLoader({ onLoading: (b) => loading.push(b), onPage })
    return { l, loading, onPage }
  }

  it('shows the loading row first, then adds one page after the delay', () => {
    const { l, loading, onPage } = loader()
    l.request()
    expect(loading).toEqual([true])
    vi.advanceTimersByTime(LOAD_MORE_DELAY_MS - 1)
    expect(onPage).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onPage).toHaveBeenCalledTimes(1)
    expect(loading).toEqual([true, false])
  })

  it('loads one page however often it is asked while loading', () => {
    const { l, onPage } = loader()
    l.request()
    l.request()
    l.request()
    vi.advanceTimersByTime(LOAD_MORE_DELAY_MS * 3)
    expect(onPage).toHaveBeenCalledTimes(1)
  })

  it('loads the next page when asked again after one has loaded', () => {
    const { l, onPage } = loader()
    l.request()
    vi.advanceTimersByTime(LOAD_MORE_DELAY_MS)
    l.request()
    vi.advanceTimersByTime(LOAD_MORE_DELAY_MS)
    expect(onPage).toHaveBeenCalledTimes(2)
  })

  it('cancel drops a pending page and clears the loading row', () => {
    const { l, loading, onPage } = loader()
    l.request()
    l.cancel()
    vi.advanceTimersByTime(LOAD_MORE_DELAY_MS * 2)
    expect(onPage).not.toHaveBeenCalled()
    expect(loading).toEqual([true, false])
  })
})
