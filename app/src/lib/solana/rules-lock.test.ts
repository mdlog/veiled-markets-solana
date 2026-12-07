// rules-lock.ts: the shown rules against the hash on the Market account and the market id, checked on a real devnet
// market (US payrolls, created 3 December 2026); and the schedule text from the venue's devnet parameters.
import { describe, expect, it } from 'vitest'
import { fromBase64 } from './hex'
import { checkLaunchRulesLock, checkRulesLock, duration, resolutionSchedule } from './rules-lock'
import { decodeVenueAccount, type VenueParams } from './venue-accounts'

const METADATA = {
  "category": 6,
  "description": "Resolves Yes if the first estimate of the November 2026 change in total nonfarm payrolls, from the BLS Employment Situation release due at 13:30 UTC on 4 December 2026, is +75,000 or more, else No. Only FRED counts: the resolver reads series PAYEMS (thousands, seasonally adjusted), and the November 2026 level minus the October 2026 level, both as FRED shows them after that release, is the change (75 or more = Yes). If FRED shows no November 2026 value by 11 December 2026, No. Trading closes at 12:00 UTC on 4 December 2026, before the release. Devnet demo market with toy collateral (mUSDC).",
  "outcomeLabels": [
    "Yes",
    "No"
  ],
  "question": "Will US nonfarm payrolls for November 2026 show a gain of 75,000 or more in the first estimate?",
  "resolutionSource": "https://fred.stlouisfed.org/graph/fredgraph.csv?id=PAYEMS&cosd=2025-10-01"
}
const ID = '7871014118094089206'
const HASH = '5fb5aab137ca4a2c5899337a37e0160df57357aa9cb04113ed3b75a353152bf6'
/** The Market account FHMx1VMeYQSuMZKpjgmdLxKr8nzV3ig2mmPGzzcFfEZL as devnet returned it (getAccountInfo, base64). */
const ACCOUNT = '277VNwDjxpr2KxVTo3U7bfsCAQAAwJkHAgAAAACX8hcBAAAAAAAAAAAAAAAAAAAAAAAAAABwyfoCAAAAAAAAAAAAAAAACDWKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApp+8AAAAAAAAAAAAAAAAAAAAAAAAAAAAINYoAAAAAACmxhQMAAAAAsbIAAAAAAACxsgAAAAAAAAAAAAAAAAAAvYURawAAAAAAAAAAAAAAAECrEmsAAAAAwOUbawAAAABftaqxN8pKLFiZM3o34BYN9XNXqpywQRPtO3WjUxUr9rhkfQEAAAAAuGR9AQAAAAAAAAAAAAAAAAAAAAAAAAAA5OCIHwAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACDWKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=='

const hex = (b: Uint8Array | number[]) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

describe('checkRulesLock', () => {
  it('the devnet Market account stores the hash of the metadata the API serves', () => {
    const onChain = hex(decodeVenueAccount('Market', fromBase64(ACCOUNT)).metadata_hash as Uint8Array)
    expect(onChain).toBe(HASH)
    const lock = checkRulesLock(METADATA, onChain, ID)
    expect(lock).toMatchObject({ state: 'locked', computed: HASH, onChain: HASH, idMatches: true })
  })

  it('one changed word in the rules breaks the lock', () => {
    const edited = { ...METADATA, description: METADATA.description.replace('75,000', '70,000') }
    const lock = checkRulesLock(edited, HASH, ID)
    expect(lock.state).toBe('mismatch')
    expect(lock.detail).toContain('do not hash to the hash stored on chain')
  })

  it('rules that hash to the stored hash but sit under another market id do not pass', () => {
    const lock = checkRulesLock(METADATA, HASH, '1468606862298852765')
    expect(lock).toMatchObject({ state: 'mismatch', idMatches: false })
  })

  it('without the account (RPC down) it checks the id alone and says so', () => {
    expect(checkRulesLock(METADATA, null, ID)).toMatchObject({ state: 'unchecked', idMatches: true })
  })

  it('a market without published metadata cannot be checked', () => {
    expect(checkRulesLock(null, HASH, ID)).toMatchObject({ state: 'unchecked', computed: null })
  })
})

describe('checkLaunchRulesLock', () => {
  it('the same check against the Launch account, worded for a pledge', () => {
    expect(checkLaunchRulesLock(METADATA, HASH, ID)).toMatchObject({ state: 'locked', detail: expect.stringMatching(/stored on the Launch account/) })
    const edited = { ...METADATA, question: METADATA.question.replace('75,000', '70,000') }
    expect(checkLaunchRulesLock(edited, HASH, ID)).toMatchObject({ state: 'mismatch', detail: expect.stringMatching(/Do not pledge on them\.$/) })
    expect(checkLaunchRulesLock(METADATA, null, ID)).toMatchObject({ state: 'unchecked', detail: expect.stringMatching(/Launch account could not be read/) })
    expect(checkLaunchRulesLock(null, HASH, ID).detail).toBe('No metadata was published for this launch, so its rules cannot be checked.')
  })
})

describe('resolutionSchedule', () => {
  const rules = {
    voteWindow: 1800, disputeWindow: 1800, disputedTimeout: 86_400, voteBond: 1_000_000n, minVoters: 3, disputeBondMultiplier: 3,
    committeeQuorum: 2, resolverRewardBps: 5000, bondFloorBps: 100,
  } as VenueParams

  it('words durations', () => {
    expect([duration(1800), duration(86_400), duration(10), duration(7200), duration(60)]).toEqual(['30 minutes', '1 day', '10 seconds', '2 hours', '1 minute'])
  })

  it('states the devnet venue rules in the order they apply', () => {
    const rows = resolutionSchedule({ close_ts: 1_796_385_600, resolution_deadline: 1_796_990_400 }, rules)
    expect(rows.map((r) => r.step)).toEqual(['Trading closes', 'Bonded votes', 'Dispute window', 'Committee', 'Settlement deadline'])
    expect(rows[0]!.at).toBe(1_796_385_600)
    expect(rows[1]!.text).toContain('The first vote opens a voting window of 30 minutes.')
    expect(rows[1]!.text).toContain('At least 3 voters must vote, each bonding at least 1 USDC (or 1% of the market')
    expect(rows[2]!.text).toBe('For 30 minutes after the count, anyone may dispute it by bonding 3× everything bonded on the votes.')
    expect(rows[3]!.text).toContain('2 committee members must agree within 1 day')
    expect(rows[4]!.at).toBe(1_796_990_400)
  })

  // A market whose metadata names the earliest moment its result can be final (decidesAt) shows it between the close
  // and the votes: the hosted AI resolver and the team cast no vote before it.
  it('a market with decidesAt shows when its result can be final, and that no AI or team vote comes before it', () => {
    const m = { close_ts: 1_796_385_600, resolution_deadline: 1_796_990_400, metadata: { decidesAt: '2026-12-02T14:00:00Z' } }
    const rows = resolutionSchedule(m, rules)
    expect(rows.map((r) => r.step)).toEqual(['Trading closes', 'Result known', 'Bonded votes', 'Dispute window', 'Committee', 'Settlement deadline'])
    expect(rows[1]).toEqual({
      step: 'Result known', at: Date.UTC(2026, 11, 2, 14) / 1000,
      text: 'The earliest the result can be final and shown by the source. The AI resolver and the team cast no vote before it.',
    })
    // Without the field, or with one that is not in the exact form, the schedule is as before.
    for (const metadata of [null, {}, { decidesAt: '2 Dec 2026 14:00' }]) {
      expect(resolutionSchedule({ ...m, metadata }, rules).map((r) => r.step)).not.toContain('Result known')
    }
  })
})
