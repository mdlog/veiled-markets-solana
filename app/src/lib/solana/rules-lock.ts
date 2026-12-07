// "Rules locked" on a venue market, checked by the trader's own browser before a trade:
//   1. the question, outcomes, rules and source the page shows hash (sha256 of their canonical JSON, as the SDK hashes
//      them at creation) to the metadata_hash stored on the Market account, read straight from the Solana RPC rather
//      than from the Veiled API;
//   2. the low 63 bits of that hash are the market id in the URL, so the id itself commits to the rules;
//   3. the resolution schedule the venue's parameters fix for the market (votes, disputes, committee, deadline).
import type { VenueMetadata } from '@veiled/sdk/api/types'
import { RPC_URL } from './config'
import { fromBase64 } from './hex'
import { isMockData } from './mode'
import { mockVenue } from './mock/venue'
import { rpc } from './rpc'
import { decodeVenueAccount, type VenueParams } from './venue-accounts'
import { venueIds, venueLaunch } from './venue-sdk'

const LOW63 = (1n << 63n) - 1n
const toHex = (b: Uint8Array | readonly number[]) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

export type RulesLockState = 'locked' | 'mismatch' | 'unchecked'

export interface RulesLock {
  state: RulesLockState
  /** sha256 of the metadata as shown, hex; null when the market has no published metadata. */
  computed: string | null
  /** The Market account's metadata_hash, hex; null when the account could not be read. */
  onChain: string | null
  /** The hash's low 63 bits equal the market id. */
  idMatches: boolean
  /** One sentence for the trader. */
  detail: string
}

/** Compares the shown metadata with the hash the Market account stores and with the market id. */
export function checkRulesLock(metadata: VenueMetadata | null, onChain: string | null, marketId: string): RulesLock {
  if (!metadata) {
    return { state: 'unchecked', computed: null, onChain, idMatches: false, detail: 'No metadata was published for this market, so its rules cannot be checked.' }
  }
  const computed = toHex(venueIds.metadataHash(metadata))
  const idMatches = /^\d+$/.test(marketId) && (BigInt(`0x${computed}`) & LOW63) === BigInt(marketId)
  const chain = onChain?.toLowerCase() ?? null
  if (chain && chain !== computed) {
    return { state: 'mismatch', computed, onChain: chain, idMatches, detail: 'The rules shown do not hash to the hash stored on chain. Do not trade on them.' }
  }
  if (!idMatches) {
    return { state: 'mismatch', computed, onChain: chain, idMatches, detail: 'The rules shown do not hash to this market id. Do not trade on them.' }
  }
  if (!chain) {
    return { state: 'unchecked', computed, onChain: null, idMatches, detail: 'The rules hash to this market id; the Market account could not be read from Solana to compare its stored hash.' }
  }
  return { state: 'locked', computed, onChain: chain, idMatches, detail: 'The rules shown hash to the metadata hash stored on the Market account at creation, and to this market id. No one can change them.' }
}

/** The Market account's metadata_hash (hex), read from the Solana RPC; null when unreadable. */
export async function readMetadataHashOnChain(pda: string): Promise<string | null> {
  if (isMockData()) return Object.values(mockVenue().markets).find((m) => m.pda === pda)?.hash ?? null
  try {
    const r = await rpc<{ value: { data: [string, string] } | null }>({ url: RPC_URL, retries: 2 }, 'getAccountInfo', [pda, { encoding: 'base64', commitment: 'confirmed' }])
    if (!r.value) return null
    const d = decodeVenueAccount('Market', fromBase64(r.value.data[0]))
    return toHex(d.metadata_hash as Uint8Array | number[])
  } catch {
    return null
  }
}

export interface ScheduleRow {
  step: string
  /** Unix seconds when the row is a fixed time. */
  at: number | null
  text: string
}

/** A duration in words: "30 minutes", "1 day", "10 seconds". */
export function duration(sec: number): string {
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  if (sec % 86_400 === 0) return unit(sec / 86_400, 'day')
  if (sec % 3_600 === 0) return unit(sec / 3_600, 'hour')
  if (sec % 60 === 0) return unit(sec / 60, 'minute')
  return unit(sec, 'second')
}

const usdc = (micro: bigint) => `${(Number(micro) / 1e6).toFixed(micro % 1_000_000n === 0n ? 0 : 2)} USDC`

/** How the market is settled, from the venue's parameters: the same for every market of the venue. */
export function resolutionSchedule(
  m: { close_ts: number; resolution_deadline: number; metadata?: { decidesAt?: unknown } | null },
  r: VenueParams,
): ScheduleRow[] {
  // The metadata's decidesAt, part of the hashed rules: the earliest moment the result can be final.
  const decidesAt = venueIds.decidesAtSeconds(m.metadata?.decidesAt)
  return [
    { step: 'Trading closes', at: m.close_ts, text: 'No trades after this; voting opens.' },
    ...(decidesAt !== null
      ? [{ step: 'Result known', at: decidesAt, text: 'The earliest the result can be final and shown by the source. The AI resolver and the team cast no vote before it.' }]
      : []),
    {
      step: 'Bonded votes',
      at: null,
      text: `The first vote opens a voting window of ${duration(r.voteWindow)}. At least ${r.minVoters} voter${r.minVoters === 1 ? '' : 's'} must vote, each bonding at least ${usdc(r.voteBond)} (or ${r.bondFloorBps / 100}% of the market's collateral, if more); the outcome with the most bonded wins the count. With fewer voters the window restarts on the next vote.`,
    },
    {
      step: 'Dispute window',
      at: null,
      text: `For ${duration(r.disputeWindow)} after the count, anyone may dispute it by bonding ${r.disputeBondMultiplier}× everything bonded on the votes.`,
    },
    {
      step: 'Committee',
      at: null,
      text: `Only after a dispute or a tied count: ${r.committeeQuorum} committee members must agree within ${duration(r.disputedTimeout)}, or the market is cancelled.`,
    },
    { step: 'Settlement deadline', at: m.resolution_deadline, text: 'If no outcome is settled by then, the market is cancelled and every position is refunded from what it paid in.' },
  ]
}

/**
 * A launch's rules lock: the same check against the Launch account's metadata_hash (the Market it opens is created with
 * that hash, so the market id commits to the same rules), in words for a pledge.
 */
export function checkLaunchRulesLock(metadata: VenueMetadata | null, onChain: string | null, marketId: string): RulesLock {
  const lock = checkRulesLock(metadata, onChain, marketId)
  const detail =
    lock.state === 'locked'
      ? 'The rules shown hash to the metadata hash stored on the Launch account, and to this market id. The market it opens keeps the same hash, so no one can change them.'
      : lock.state === 'mismatch'
        ? `${lock.detail.replace('Do not trade on them.', 'Do not pledge on them.')}`
        : metadata
          ? 'The rules hash to this market id; the Launch account could not be read from Solana to compare its stored hash.'
          : 'No metadata was published for this launch, so its rules cannot be checked.'
  return { ...lock, detail }
}

/** The Launch account's metadata_hash (hex), read from the Solana RPC; null when unreadable (there are none in the demo pool). */
export async function readLaunchHashOnChain(pda: string): Promise<string | null> {
  if (isMockData()) return null
  try {
    const r = await rpc<{ value: { data: [string, string] } | null }>({ url: RPC_URL, retries: 2 }, 'getAccountInfo', [pda, { encoding: 'base64', commitment: 'confirmed' }])
    if (!r.value) return null
    return toHex(venueLaunch.decodeLaunch(fromBase64(r.value.data[0])).metadataHash)
  } catch {
    return null
  }
}
