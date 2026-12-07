import { describe, expect, it } from 'vitest'
import type { VenueVotesResponse } from '@veiled/sdk/api/types'
import type { AiReceipt, EvidenceView } from './evidence'
import { buildSettlementReport, type ReportInput } from './settlement-report'

const AI = '2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ'
const HASH = 'c5e0db497a9c495cd40212e2ba6bad40d0ef2ff383d9168c59fb632c73bb5fdc'
const CLOSE = 1_796_283_000

const resolution = (over: Partial<VenueVotesResponse['resolution']> = {}): VenueVotesResponse['resolution'] => ({
  status: 'resolved', trading_ended: true, closed_early: false, early_close_allowed: false, close_ts: CLOSE, resolution_deadline: CLOSE + 15_000,
  voting_deadline: CLOSE + 2_546, dispute_deadline: CLOSE + 4_346, tallies: ['0', '3000000'], total_voters: 3, total_bonded: '3000000',
  voted_outcome: 2, tie: false, dispute: null, escalated_at: null, committee_deadline: null, committee_outcome: null, resolved_by: 'votes',
  cancel_reason: null, bond_pool: '0', resolver_reward: '0', win_claimed: '3000000', dispute_claimed: false, ...over,
} as VenueVotesResponse['resolution'])

const vote = (voter: string, outcome: number, evidence: string, t: number) =>
  ({ voter, outcome, bond: '1000000', first: false, evidence, signature: `sig-${voter.slice(0, 4)}`, slot: 1, block_time: t })

function votesResponse(over: Partial<VenueVotesResponse> = {}): VenueVotesResponse {
  return {
    market: 'FNey', market_id: '3046565608907295194', n: 2, resolution: resolution(), required_vote_bond: '1000000', required_dispute_bond: '9000000',
    phase: 'resolved', vote_open: false, dispute_open: false, min_voters: 3,
    votes: [
      { ...vote('BREBMpUhMhKWfQfMnme4ABGBiAydGiEukQrooDH3oGfr', 2, 'Coinbase candle opened 66.65 < 67.00: No.', CLOSE + 746), first: true },
      vote('4fGMoNadt6989cyTB4gFx4buj4DbSdNGL54KKCjukwBL', 2, 'same', CLOSE + 800),
      vote(AI, 2, `https://veiled.mdloglabs.org/v1/ai/receipts/${HASH}`, CLOSE + 1_822),
    ],
    dispute: null,
    committee: { members: ['a', 'b', 'c'], quorum: 2, votes: [], outcome: null, deadline: null },
    bond_claims: [{ signature: 'claim-1', claimant: 'BREB', kind: 1, outcome: 2, bond: '1000000', paid: '1000000', slot: 2 }],
    timeline: [
      { event: 'VotesCounted', outcome: 2, code: null, actor: null, at_ts: null, deadline: CLOSE + 4_346, signature: 'counted', slot: 3, block_time: CLOSE + 2_566 },
      { event: 'Resolved', outcome: 2, code: 2, actor: null, at_ts: null, deadline: null, signature: 'resolved', slot: 4, block_time: CLOSE + 4_400 },
    ],
    ...over,
  } as VenueVotesResponse
}

const evidence: EvidenceView = {
  pot: {
    address: 'pot', marketId: '3046565608907295194', n: 2, judge: AI, funder: 'f', stake: 5_000_000n, subsidy: 50_000_000n, balance: 0n,
    cutoff: CLOSE, items: 4, judged: 4, forecast: [2700, 7300], pos: [0n, 0n], neg: [0n, 0n], claimed: 4, closed: false, revealed: true,
  },
  forecast: [
    { t: CLOSE - 4_735, p: [5000, 5000], source: 'open', tx: 'pot-open' },
    { t: CLOSE - 600, p: [2700, 7300], source: 'item', index: 3, tx: 'item-3' },
  ],
  items: [0, 1, 2, 3].map((index) => ({
    index, itemId: String(index), address: 'a', contentHash: 'h', committedAt: CLOSE - 1000, committedSlot: 1, tx: null, stake: 5_000_000n,
    verdict: 1 as const, judged: true, pRefresh: [5000, 5000], pAfter: [6000, 4000], delta: [0n, 0n], receiptHash: null, claimed: true, prepaid: 0n,
    advance: 0n,
  })),
}

const receipt: AiReceipt = {
  hash: HASH, kind: 'vote', marketId: '3046565608907295194', revealAt: CLOSE, redacted: false,
  receipt: { v: 1, kind: 'vote', market: '3046565608907295194', model: 'claude-opus-5-5', promptSha256: ['3f52'], sources: [], answer: { outcome: 2, confidence: 0.97, reasoning: 'Open 66.65.' }, revealAt: CLOSE },
}

const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  market: { close_ts: CLOSE, created_at: CLOSE - 5_000, resolution_deadline: CLOSE + 15_000, status: 'resolved', winner: 2, resolved_at: CLOSE + 4_400, metadata_hash: 'ab12cd34ef56ab12cd34ef56', n: 2 },
  labels: ['Yes', 'No'],
  votes: votesResponse(),
  evidence,
  aiVoter: AI,
  aiReceipt: receipt,
  now: CLOSE + 50_000,
  ...over,
})

const byId = (steps: ReturnType<typeof buildSettlementReport>) => Object.fromEntries(steps.map((s) => [s.id, s]))

describe('buildSettlementReport', () => {
  it('a market settled by votes with an evidence pot and the AI vote: every step in order, with its transaction', () => {
    const steps = buildSettlementReport(input())
    expect(steps.map((s) => s.id)).toEqual(['opened', 'evidence', 'close', 'ai-vote', 'votes', 'dispute', 'committee', 'settled', 'claims'])
    const s = byId(steps)
    expect(s.opened!.summary).toContain('ab12cd34ef56…')
    expect(s.evidence).toMatchObject({ state: 'done', tx: 'pot-open' })
    expect(s.evidence!.summary).toContain('4 items sent, 4 judged. The forecast opened at Yes 50%, No 50% and stands at Yes 27%, No 73%')
    expect(s['ai-vote']).toMatchObject({ state: 'done', tx: `sig-${AI.slice(0, 4)}`, at: CLOSE + 1_822 })
    expect(s['ai-vote']!.summary).toBe(`Voted No with a 1.00 USDC bond, confidence 97%; receipt ${HASH.slice(0, 12)}… names its model, prompt hash and the sources it read.`)
    expect(s.votes).toMatchObject({ state: 'done', tx: 'counted' })
    expect(s.votes!.summary).toBe('3 voters bonded 3.00 USDC on No; the count gave No.')
    expect(s.dispute).toMatchObject({ state: 'done', summary: 'No one disputed the count.' })
    expect(s.committee!.state).toBe('skipped')
    expect(s.settled).toMatchObject({ state: 'done', tx: 'resolved', title: 'Settled' })
    expect(s.settled!.summary).toContain('Settled No by the bonded votes')
    expect(s.claims!.summary).toContain('1 bond claim paid 1.00 USDC')
  })

  it('a disputed market decided by the committee', () => {
    const v = votesResponse({
      dispute: { disputer: 'D', original_outcome: 2, proposed_outcome: 1, bond: '9000000', disputed_at: CLOSE + 900, signature: 'disputed' },
      committee: { members: ['a', 'b', 'c'], quorum: 2, votes: [{ member: 'a', outcome: 2, signature: 'c1', slot: 1, block_time: 1 }, { member: 'b', outcome: 2, signature: 'c2', slot: 1, block_time: 1 }], outcome: 2, deadline: CLOSE + 9_000 },
      resolution: resolution({ escalated_at: CLOSE + 900, committee_deadline: CLOSE + 9_000, resolved_by: 'committee' }),
      timeline: [
        { event: 'Escalated', outcome: null, code: 1, actor: 'D', at_ts: CLOSE + 900, deadline: CLOSE + 9_000, signature: 'escalated', slot: 1, block_time: CLOSE + 900 },
        { event: 'CommitteeDecided', outcome: 2, code: null, actor: null, at_ts: CLOSE + 2_000, deadline: null, signature: 'decided', slot: 2, block_time: CLOSE + 2_000 },
        { event: 'Resolved', outcome: 2, code: 3, actor: null, at_ts: null, deadline: null, signature: 'resolved', slot: 3, block_time: CLOSE + 2_001 },
      ],
    })
    const s = byId(buildSettlementReport(input({ votes: v })))
    expect(s.dispute).toMatchObject({ state: 'done', tx: 'disputed' })
    expect(s.dispute!.summary).toBe('Disputed: Yes was proposed against No with a 9.00 USDC bond.')
    expect(s.committee).toMatchObject({ state: 'done', tx: 'decided' })
    expect(s.committee!.summary).toBe('The committee decided No (2 of 3 members voted, quorum 2).')
    expect(s.settled!.summary).toContain('by the committee')
  })

  it('a live market with an open pot: evidence now, the rest next, settlement due at the resolution deadline', () => {
    const live = votesResponse({
      resolution: resolution({ status: 'active', trading_ended: false, voting_deadline: null, dispute_deadline: null, tallies: ['0', '0'], total_voters: 0, voted_outcome: null, resolved_by: null }),
      votes: [], bond_claims: [], timeline: [], phase: 'trading',
    })
    const s = byId(buildSettlementReport(input({
      market: { ...input().market, status: 'active', winner: null, resolved_at: null },
      votes: live, aiReceipt: null, now: CLOSE - 3_000,
    })))
    expect(s.evidence!.state).toBe('now')
    expect(s.evidence!.summary).toContain('evidence is accepted until the cutoff')
    expect(s.close).toMatchObject({ state: 'next', at: CLOSE })
    expect(s['ai-vote']!.state).toBe('next')
    expect(s.votes!.state).toBe('next')
    expect(s.votes!.summary).toContain('at least 3 voters')
    expect(s.dispute!.state).toBe('next')
    expect(s.settled).toMatchObject({ state: 'next', at: CLOSE + 15_000 })
    expect(s.claims!.state).toBe('next')
  })

  it('trading over, waiting for votes: the AI vote is the current step', () => {
    const waiting = votesResponse({
      resolution: resolution({ status: 'closed', voting_deadline: null, dispute_deadline: null, tallies: ['0', '0'], total_voters: 0, voted_outcome: null, resolved_by: null }),
      votes: [], bond_claims: [], timeline: [],
    })
    const s = byId(buildSettlementReport(input({ market: { ...input().market, status: 'closed', winner: null, resolved_at: null }, votes: waiting, aiReceipt: null })))
    expect(s.close!.state).toBe('done')
    expect(s['ai-vote']!.state).toBe('now')
    expect(s.votes!.state).toBe('now')
  })

  it('no evidence pot and no AI vote on a settled market: the AI vote step is skipped and says why', () => {
    const s = byId(buildSettlementReport(input({ evidence: { pot: null, forecast: [], items: [] }, votes: votesResponse({ votes: votesResponse().votes.slice(0, 2) }) })))
    expect(s.evidence!.state).toBe('skipped')
    expect(s.evidence!.summary).toContain('it votes on the resolution source alone')
    expect(s['ai-vote']).toMatchObject({
      state: 'skipped',
      summary: 'The market ended without an AI vote. The AI resolver votes only on listed markets and only when it is at least 90% sure; before 6 Dec 2026 it skipped markets without an evidence pot.',
    })
  })

  it('no evidence pot, trading over: the AI vote is still the current step, on the source alone', () => {
    const waiting = votesResponse({
      resolution: resolution({ status: 'closed', voting_deadline: null, dispute_deadline: null, tallies: ['0', '0'], total_voters: 0, voted_outcome: null, resolved_by: null }),
      votes: [], bond_claims: [], timeline: [],
    })
    const s = byId(buildSettlementReport(input({
      market: { ...input().market, status: 'closed', winner: null, resolved_at: null }, evidence: { pot: null, forecast: [], items: [] }, votes: waiting, aiReceipt: null,
    })))
    expect(s['ai-vote']!.state).toBe('now')
    expect(s['ai-vote']!.summary).toContain('reads the resolution source and votes once it is at least 90% sure')
    expect(s['ai-vote']!.summary).toContain('every 5 minutes in the last 3 hours before the resolution deadline')
  })

  it('names the team voters’ votes in the count, and a market short of voters takes votes until its deadline', () => {
    const team = ['BREBMpUhMhKWfQfMnme4ABGBiAydGiEukQrooDH3oGfr', '4fGMoNadt6989cyTB4gFx4buj4DbSdNGL54KKCjukwBL']
    expect(byId(buildSettlementReport(input({ teamVoters: team }))).votes!.summary)
      .toBe('3 voters bonded 3.00 USDC on No; the count gave No. 2 votes are from the team’s voter keys, which the operator holds.')
    const short = votesResponse({
      resolution: resolution({ status: 'pending_resolution', dispute_deadline: null, tallies: ['0', '2000000'], total_voters: 2, voted_outcome: null, resolved_by: null }),
      votes: votesResponse().votes.slice(1), bond_claims: [], timeline: [],
    })
    const s = byId(buildSettlementReport(input({ market: { ...input().market, status: 'pending_resolution', winner: null, resolved_at: null }, votes: short, aiReceipt: null, teamVoters: team })))
    expect(s.votes!.summary).toBe('2 of at least 3 voters so far: 2.00 USDC on No. One vote is from the team’s voter keys, which the operator holds. Short of that, votes are taken until the resolution deadline.')
  })

  it('a cancelled market names the reason and the refund', () => {
    const c = votesResponse({
      resolution: resolution({ status: 'cancelled', resolved_by: null, cancel_reason: 'resolution_deadline', tallies: ['0', '0'], total_voters: 0 }),
      votes: [], bond_claims: [],
      timeline: [{ event: 'Cancelled', outcome: null, code: 2, actor: null, at_ts: null, deadline: null, signature: 'cancelled', slot: 1, block_time: CLOSE + 20_000 }],
    })
    const s = byId(buildSettlementReport(input({ market: { ...input().market, status: 'cancelled', winner: null }, votes: c, aiReceipt: null })))
    expect(s.settled).toMatchObject({ title: 'Cancelled', state: 'done', tx: 'cancelled' })
    expect(s.settled!.summary).toBe('Cancelled because no outcome was settled by the resolution deadline. Every position is refunded from what it paid in.')
    expect(s.votes!.state).toBe('skipped')
  })

  it('reads without the votes response (the API did not answer): nothing throws, steps say what comes next', () => {
    const steps = buildSettlementReport(input({ votes: null, aiReceipt: null, market: { ...input().market, status: 'active', winner: null, resolved_at: null }, now: CLOSE - 10 }))
    expect(steps).toHaveLength(9)
    expect(steps.every((s) => s.summary.length > 10)).toBe(true)
  })
})
