import { describe, expect, it } from 'vitest'
import { formatTurboDelta, formatTurboPrice, turboDeltaFloor, turboPriceDecimals } from './turbo-price'

describe('turbo price decimals', () => {
  it('shows LINK with three decimals at any price', () => {
    expect(turboPriceDecimals('LINK', 7.38814)).toBe(3)
    expect(turboPriceDecimals('LINK', 18.5)).toBe(3)
    expect(turboPriceDecimals('link')).toBe(3)
    expect(formatTurboPrice('LINK', 7.38814)).toBe('$7.388')
    expect(formatTurboPrice('LINK', 7.36)).toBe('$7.360')
  })

  it('keeps two decimals for SOL, BTC and ETH', () => {
    expect(formatTurboPrice('SOL', 59.53564803)).toBe('$59.54')
    expect(formatTurboPrice('BTC', 43857.16)).toBe('$43,857.16')
    expect(formatTurboPrice('ETH', 1407.20855849)).toBe('$1,407.21')
  })

  it('gives any price under $10 three decimals', () => {
    expect(turboPriceDecimals('DOGE', 0.4123)).toBe(3)
    expect(turboPriceDecimals('SOL', 59)).toBe(2)
    expect(turboPriceDecimals('SOL', null)).toBe(2)
  })

  it('shows a LINK move of a few tenths of a cent', () => {
    expect(formatTurboDelta('LINK', 7.364 - 7.361)).toBe('$0.003')
    expect(formatTurboDelta('LINK', -0.0124)).toBe('$0.012')
    expect(formatTurboDelta('SOL', 0.137, 59.1)).toBe('$0.14')
  })

  it('shows the pill from half of the last decimal', () => {
    expect(turboDeltaFloor('LINK')).toBeCloseTo(0.0005)
    expect(turboDeltaFloor('BTC', 43857)).toBeCloseTo(0.005)
    expect(Math.abs(7.3612 - 7.3606) >= turboDeltaFloor('LINK')).toBe(true)
    expect(Math.abs(7.3603 - 7.3601) >= turboDeltaFloor('LINK')).toBe(false)
  })
})
