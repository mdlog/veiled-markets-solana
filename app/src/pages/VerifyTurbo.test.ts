// The copy and checks the turbo pages derive from a round's oracle and close window.
import { describe, expect, it } from 'vitest'
import { closeInWindow, offsetWords } from './VerifyTurbo'
import { settleText } from '@/components/TurboMarketPanel'
import { sourceForOracles, TURBO_SOURCES } from '@/hooks/useTurboPriceSource'

describe('VerifyTurbo timing', () => {
  it('accepts a close published from the close to the end of its window, and nothing outside', () => {
    expect(closeInWindow(1000, 1000, 30)).toBe(true)
    expect(closeInWindow(1030, 1000, 30)).toBe(true)
    expect(closeInWindow(999, 1000, 30)).toBe(false)
    expect(closeInWindow(1031, 1000, 30)).toBe(false)
  })
  it('says how far a publish time is from the open or the close', () => {
    expect(offsetWords(998, 1000)).toBe('2 s before')
    expect(offsetWords(1001, 1000)).toBe('1 s after')
    expect(offsetWords(1000, 1000)).toBe('exactly at')
  })
})

describe('settleText', () => {
  it("names the round's oracle and its close window", () => {
    expect(settleText({ oracle: 'chainlink', closeWindow: 30 })).toBe(
      'The round settles from the first Chainlink price published at or after the close; the program accepts one published up to 30 s after it.',
    )
    expect(settleText({ oracle: 'pyth', closeWindow: 150 })).toContain('first Pyth price')
    expect(settleText({ oracle: 'pyth', closeWindow: 150 })).toContain('up to 150 s after it')
  })
  it('stays generic until the round is read', () => {
    expect(settleText(null)).not.toMatch(/Pyth|Chainlink|\d+ s/)
  })
})

describe('price source', () => {
  it('is Chainlink for Chainlink feeds, Pyth for Pyth feeds, and names both when mixed', () => {
    expect(sourceForOracles(['chainlink', 'chainlink']).short).toBe('Chainlink')
    expect(sourceForOracles(['pyth']).label).toBe('Pyth-resolved')
    expect(sourceForOracles(['chainlink', 'pyth']).short).toBe('Chainlink and Pyth')
    expect(sourceForOracles([]).short).toBe('Chainlink')
  })
  it("links a Chainlink feed's account on the explorer, or Chainlink's feed list without one", () => {
    const account = '99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR'
    expect(TURBO_SOURCES.chainlink.feedUrl('SOL', account)).toBe(`https://explorer.solana.com/address/${account}?cluster=devnet`)
    expect(TURBO_SOURCES.chainlink.feedText('SOL', account)).toBe('explorer.solana.com/address/99B2…ynrR')
    expect(TURBO_SOURCES.chainlink.feedUrl('SOL')).toBe('https://docs.chain.link/data-feeds/price-feeds/addresses?network=solana')
  })
})
