// The resolver reward as the venue pays it: set aside from the protocol fees when the market resolves, and paid with
// the resolver's own bond claim (veiled_venue claim_voter_bond pulls it; nothing pays it at settlement).
import { describe, expect, it } from 'vitest';
import { AGREE_TEXT, DISPUTE_OUTCOMES_TEXT, FINAL_TEXT, RESOLVER_CLAIMED_TEXT, resolvedRewardText, voteFormRewardText } from './resolver-reward';

const fmt = (x: bigint) => `${Number(x) / 1_000_000} USDC`;

describe('voteFormRewardText', () => {
  it('names the share of the fees and what it comes to now, paid with the bond claim', () => {
    const t = voteFormRewardText({ protocolFees: 45_745n, bps: 5_000, fmt });
    expect(t).toBe(
      "The first voter of the winning outcome is its resolver. Once the market is final, their bond claim here pays the bond back plus 50% of the market's protocol fees (0.022872 USDC at the fees so far).",
    );
  });

  it('still says how it is paid when the share cannot be read', () => {
    expect(voteFormRewardText({ protocolFees: 45_745n, bps: null, fmt })).toBe(
      "The first voter of the winning outcome is its resolver. Once the market is final, their bond claim here pays the bond back plus the resolver reward from the market's protocol fees.",
    );
  });
});

describe('resolvedRewardText', () => {
  it('says what is set aside and that the bond claim pays it', () => {
    expect(resolvedRewardText({ setAside: 22_872n, fmt })).toBe('Their bond claim pays the bond back plus 0.022872 USDC set aside from the protocol fees.');
  });

  it('says nothing is waiting once the reward was claimed (or there were no fees)', () => {
    expect(resolvedRewardText({ setAside: 0n, fmt })).toMatch(/^Their bond claim pays the bond back plus the resolver reward/);
    expect(resolvedRewardText({ setAside: 0n, fmt })).toMatch(/none is waiting/);
  });
});

describe('the wording never says the settlement pays the resolver', () => {
  it.each([
    ['vote form', voteFormRewardText({ protocolFees: 1n, bps: 5_000, fmt })],
    ['resolved, set aside', resolvedRewardText({ setAside: 1n, fmt })],
    ['resolved, nothing left', resolvedRewardText({ setAside: 0n, fmt })],
    ['agree box', AGREE_TEXT],
    ['claimed', RESOLVER_CLAIMED_TEXT],
    ['result stands', FINAL_TEXT],
  ])('%s', (_, text) => {
    expect(text).not.toMatch(/nothing to claim/i);
    expect(text).not.toMatch(/settle[sd]? the market (on chain )?(and )?pa(ys|id)/i);
    expect(text).not.toMatch(/resolver is paid/i);
    expect(text).toMatch(/claim/);
  });
});

describe('DISPUTE_OUTCOMES_TEXT', () => {
  it('pays a winning dispute its bond, a share of the losing bonds and, if nobody voted its outcome, the reward', () => {
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/your bond comes back with a share of the losing bonds/);
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/resolver reward if nobody voted for your outcome/);
  });

  it('gives a losing dispute bond to the right voters, and to the fee pot only when nobody voted the winner', () => {
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/shared among the voters on the winning outcome/);
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/fee pot when nobody voted for it/);
    expect(DISPUTE_OUTCOMES_TEXT).not.toMatch(/the bond goes to the protocol\./);
  });
});
