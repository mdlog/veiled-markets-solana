import { describe, expect, it } from 'vitest'
import { MARKETS_PER_PAGE, marketPage } from './market-paging'

describe('dashboard market pages', () => {
  const markets = ['a', 'b', 'c']

  it('shows one market per page', () => {
    expect(MARKETS_PER_PAGE).toBe(1)
    expect(marketPage(markets, 1)).toEqual({ shown: ['a'], remaining: 2 })
  })

  it('adds one market for each page loaded', () => {
    expect(marketPage(markets, 2)).toEqual({ shown: ['a', 'b'], remaining: 1 })
  })

  it('stops at the end of the list', () => {
    expect(marketPage(markets, 5)).toEqual({ shown: ['a', 'b', 'c'], remaining: 0 })
    expect(marketPage([], 1)).toEqual({ shown: [], remaining: 0 })
  })
})
