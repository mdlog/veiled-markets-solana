// "Launch with the crowd" on the create page (LAUNCH-DESIGN §1 step 1): instead of funding the market now, the creator
// sets a funding target and a funding window, and the API's relayer proposes the launch (POST /v1/venue/launches), so
// no wallet is named and nothing is spent. The terms are checked here as the API and the program check them (the SDK
// twin's checkLaunchTerms), and become the route's body once the text is stored.
//
// Launches open Yes/No markets only, so the choice is offered for a two-outcome text.
import type { VenueLaunchProposeRequest } from '../../../../packages/sdk/src/api/types.ts'
import { venueLaunch } from '../solana/venue-sdk'

export type LaunchMode = 'fund' | 'crowd'
export type FundingPreset = '6h' | '24h' | '3d' | '7d' | 'custom'

const HOUR = 3_600
const DAY = 86_400

export const FUNDING_PRESETS: { id: Exclude<FundingPreset, 'custom'>; label: string; sec: number }[] = [
  { id: '6h', label: '6 hours', sec: 6 * HOUR },
  { id: '24h', label: '24 hours', sec: DAY },
  { id: '3d', label: '3 days', sec: 3 * DAY },
  { id: '7d', label: '7 days', sec: 7 * DAY },
]

/** The crowd launch's fields on the liquidity step, as typed. */
export interface CrowdTerms {
  /** USDC, decimal. */
  target: string
  window: FundingPreset
  /** The custom window: a number of `customUnit`. */
  customValue: string
  customUnit: 'hours' | 'days'
}

export const DEFAULT_CROWD: CrowdTerms = { target: '100', window: '24h', customValue: '2', customUnit: 'days' }

/** A crowd launch is offered for a Yes/No text only: the market a launch opens has two outcomes. */
export const crowdAllowed = (outcomes: readonly string[]): boolean => outcomes.length === 2

/** A decimal USDC amount (at most 6 decimals) in micro-USDC, or null when it is not one. */
export function parseUsdcAmount(v: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{0,6}))?$/.exec(v.trim())
  if (!m) return null
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0') || '0')
}

/** The smallest funding target the program takes: 100 USDC, and 20 times the creation fee (its 5 % covers the fee). */
export const minTarget = (creationFee: bigint): bigint => venueLaunch.minThreshold(creationFee)

/** The funding window in seconds, or null when the custom value is not a positive number. */
export function fundingWindowSec(t: CrowdTerms): number | null {
  if (t.window !== 'custom') return FUNDING_PRESETS.find((p) => p.id === t.window)!.sec
  const v = Number(t.customValue)
  if (!t.customValue.trim() || !Number.isFinite(v) || v <= 0) return null
  return Math.round(v * (t.customUnit === 'days' ? DAY : HOUR))
}

/** The window in words: "24 hours", "3 days", "36 hours". */
export function fundingWindowLabel(t: CrowdTerms): string {
  const preset = FUNDING_PRESETS.find((p) => p.id === t.window)
  if (preset) return preset.label
  const sec = fundingWindowSec(t)
  if (sec === null) return 'not set'
  if (sec % DAY === 0) return `${sec / DAY} ${sec === DAY ? 'day' : 'days'}`
  const h = Math.round((sec / HOUR) * 10) / 10
  return `${h} ${h === 1 ? 'hour' : 'hours'}`
}

/** A micro-USDC amount as plain USDC: 100000000 -> "100", 2500000 -> "2.5". */
export function usdcText(micro: bigint): string {
  const whole = micro / 1_000_000n
  const frac = (micro % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${whole.toLocaleString('en-US')}${frac ? `.${frac}` : ''}`
}

/** Why the target or the window would be refused, in plain words; null when both are fine. */
export function crowdTermsError(t: CrowdTerms, creationFee: bigint): string | null {
  const target = parseUsdcAmount(t.target)
  if (target === null) return 'Enter the funding target in USDC, for example 100.'
  const min = minTarget(creationFee)
  if (target < min) {
    return min > venueLaunch.LAUNCH_MIN_THRESHOLD
      ? `The funding target must be at least ${usdcText(min)} USDC: 20 times the creation fee, so the 5% launch fee is at least the creation fee.`
      : `The funding target must be at least ${usdcText(min)} USDC.`
  }
  const sec = fundingWindowSec(t)
  if (sec === null) return `Enter the funding window as a number of ${t.customUnit}.`
  if (sec < venueLaunch.LAUNCH_MIN_FUNDING || sec > venueLaunch.LAUNCH_MAX_FUNDING) return 'The funding window must be between 1 hour and 14 days.'
  return null
}

/** When funding would end for a window of `windowSec` started at `now` (with the margin the API asks for). */
export const fundingEnds = (now: number, windowSec: number): number => venueLaunch.launchFundingDeadline(now, windowSec)

/** Room for the time between this check and the proposal (the review, the market standards check). */
const CLOSE_SLACK_SEC = 300

/**
 * The earliest betting deadline for a window started at `now`: the market opens at the latest when funding ends and
 * must trade for an hour at least (CREATE_CLOSE_MIN_DELAY), plus a few minutes for the proposal to be sent; rounded up
 * to the minute, as the deadline inputs take whole minutes.
 */
export function earliestClose(now: number, windowSec: number): number {
  return Math.ceil((fundingEnds(now, windowSec) + venueLaunch.CREATE_CLOSE_MIN_DELAY + CLOSE_SLACK_SEC) / 60) * 60
}

const when = (t: number) => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Why the betting deadline is too early for this funding window, with the fix; null when it leaves the hour. */
export function crowdCloseError(closeTs: number, windowSec: number, now: number): string | null {
  const min = earliestClose(now, windowSec)
  if (closeTs >= min) return null
  return `With a crowd launch, trading must stay open at least 1 hour after the funding window ends. Set the betting deadline to ${when(min)} or later, or pick a shorter funding window.`
}

/**
 * POST /v1/venue/launches' body for the stored text `hash`, with the funding deadline taken from `now`: call it right
 * before sending, so the window still clears the API's margin. Funding ends an hour before trading closes at the
 * latest, so a slow standards check shortens the window by those seconds instead of failing the proposal.
 */
export function proposeBody(hash: string, t: CrowdTerms, o: { now: number; closeTs: number; resolutionTs: number }): VenueLaunchProposeRequest {
  const target = parseUsdcAmount(t.target)
  const sec = fundingWindowSec(t)
  if (target === null || sec === null) throw new Error('Set the funding target and the funding window first.')
  return {
    metadata_hash: hash,
    close_ts: o.closeTs,
    resolution_deadline: o.resolutionTs,
    funding_deadline: Math.min(fundingEnds(o.now, sec), o.closeTs - venueLaunch.CREATE_CLOSE_MIN_DELAY),
    threshold: target.toString(),
  }
}
