// The settlement report of a venue market (MarketDetail's "Settlement report" tab): how the market is decided, as a
// timeline, from the data the API already serves (GET /v1/venue/markets/:id, …/votes, /v1/evidence/:id and the AI
// resolver's vote receipt). Pure: the component loads the data and renders the steps this builds.
//
// The steps, in the order they happen: the market opens with its rules locked (metadata hash) → the evidence pot runs
// until its cutoff → trading closes → the AI resolver casts its bonded vote with a receipt (on every listed market
// since 6 Dec 2026, with or without a pot) → bonded votes are counted, the team voters' among them → the dispute
// window → the committee, only after a dispute or a tie → the settlement transaction → bond claims.
import type { VenueMarketDetailResponse, VenueVotesResponse } from '@veiled/sdk/api/types'
import type { AiReceipt, EvidenceView } from './evidence'
import { aiReceiptHashOf } from './evidence'

export type StepState = 'done' | 'now' | 'next' | 'skipped'

export type StepId = 'opened' | 'evidence' | 'close' | 'ai-vote' | 'votes' | 'dispute' | 'committee' | 'settled' | 'claims'

export interface ReportStep {
  id: StepId
  title: string
  state: StepState
  /** Unix seconds: when it happened, or when it is due. */
  at: number | null
  summary: string
  /** The transaction that did it, when one did. */
  tx: string | null
}

export interface ReportInput {
  market: Pick<VenueMarketDetailResponse, 'close_ts' | 'created_at' | 'resolution_deadline' | 'status' | 'winner' | 'resolved_at' | 'metadata_hash' | 'n'>
  labels: string[]
  votes: VenueVotesResponse | null
  evidence: EvidenceView | null
  /** The AI resolver's voting key ('' when the build names none) and its vote receipt, if read. */
  aiVoter: string
  aiReceipt: AiReceipt | null
  /** The team's voter keys (config TEAM_VOTERS), which the operator holds: the count says how many votes are theirs. */
  teamVoters?: readonly string[]
  /** Unix seconds. */
  now: number
}

const usdc = (micro: string | bigint) => `${(Number(micro) / 1e6).toFixed(2)} USDC`
const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`
const BY: Record<string, string> = { admin: 'the venue admin', votes: 'the bonded votes', committee: 'the committee', dispute: 'the upheld dispute' }
const CANCEL: Record<string, string> = {
  admin: 'by the venue admin',
  resolution_deadline: 'because no outcome was settled by the resolution deadline',
  committee_timeout: 'because the committee did not decide in time',
}

export function buildSettlementReport(input: ReportInput): ReportStep[] {
  const { market, votes, evidence, now } = input
  const label = (o: number | null | undefined) => (o ? input.labels[o - 1] ?? `Outcome ${o}` : 'none')
  const forecastText = (p: readonly number[]) => p.map((b, i) => `${label(i + 1)} ${pct(b)}`).join(', ')
  const res = votes?.resolution ?? null
  const timeline = votes?.timeline ?? []
  const event = (name: string) => timeline.find((e) => e.event === name) ?? null
  const resolved = event('Resolved')
  const cancelled = event('Cancelled')
  const counted = event('VotesCounted')
  const finished = market.status === 'resolved' || market.status === 'cancelled' || !!resolved || !!cancelled
  const tradingEnded = res?.trading_ended ?? now >= market.close_ts
  const steps: ReportStep[] = []

  steps.push({
    id: 'opened',
    title: 'Market opened, rules locked',
    state: 'done',
    at: market.created_at || null,
    summary: `The question, outcomes, rules and source are fixed by the metadata hash ${market.metadata_hash.slice(0, 12)}… stored on chain at creation.`,
    tx: null,
  })

  // Evidence pot: open → items → cutoff.
  const pot = evidence?.pot ?? null
  if (pot) {
    const opened = evidence!.forecast.find((f) => f.source === 'open')
    const last = evidence!.forecast.at(-1)
    const judged = evidence!.items.filter((i) => i.judged).length
    const before = now < pot.cutoff
    steps.push({
      id: 'evidence',
      title: 'Evidence pot',
      state: before ? 'now' : 'done',
      at: pot.cutoff,
      summary:
        `${pot.items} item${pot.items === 1 ? '' : 's'} sent, ${judged} judged. ` +
        (opened ? `The forecast opened at ${forecastText(opened.p)}` : 'The forecast opened') +
        (last && last !== opened ? ` and stands at ${forecastText(last.p)}` : '') +
        (before ? '; evidence is accepted until the cutoff.' : '; evidence closed at the cutoff and its content is public.'),
      tx: opened?.tx ?? null,
    })
  } else {
    steps.push({
      id: 'evidence',
      title: 'Evidence pot',
      state: 'skipped',
      at: null,
      summary: 'No evidence pot was opened on this market, so the AI resolver has no evidence to read: it votes on the resolution source alone.',
      tx: null,
    })
  }

  const closedEarly = event('TradingClosed')
  steps.push({
    id: 'close',
    title: 'Trading closes',
    state: tradingEnded ? 'done' : 'next',
    at: closedEarly?.at_ts ?? market.close_ts,
    summary: res?.closed_early ? 'Trading was closed before its scheduled time.' : tradingEnded ? 'Trading closed on schedule; votes can be cast.' : 'Trading is open until then; votes open when it closes.',
    tx: closedEarly?.signature ?? null,
  })

  // The AI resolver's bonded vote, with its receipt.
  const aiVote = input.aiVoter && votes ? votes.votes.find((v) => v.voter === input.aiVoter) ?? null : null
  if (aiVote) {
    const a = input.aiReceipt?.receipt.answer
    const hash = aiReceiptHashOf(aiVote.evidence)
    steps.push({
      id: 'ai-vote',
      title: 'AI resolver votes',
      state: 'done',
      at: aiVote.block_time,
      summary:
        `Voted ${label(aiVote.outcome)} with a ${usdc(aiVote.bond)} bond` +
        (a ? `, confidence ${Math.round(a.confidence * 100)}%` : '') +
        (hash ? `; receipt ${hash.slice(0, 12)}… names its model, prompt hash and the sources it read.` : '.'),
      tx: aiVote.signature,
    })
  } else {
    // services/keeper ai-voter.ts: the AI votes on the markets of the pots it judges and on every listed market without
    // a pot (since 6 Dec 2026), from the close until the vote is counted or the resolution deadline, at confidence ≥ 0.9.
    const otherJudge = !!pot && !!input.aiVoter && pot.judge !== input.aiVoter
    const ended = finished || !!counted
    const reads = pot ? 'the resolution source and the evidence revealed at the cutoff' : 'the resolution source'
    steps.push({
      id: 'ai-vote',
      title: 'AI resolver votes',
      state: !input.aiVoter || otherJudge || ended ? 'skipped' : tradingEnded ? 'now' : 'next',
      at: null,
      summary: !input.aiVoter
        ? 'This build of the app does not name the AI resolver’s key, so its vote is not shown.'
        : otherJudge
          ? 'This market’s evidence pot has another judge, so the AI resolver does not vote on it.'
          : ended
            ? `${finished ? 'The market ended' : 'Voting ended'} without an AI vote. ` +
              (pot
                ? 'The AI resolver votes only when it is at least 90% sure.'
                : 'The AI resolver votes only on listed markets and only when it is at least 90% sure; before 6 Dec 2026 it skipped markets without an evidence pot.')
            : tradingEnded
              ? `The AI resolver reads ${reads} and votes once it is at least 90% sure. It reads again every 30 minutes, and every 5 minutes in the last 3 hours before the resolution deadline.`
              : `After trading closes, the AI resolver reads ${reads} and casts a bonded vote that anyone can dispute, once it is at least 90% sure.`,
      tx: null,
    })
  }

  // Bonded votes and their count.
  // The count of voters is the market's, not the indexed list's: a vote's account closes when its bond is claimed.
  const voters = Math.max(res?.total_voters ?? 0, votes?.votes.length ?? 0)
  const tallies = res?.tallies ?? []
  const tallyText = tallies.map((t, i) => (BigInt(t) > 0n ? `${usdc(t)} on ${label(i + 1)}` : null)).filter(Boolean).join(', ') || 'nothing'
  const min = votes?.min_voters ?? null
  // The team's voter keys (services/keeper team-voter.ts) are ordinary bonded voters; the report says which votes are theirs.
  const team = new Set(input.teamVoters ?? [])
  const teamVotes = votes ? votes.votes.filter((v) => team.has(v.voter)).length : 0
  const teamText = teamVotes
    ? ` ${teamVotes === 1 ? 'One vote is' : `${teamVotes} votes are`} from the team’s voter keys, which the operator holds.`
    : ''
  steps.push({
    id: 'votes',
    title: 'Bonded votes counted',
    state: counted || (finished && voters > 0) ? 'done' : finished ? 'skipped' : tradingEnded ? 'now' : 'next',
    at: counted?.block_time ?? res?.voting_deadline ?? null,
    summary: counted
      ? `${voters} voter${voters === 1 ? '' : 's'} bonded ${tallyText}; the count gave ${res?.tie ? 'a tie' : label(counted.outcome)}.${teamText}`
      : voters > 0
        ? `${voters} of at least ${min ?? '?'} voters so far: ${tallyText}.${teamText}` +
          (!finished && min !== null && voters < min
            ? ' Short of that, votes are taken until the resolution deadline.'
            : res?.voting_deadline ? ' Voting ends at the deadline shown.' : '')
        : finished
          ? 'No votes were cast.'
          : `Anyone may vote with a bond once trading closes; at least ${min ?? 'the minimum number of'} voters are needed.`,
    tx: counted?.signature ?? null,
  })

  // The dispute window.
  const dispute = votes?.dispute ?? null
  const disputeEnds = res?.dispute_deadline ?? counted?.deadline ?? null
  steps.push({
    id: 'dispute',
    title: 'Dispute window',
    state: dispute ? 'done' : disputeEnds === null ? (finished ? 'skipped' : 'next') : now >= disputeEnds || finished ? 'done' : 'now',
    at: dispute?.disputed_at ?? disputeEnds,
    summary: dispute
      ? `Disputed: ${label(dispute.proposed_outcome)} was proposed against ${label(dispute.original_outcome)} with a ${usdc(dispute.bond)} bond.`
      : disputeEnds === null
        ? finished ? 'There was no dispute window.' : 'After the count, anyone may dispute it with a larger bond.'
        : now >= disputeEnds || finished
          ? 'No one disputed the count.'
          : 'Anyone may dispute the count with a larger bond until the window closes.',
    tx: dispute?.signature ?? null,
  })

  // The committee, only after a dispute or a tie.
  const escalated = event('Escalated')
  const decided = event('CommitteeDecided')
  const committee = votes?.committee ?? null
  if (escalated || res?.escalated_at) {
    const cast = committee?.votes.length ?? 0
    steps.push({
      id: 'committee',
      title: 'Committee decides',
      state: decided || finished ? 'done' : 'now',
      at: decided?.block_time ?? res?.committee_deadline ?? null,
      summary: decided
        ? `The committee decided ${label(decided.outcome)} (${cast} of ${committee?.members?.length ?? '?'} members voted, quorum ${committee?.quorum ?? '?'}).`
        : `${cast} of ${committee?.members?.length ?? '?'} members have voted; quorum ${committee?.quorum ?? '?'}.`,
      tx: decided?.signature ?? escalated?.signature ?? null,
    })
  } else {
    steps.push({ id: 'committee', title: 'Committee decides', state: 'skipped', at: null, summary: 'Only after a dispute or a tied count.', tx: null })
  }

  // Settlement.
  if (resolved || market.status === 'resolved') {
    steps.push({
      id: 'settled',
      title: 'Settled',
      state: 'done',
      at: resolved?.block_time ?? market.resolved_at,
      summary: `Settled ${label(resolved?.outcome ?? market.winner)} by ${BY[res?.resolved_by ?? ''] ?? 'the resolution'}. Winning shares pay 1 USDC each.`,
      tx: resolved?.signature ?? null,
    })
  } else if (cancelled || market.status === 'cancelled') {
    steps.push({
      id: 'settled',
      title: 'Cancelled',
      state: 'done',
      at: cancelled?.block_time ?? null,
      summary: `Cancelled ${CANCEL[res?.cancel_reason ?? ''] ?? ''}`.trim() + '. Every position is refunded from what it paid in.',
      tx: cancelled?.signature ?? null,
    })
  } else {
    steps.push({
      id: 'settled',
      title: 'Settled',
      state: 'next',
      at: disputeEnds ?? market.resolution_deadline,
      summary: disputeEnds
        ? 'Settles after the dispute window, unless a dispute sends it to the committee.'
        : `Must settle by the resolution deadline, or every position is refunded.`,
      tx: null,
    })
  }

  // Bond claims.
  const claims = votes?.bond_claims ?? []
  const paid = claims.reduce((a, c) => a + BigInt(c.paid), 0n)
  steps.push({
    id: 'claims',
    title: 'Bonds returned',
    state: claims.length ? 'done' : finished ? 'now' : 'next',
    at: null,
    summary: claims.length
      ? `${claims.length} bond claim${claims.length === 1 ? '' : 's'} paid ${usdc(paid)}; losing bonds go to the winning voters.`
      : finished ? 'Winning voters can claim their bonds and a share of the losing ones.' : 'Winning voters claim their bonds and a share of the losing ones.',
    tx: claims[0]?.signature ?? null,
  })

  return steps
}
