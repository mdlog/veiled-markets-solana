import { describe, expect, it } from 'vitest'
import { countdown, formatBps, formatCents, formatShares, formatUsdc, parseAmount, shortAddress } from '@/lib/format'
import { explainError } from '@/lib/errors'
import { DataError } from '@/data/types'

describe('format', () => {
  it('always carries units', () => {
    expect(formatUsdc(12_345_678)).toBe('12.35 USDC')
    expect(formatUsdc(12_345_678n, { unit: false })).toBe('12.35')
    expect(formatUsdc(1_234_000_000_000, { compact: true })).toBe('1.2M USDC')
    expect(formatShares(212_400_000, 'yes')).toBe('212.4 YES')
    expect(formatCents(0.4712)).toBe('47.1¢')
    expect(formatCents(0.0004)).toBe('<0.1¢')
    expect(formatCents(0.9996)).toBe('>99.9¢')
    expect(formatBps(50)).toBe('0.50%')
    expect(formatBps(200)).toBe('2%')
  })

  it('parses typed amounts to base units and rejects the rest', () => {
    expect(parseAmount('1,234.5')).toBe(1_234_500_000)
    expect(parseAmount('0.000001')).toBe(1)
    expect(parseAmount('.5')).toBe(500_000)
    expect(parseAmount('0.0000001')).toBeNull()
    expect(parseAmount('1e3')).toBeNull()
    expect(parseAmount('')).toBeNull()
    expect(parseAmount('-1')).toBeNull()
  })

  it('truncates addresses and counts down', () => {
    expect(shortAddress('AQA47MTu7fDhNKqAc1f8rmGBX2jFhmpgUboxh17Ciz8i')).toBe('AQA4…iz8i')
    expect(countdown(1000 + 2 * 86400 + 4 * 3600, 1000)).toBe('2d 4h')
    expect(countdown(1000 + 8 * 60 + 3, 1000)).toBe('8m 03s')
    expect(countdown(999, 1000)).toBe('ended')
  })
})

describe('errors', () => {
  it('gives every error a plain next step', () => {
    const e = explainError(new DataError('slippage', 'The price moved past your limit.'))
    expect(e.next).toMatch(/notes were not spent/)
    const withNext = explainError(new DataError('cap-exceeded', 'Too much.', 'Deposit at most 10,000 USDC.'))
    expect(withNext.next).toBe('Deposit at most 10,000 USDC.')
    const technical = explainError(new DataError('proof-failed', 'Building the proof failed.', 'Error: assert failed at line 42'))
    expect(technical.detail).toMatch(/assert/)
    expect(explainError(new Error('boom'))).toMatchObject({ code: 'unknown', detail: 'boom' })
  })
})
