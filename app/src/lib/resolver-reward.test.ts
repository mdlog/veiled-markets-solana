// The resolver reward as the venue pays it: set aside from the protocol fees when the market resolves, and shared by
// every winning bond's claim, by bond (veiled_venue voter_reward; nothing pays it at settlement).
import { describe, expect, it } from 'vitest';
import { AGREE_TEXT, DISPUTE_OUTCOMES_TEXT, FINAL_TEXT, RESOLVER_CLAIMED_TEXT, resolvedRewardText, voteFormRewardText } from './resolver-reward';

const fmt = (x: bigint) => `${Number(x) / 1_000_000} USDC`;

describe('voteFormRewardText', () => {
  it('names the share of the fees and what it comes to now, paid with the bond claim', () => {
    const t = voteFormRewardText({ protocolFees: 45_745n, bps: 5_000, fmt });
    expect(t).toBe(
      "Every bond on the winning outcome resolves it: once the market is final, each one’s claim here pays the bond back plus its share, by bond, of 50% of the market's protocol fees (0.022872 USDC at the fees so far).",
    );
  });

  it('still says how it is paid when the share cannot be read', () => {
    expect(voteFormRewardText({ protocolFees: 45_745n, bps: null, fmt })).toBe(
      "Every bond on the winning outcome resolves it: once the market is final, each one’s claim here pays the bond back plus its share, by bond, of the resolver reward from the market's protocol fees.",
    );
  });
});

describe('resolvedRewardText', () => {
  it('says what is set aside and that the bond claim pays it', () => {
    expect(resolvedRewardText({ setAside: 22_872n, fmt })).toBe(
      "Each winning bond's claim pays the bond back plus its share, by bond, of the 0.022872 USDC still set aside from the protocol fees.",
    );
  });

  it('says nothing is waiting once the reward was claimed (or there were no fees)', () => {
    expect(resolvedRewardText({ setAside: 0n, fmt })).toMatch(/^Each winning bond’s claim pays the bond back plus its share of the resolver reward/);
    expect(resolvedRewardText({ setAside: 0n, fmt })).toMatch(/none is waiting/);
  });
});

describe('the wording never says the settlement pays the resolver, nor that only the first voter is paid', () => {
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
    expect(text).not.toMatch(/first vot/i);
    expect(text).toMatch(/claim/);
  });
});

describe('DISPUTE_OUTCOMES_TEXT', () => {
  it('pays a winning dispute its bond, a share of the losing bonds and a share of the reward (all of it if nobody voted its outcome)', () => {
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/your bond comes back with a share of the losing bonds and a share of the resolver reward/);
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/all of it if nobody voted for your outcome/);
  });

  it('gives a losing dispute bond to the right voters, and to the fee pot only when nobody voted the winner', () => {
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/shared among the voters on the winning outcome/);
    expect(DISPUTE_OUTCOMES_TEXT).toMatch(/fee pot when nobody voted for it/);
    expect(DISPUTE_OUTCOMES_TEXT).not.toMatch(/the bond goes to the protocol\./);
  });
});
