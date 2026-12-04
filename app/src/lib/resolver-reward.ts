// How the resolver reward is paid, in the Resolve tab's words (ResolvePanel). veiled_venue sets resolver_reward_bps of
// the market's protocol fees aside when the market resolves (advance::resolve), and the resolver's own bond claim
// pays it (claim_voter_bond, or claim_dispute_bond when the disputer proposed the winner): nothing pays it at
// settlement, so the resolver claims like every other winning voter.

type Fmt = (micro: bigint) => string

/** The vote form, before the market resolves: the share of the fees, and what it comes to at the fees so far. */
export function voteFormRewardText(o: { protocolFees: bigint; bps: number | null; fmt: Fmt }): string {
  const lead = 'The first voter of the winning outcome is its resolver. Once the market is final, their bond claim here pays the bond back plus '
  if (o.bps === null) return `${lead}the resolver reward from the market's protocol fees.`
  const now = (o.protocolFees * BigInt(o.bps)) / 10_000n
  return `${lead}${o.bps / 100}% of the market's protocol fees (${o.fmt(now)} at the fees so far).`
}

/** A resolved market: the reward set aside for its resolver (0 once they claimed it, or when there were no fees). */
export function resolvedRewardText(o: { setAside: bigint; fmt: Fmt }): string {
  return o.setAside > 0n
    ? `Their bond claim pays the bond back plus ${o.fmt(o.setAside)} set aside from the protocol fees.`
    : 'Their bond claim pays the bond back plus the resolver reward from the protocol fees; none is waiting now (it was claimed, or the market had no fees).'
}

/** The dispute window, for someone who agrees with the voted result. */
export const AGREE_TEXT =
  'Agree with the result? Nothing to do. When the window ends the result stands: winners redeem, each winning voter claims their bond back here, and the first voter’s claim also pays the resolver reward.'

/** The resolver, after their claim. */
export const RESOLVER_CLAIMED_TEXT = 'You voted it first, so this claim also paid the resolver reward.'

/** The result stands: the next call records it, then the winners claim. */
export const FINAL_TEXT =
  'The next call that touches the market records it on chain (the first redeem does). Then each winning voter claims their bond back here, and the resolver\u2019s claim adds the resolver reward. You can also settle it now.'

/**
 * What a dispute's bond does once the committee decides (advance::resolve, K-2: the winning stake W against the losing
 * stake L; claim_dispute_bond).
 */
export const DISPUTE_OUTCOMES_TEXT =
  'If it decides for your outcome, your bond comes back with a share of the losing bonds, plus the resolver reward if nobody voted for your outcome. If it decides otherwise, your bond is shared among the voters on the winning outcome (it goes to the protocol fee pot when nobody voted for it).'
