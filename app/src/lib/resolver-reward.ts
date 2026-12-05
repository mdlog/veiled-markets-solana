// How the resolver reward is paid, in the Resolve tab's words (ResolvePanel). veiled_venue sets resolver_reward_bps of
// the market's protocol fees aside when the market resolves (advance::resolve), and every winning bond's claim pays
// its share of it by bond (claim_voter_bond, or claim_dispute_bond when the disputer bonded the winner; advance.rs
// voter_reward): nothing pays it at settlement, so each winning voter claims it with their bond.

type Fmt = (micro: bigint) => string

const SHARE = 'Every bond on the winning outcome resolves it: once the market is final, each one’s claim here pays the bond back plus its share, by bond, of '

/** The vote form, before the market resolves: the share of the fees, and what it comes to at the fees so far. */
export function voteFormRewardText(o: { protocolFees: bigint; bps: number | null; fmt: Fmt }): string {
  if (o.bps === null) return `${SHARE}the resolver reward from the market's protocol fees.`
  const now = (o.protocolFees * BigInt(o.bps)) / 10_000n
  return `${SHARE}${o.bps / 100}% of the market's protocol fees (${o.fmt(now)} at the fees so far).`
}

/** A resolved market: the reward still set aside for the winning bonds (0 once they all claimed, or when there were no fees). */
export function resolvedRewardText(o: { setAside: bigint; fmt: Fmt }): string {
  return o.setAside > 0n
    ? `Each winning bond's claim pays the bond back plus its share, by bond, of the ${o.fmt(o.setAside)} still set aside from the protocol fees.`
    : 'Each winning bond’s claim pays the bond back plus its share of the resolver reward from the protocol fees; none is waiting now (every winning bond claimed, or the market had no fees).'
}

/** The dispute window, for someone who agrees with the voted result. */
export const AGREE_TEXT =
  'Agree with the result? Nothing to do. When the window ends the result stands: winners redeem, and each winning voter claims their bond back here with their share of the resolver reward.'

/** A winning voter, after their claim. */
export const RESOLVER_CLAIMED_TEXT = 'Your vote was on the winner, so this claim also paid your share of the resolver reward.'

/** The result stands: the next call records it, then the winners claim. */
export const FINAL_TEXT =
  'The next call that touches the market records it on chain (the first redeem does). Then each winning voter claims their bond back here, with their share of the resolver reward. You can also settle it now.'

/**
 * What a dispute's bond does once the committee decides (advance::resolve, K-2: the winning stake W against the losing
 * stake L; claim_dispute_bond).
 */
export const DISPUTE_OUTCOMES_TEXT =
  'If it decides for your outcome, your bond comes back with a share of the losing bonds and a share of the resolver reward, both by bond with any voters on your outcome (all of it if nobody voted for your outcome). If it decides otherwise, your bond is shared among the voters on the winning outcome (it goes to the protocol fee pot when nobody voted for it).'
