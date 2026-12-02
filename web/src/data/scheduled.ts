/**
 * The public timelock (§12 F-04): a change to the fee bounds, the screening key or the attestation lifetime is
 * proposed on chain and sits in Config.pending for the whole delay before the admin can apply it. Anyone can read
 * it there; the Trust page shows it.
 */
import { formatDate, formatUsdc, relativeTime, shortAddress } from '@/lib/format'
import { fromBase64 } from '@/lib/hex'
import { rpc } from './rpc/pmamm'
// Static: Rollup can hand a dynamic import of this module a namespace without its exports.
import { loadProgram } from '@/lib/buffer-global'
import type { ScheduledChange } from './types'

/** The fields of the SDK's decodeConfig result this reads (Config.pending_eta and Config.pending). */
export interface PendingConfigLike {
  pendingEta: bigint
  pending: { screeningSigner?: { toBase58(): string }; attestationMaxTtl?: bigint; minFee?: bigint; maxFee?: bigint }
}

export function scheduledFromConfig(c: PendingConfigLike): ScheduledChange | null {
  if (c.pendingEta === 0n) return null
  const p = c.pending
  return {
    eta: Number(c.pendingEta),
    ...(p.minFee !== undefined ? { minFee: Number(p.minFee) } : {}),
    ...(p.maxFee !== undefined ? { maxFee: Number(p.maxFee) } : {}),
    ...(p.screeningSigner ? { screeningSigner: p.screeningSigner.toBase58() } : {}),
    ...(p.attestationMaxTtl !== undefined ? { attestationMaxTtl: Number(p.attestationMaxTtl) } : {}),
  }
}

/** Reads the program's Config account and returns the change waiting out its delay, or null. */
export async function readScheduledChange(rpcUrl: string, configAccount: string): Promise<ScheduledChange | null> {
  const r = await rpc<{ value: { data: [string, string] } | null }>({ url: rpcUrl, retries: 2 }, 'getAccountInfo', [
    configAccount,
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  if (!r.value) return null
  const { decodeConfig } = await loadProgram()
  return scheduledFromConfig(decodeConfig(fromBase64(r.value.data[0])))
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
