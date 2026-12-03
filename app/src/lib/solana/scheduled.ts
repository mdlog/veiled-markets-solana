/**
 * The public timelock (§12 F-04): a change to the fee bounds, the screening key or the attestation lifetime is
 * proposed on chain and sits in Config.pending for the whole delay before the admin can apply it. Anyone can read
 * it there; the API serves it in /v1/config `pending_change`, and the Trust page shows it.
 */
import { formatDate, formatUsdc, relativeTime, shortAddress } from './format'
import { readConfig } from './api'
import { DataError } from './errors'
import type { ScheduledChange } from './types'

/** The change waiting out its delay, or null. An API that does not serve `pending_change` is an error, not "none". */
export async function readScheduledChange(): Promise<ScheduledChange | null> {
  const c = await readConfig()
  if (c.scheduledChange === undefined) throw new DataError('network', 'This API does not serve the scheduled config change.')
  return c.scheduledChange
}

/** "relayer fee cap 1.00 USDC → 0.50 USDC", one line per changed value. */
export function describeChange(c: ScheduledChange, current: { minFee: number; maxFee: number }): string[] {
  const out: string[] = []
  if (c.maxFee !== undefined) out.push(`relayer fee cap ${formatUsdc(current.maxFee)} → ${formatUsdc(c.maxFee)}`)
  if (c.minFee !== undefined) out.push(`minimum relayer fee ${formatUsdc(current.minFee)} → ${formatUsdc(c.minFee)}`)
  if (c.screeningSigner) out.push(`screening key → ${shortAddress(c.screeningSigner, 6, 6)}`)
  if (c.attestationMaxTtl !== undefined) out.push(`attestation lifetime → ${Math.round(c.attestationMaxTtl / 60)} min`)
  return out.length ? out : ['no value changes']
}

/** "takes effect at 2 Dec 2026, 14:32 UTC (in 10 minutes)", or that its delay has run out. */
export function whenChange(c: ScheduledChange, nowSec = Date.now() / 1000): string {
  return c.eta > nowSec
    ? `takes effect at ${formatDate(c.eta)} at the earliest (${relativeTime(c.eta, nowSec)})`
    : `its delay ended ${formatDate(c.eta)}; the admin can apply it now`
}
