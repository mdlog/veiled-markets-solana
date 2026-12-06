// "Launch with the crowd" on the create page: the funding target and window as typed, checked the way the API and
// the program check them, and the body of POST /v1/venue/launches.
import { describe, expect, it } from 'vitest'
import { venueLaunch } from '../solana/venue-sdk'
import {
  DEFAULT_CROWD, crowdAllowed, crowdCloseError, crowdTermsError, earliestClose, fundingEnds, fundingWindowLabel, fundingWindowSec,
  minTarget, parseUsdcAmount, proposeBody, usdcText, type CrowdTerms,
} from './crowd-launch'

const NOW = 1_796_517_151
const HOUR = 3_600
const DAY = 86_400
const U = 1_000_000n
const terms = (o: Partial<CrowdTerms> = {}): CrowdTerms => ({ ...DEFAULT_CROWD, ...o })

describe('crowd launch terms', () => {
  it('is offered for a Yes/No text only', () => {
    expect(crowdAllowed(['Yes', 'No'])).toBe(true)
    expect(crowdAllowed(['A', 'B', 'C'])).toBe(false)
    expect(crowdAllowed(['Yes'])).toBe(false)
  })

  it('reads USDC amounts exactly, up to 6 decimals', () => {
    expect(parseUsdcAmount('100')).toBe(100n * U)
    expect(parseUsdcAmount(' 2.5 ')).toBe(2_500_000n)
    expect(parseUsdcAmount('0.000001')).toBe(1n)
    expect(parseUsdcAmount('100.')).toBe(100n * U)
    for (const bad of ['', 'abc', '-1', '1e3', '1.0000001', '.5']) expect(parseUsdcAmount(bad)).toBeNull()
    expect(usdcText(100n * U)).toBe('100')
    expect(usdcText(2_500_000n)).toBe('2.5')
    expect(usdcText(1_250n * U)).toBe('1,250')
  })

  it('the minimum target is the program\'s: 100 USDC, or 20 times the creation fee', () => {
    expect(minTarget(0n)).toBe(100n * U)
    expect(minTarget(5n * U)).toBe(100n * U)
    expect(minTarget(10n * U)).toBe(200n * U)
    expect(minTarget(7n * U)).toBe(venueLaunch.minThreshold(7n * U))
  })

  it('windows: the presets, and a custom number of hours or days', () => {
    expect(fundingWindowSec(terms({ window: '6h' }))).toBe(6 * HOUR)
    expect(fundingWindowSec(terms({ window: '24h' }))).toBe(DAY)
    expect(fundingWindowSec(terms({ window: '3d' }))).toBe(3 * DAY)
    expect(fundingWindowSec(terms({ window: '7d' }))).toBe(7 * DAY)
    expect(fundingWindowSec(terms({ window: 'custom', customValue: '36', customUnit: 'hours' }))).toBe(36 * HOUR)
    expect(fundingWindowSec(terms({ window: 'custom', customValue: '1.5', customUnit: 'days' }))).toBe(1.5 * DAY)
    for (const v of ['', '0', '-2', 'x']) expect(fundingWindowSec(terms({ window: 'custom', customValue: v }))).toBeNull()
    expect(fundingWindowLabel(terms({ window: '3d' }))).toBe('3 days')
    expect(fundingWindowLabel(terms({ window: 'custom', customValue: '36', customUnit: 'hours' }))).toBe('36 hours')
    expect(fundingWindowLabel(terms({ window: 'custom', customValue: '2', customUnit: 'days' }))).toBe('2 days')
    expect(fundingWindowLabel(terms({ window: 'custom', customValue: '1', customUnit: 'days' }))).toBe('1 day')
  })

  it('refuses a target below the minimum and a window outside 1 hour to 14 days, in plain words', () => {
    expect(crowdTermsError(DEFAULT_CROWD, 0n)).toBeNull()
    expect(crowdTermsError(terms({ target: '' }), 0n)).toMatch(/Enter the funding target/)
    expect(crowdTermsError(terms({ target: '99.99' }), 0n)).toBe('The funding target must be at least 100 USDC.')
    expect(crowdTermsError(terms({ target: '150' }), 10n * U)).toMatch(/at least 200 USDC: 20 times the creation fee/)
    expect(crowdTermsError(terms({ target: '200' }), 10n * U)).toBeNull()
    expect(crowdTermsError(terms({ window: 'custom', customValue: '' }), 0n)).toBe('Enter the funding window as a number of days.')
    expect(crowdTermsError(terms({ window: 'custom', customValue: '0.5', customUnit: 'hours' }), 0n)).toMatch(/between 1 hour and 14 days/)
    expect(crowdTermsError(terms({ window: 'custom', customValue: '15', customUnit: 'days' }), 0n)).toMatch(/between 1 hour and 14 days/)
    expect(crowdTermsError(terms({ window: 'custom', customValue: '1', customUnit: 'hours' }), 0n)).toBeNull()
    expect(crowdTermsError(terms({ window: 'custom', customValue: '14', customUnit: 'days' }), 0n)).toBeNull()
  })

  it('funding ends inside the bounds the API checks, whatever the window', () => {
    const margin = venueLaunch.LAUNCH_LAND_MARGIN_SEC
    expect(fundingEnds(NOW, DAY)).toBe(NOW + DAY)
    expect(fundingEnds(NOW, HOUR)).toBe(NOW + HOUR + 2 * margin)
    expect(fundingEnds(NOW, 14 * DAY)).toBe(NOW + 14 * DAY - margin)
  })

  it('the betting deadline must leave trading an hour after funding ends, and says how to fix it', () => {
    const min = earliestClose(NOW, DAY)
    expect(min % 60).toBe(0)
    expect(min).toBeGreaterThanOrEqual(fundingEnds(NOW, DAY) + venueLaunch.CREATE_CLOSE_MIN_DELAY)
    expect(crowdCloseError(min, DAY, NOW)).toBeNull()
    const msg = crowdCloseError(min - 60, DAY, NOW)
    expect(msg).toMatch(/trading must stay open at least 1 hour after the funding window ends/)
    expect(msg).toMatch(/Set the betting deadline to .+ or later, or pick a shorter funding window\./)
    expect(crowdCloseError(NOW + 2 * DAY, 3 * DAY, NOW)).not.toBeNull()
    expect(crowdCloseError(NOW + 2 * DAY, 6 * HOUR, NOW)).toBeNull()
  })

  it("the route's body: the stored hash, the times, the target in micro-USDC, funding ending from now", () => {
    const closeTs = NOW + 3 * DAY
    const body = proposeBody('ab'.repeat(32), terms({ target: '250.5' }), { now: NOW, closeTs, resolutionTs: closeTs + 2 * DAY })
    expect(body).toEqual({
      metadata_hash: 'ab'.repeat(32),
      close_ts: closeTs,
      resolution_deadline: closeTs + 2 * DAY,
      funding_deadline: NOW + DAY,
      threshold: '250500000',
    })
    // The SDK twin of the program's checks takes it.
    expect(
      venueLaunch.checkLaunchTerms(
        { fundingDeadline: body.funding_deadline, closeTs: body.close_ts, resolutionDeadline: body.resolution_deadline, threshold: BigInt(body.threshold) },
        { now: NOW, creationFee: 0n, voteWindow: 12 * HOUR, disputeWindow: DAY },
      ),
    ).toBeNull()
  })

  it('a slow check shortens the window rather than leaving trading under an hour', () => {
    // Validated at NOW for a close 1 h 6 min after a 24 h window; proposed 10 minutes later.
    const closeTs = earliestClose(NOW, DAY)
    const body = proposeBody('ab'.repeat(32), DEFAULT_CROWD, { now: NOW + 600, closeTs, resolutionTs: closeTs + 2 * DAY })
    expect(body.funding_deadline).toBe(closeTs - venueLaunch.CREATE_CLOSE_MIN_DELAY)
    expect(() => proposeBody('ab'.repeat(32), terms({ target: 'x' }), { now: NOW, closeTs, resolutionTs: closeTs + DAY })).toThrow(/funding target/)
  })
})
