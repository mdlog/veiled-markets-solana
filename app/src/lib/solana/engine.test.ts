// Engine wiring: the private engine's pure helpers and its class are wired to the Solana config.
import { describe, expect, it, vi } from 'vitest';
import { SdkEngine, feeFor, launchFootprint, launchVenue, quoteLaunchPledge, validUntilFor, toHex, shareOf, splitLine, venueSpend, USDC_MINT, VEILED_PROGRAM } from './engine';

describe('sdk engine wiring', () => {
  it('exposes the engine class bound to the devnet program and mint', () => {
    expect(typeof SdkEngine).toBe('function');
    expect(VEILED_PROGRAM).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(USDC_MINT).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  it('keeps the quoted fee at or above the floor and refuses a quote above the cap', () => {
    expect(feeFor(300n, 100n, { maxFee: 400 })).toBe(300n);
    expect(feeFor(50n, 100n, { maxFee: 400 })).toBe(100n);
    expect(() => feeFor(500n, 100n, { maxFee: 400 })).toThrow(/above the 400 fee cap/);
  });

  it('computes a valid-until no further than the config allows', () => {
    const now = 1_700_000_000;
    expect(validUntilFor(now + 120, { maxValidFor: 3600 }, now)).toBe(BigInt(now + 120));
    expect(validUntilFor(now + 10_000, { maxValidFor: 60 }, now)).toBe(BigInt(now));
    expect(validUntilFor(now, { maxValidFor: 3600 }, now)).toBe(BigInt(now + 600));
  });

  it('spends the LP class an LP withdrawal names: regular (sub 0) or the creator LP (sub 1), never both', () => {
    const market = { address: 'pda', marketId: '42', name: 'm' };
    expect(venueSpend({ action: 'lp_withdraw', market, outcome: 0 })).toEqual({ kind: 3, asset: 42n, sub: 0 });
    expect(venueSpend({ action: 'lp_withdraw', market, outcome: 1 })).toEqual({ kind: 3, asset: 42n, sub: 1 });
    expect(venueSpend({ action: 'sell', market, outcome: 2 })).toEqual({ kind: 6, asset: 42n, sub: 2 });
  });

  it('formats hex, shares and footprint splits', () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
    expect(shareOf(100n, 25n, 50n)).toBe(50n);
    expect(splitLine(3).length).toBeGreaterThan(0);
  });
});

describe('launch actions through the turbo alias', () => {
  const launch = { marketId: '5434802403434267666', address: 'LaunchPda', market: 'MarketPda', question: 'Will ETH-USD close at or above $1,350?', labels: ['Yes', 'No'] as const };
  const quote = (relayerFee: bigint, amount: bigint) => ({
    action: 'turbo_bet', amount: amount.toString(), expected_output: (amount - relayerFee).toString(), min_output: '0', relayer_fee: relayerFee.toString(),
    max_fee: '1000000', fee_recipient: null, valid_until_suggested: 0,
  });

  it('names the Launch for a pledge or a withdrawal, the Market it opened for an exit', () => {
    expect(launchVenue({ action: 'pledge', launch })).toBe('LaunchPda');
    expect(launchVenue({ action: 'withdraw', launch })).toBe('LaunchPda');
    expect(launchVenue({ action: 'exit', launch })).toBe('MarketPda');
  });

  it('quotes turbo_bet on the Launch for the pledge plus the fee, re-quoting until the fee settles', async () => {
    const calls: unknown[] = [];
    const api = { quote: vi.fn(async (q: { amount: bigint; market: string; side: number }) => { calls.push(q); return quote(48_800n, q.amount) as never; }) };
    const q = await quoteLaunchPledge(api, 'LaunchPda', 2, 25_000_000n, 0n);
    expect(q.expected_output).toBe('25000000');
    expect(calls).toEqual([
      { action: 'turbo_bet', amount: 25_000_000n, market: 'LaunchPda', side: 2 },
      { action: 'turbo_bet', amount: 25_048_800n, market: 'LaunchPda', side: 2 },
    ]);
    // The form's fee was right: one quote.
    api.quote.mockClear();
    await quoteLaunchPledge(api, 'LaunchPda', 1, 1_000_000n, 48_800n);
    expect(api.quote).toHaveBeenCalledTimes(1);
  });

  it('gives up when the fee keeps moving, before anything is proved', async () => {
    let fee = 10_000n;
    const api = { quote: vi.fn(async (q: { amount: bigint }) => quote((fee += 1_000n), q.amount) as never) };
    await expect(quoteLaunchPledge(api, 'LaunchPda', 1, 5_000_000n, 0n)).rejects.toMatchObject({ code: 'relayer-refused', detail: expect.stringMatching(/Nothing was spent/) });
    expect(api.quote).toHaveBeenCalledTimes(3);
  });

  it('a relayer refusal of the quote keeps its plain words', async () => {
    const { ApiClientError } = await import('@veiled/sdk/api/client');
    const api = { quote: vi.fn(async () => { throw new ApiClientError(400, 'launch_funding_closed', 'launch funding closed'); }) };
    await expect(quoteLaunchPledge(api, 'LaunchPda', 1, 5_000_000n, 0n)).rejects.toMatchObject({
      message: 'This launch has reached its funding deadline, so it takes no more pledges.',
      detail: 'Nothing was spent. Pledges already in can be withdrawn in full.',
    });
  });

  it('the footprint names the launch, the side and the relayer, never the wallet', () => {
    const lines = launchFootprint({ action: 'pledge', launch, side: 2, amount: 25_000_000n }, 'WryP7sRelayer1111111111111111111111111111');
    expect(lines.map((l) => [l.label, l.value])).toEqual([
      ['Transaction', 'Veiled pool pledged 25.00 USDC on No'],
      ['Launch', 'Will ETH-USD close at or above $1,350?'],
      ['Signed and paid by', expect.stringMatching(/\(Veiled relayer\)$/)],
      ['Your wallet', 'Not in this transaction'],
    ]);
    expect(launchFootprint({ action: 'exit', launch, side: 1, amount: 40_000_000n }, 'the Veiled relayer')[0]?.value).toBe('Veiled pool exited a Yes pledge of 40.00 USDC');
  });
});
