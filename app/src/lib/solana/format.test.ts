import { describe, expect, it } from 'vitest'
import { formatUsdc, formatUsdcChange } from './format'

describe('formatUsdcChange', () => {
  it('signs a gain with a plus, a loss with a true minus, and no change with ±', () => {
    expect(formatUsdcChange(2_212_000n)).toBe('+2.21 USDC')
    expect(formatUsdcChange(-588_000n)).toBe('−0.59 USDC')
    expect(formatUsdcChange(0n)).toBe('±0.00 USDC')
    expect(formatUsdcChange(-1_200_000, { unit: false })).toBe('−1.20')
    // Formats like formatUsdc, sign aside.
    expect(formatUsdcChange(12_345_678n, { unit: false })).toBe(`+${formatUsdc(12_345_678n, { unit: false })}`)
  })
})
