// The relayer's SOL/USD (relayer/sol-price.ts): Pyth's on-chain account or Hermes, cached, with the last good price
// and the configured fallback when Pyth is stale or unreachable, never 0; and the fee quote at a given price.
import { readFileSync } from 'node:fs';
import { Keypair } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import { quoteRelayFee, rentExempt } from '../src/relayer/fees.js';
import { FixedSolUsd, PYTH_SOL_USD_FEED_ID, PythSolUsd, pythUsd } from '../src/relayer/sol-price.js';
import { parsePriceUpdate } from '../src/venue/pyth.js';
import { priceUpdate, pythChain } from './helpers/pyth.js';

const T0 = 1_796_400_000;
const BTC = 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43';

function source(c: ReturnType<typeof pythChain>, over: Partial<ConstructorParameters<typeof PythSolUsd>[0]> = {}) {
  const clock = { ms: T0 * 1000 };
  const log = { warn: vi.fn(), info: vi.fn() };
  const s = new PythSolUsd({ rpc: c.rpc as never, fallbackUsd: 150, now: () => clock.ms, log, ...over });
  return { s, clock, log };
}

describe('SOL/USD for the relay fee', () => {
  it('a fixed price is used as is, for quotes and relays', async () => {
    const f = new FixedSolUsd(0);
    await expect(f.current()).resolves.toEqual({ usd: 0, source: 'fixed', publishTime: null });
    await expect(f.relayFloor()).resolves.toBe(0);
  });

  it('reads the on-chain account (the recorded devnet fixture parses to its SOL price)', async () => {
    const data = Buffer.from(readFileSync(new URL('./fixtures/pyth-sol-usd.base64', import.meta.url), 'utf8').trim(), 'base64');
    const p = parsePriceUpdate(data);
    const c = pythChain(data);
    const { s, clock } = source(c);
    clock.ms = (p.publishTime + 5) * 1000;
    const r = await s.current();
    expect(r).toEqual({ usd: Number(p.price) * 10 ** p.expo, source: 'pyth', publishTime: p.publishTime });
    expect(r.usd).toBeGreaterThan(1);
  });

  it('a fresh price is kept for 60 s, then read again; concurrent quotes share one read', async () => {
    const c = pythChain(priceUpdate({ price: 5_756_000_000n, publishTime: T0 - 5 }));
    const { s, clock } = source(c);
    const [a, b] = await Promise.all([s.current(), s.current()]);
    expect(a).toEqual({ usd: 57.56, source: 'pyth', publishTime: T0 - 5 });
    expect(b).toEqual(a);
    expect(c.env.reads).toBe(1);
    c.env.data = priceUpdate({ price: 7_000_000_000n, publishTime: T0 + 50 });
    clock.ms += 59_000;
    expect((await s.current()).usd).toBe(57.56);
    clock.ms += 2_000;
    expect(await s.current()).toEqual({ usd: 70, source: 'pyth', publishTime: T0 + 50 });
    expect(c.env.reads).toBe(2);
  });

  it('stale: with no good read yet, the configured fallback (never 0); once a read was good, that price', async () => {
    const c = pythChain(priceUpdate({ price: 5_756_000_000n, publishTime: T0 - 301 }));
    const { s, clock, log } = source(c);
    expect(await s.current()).toEqual({ usd: 150, source: 'fallback', publishTime: null });
    expect(log.warn).toHaveBeenCalledTimes(1);
    // A fallback is retried after 10 s, not 60.
    c.env.data = priceUpdate({ price: 6_000_000_000n, publishTime: T0 + 8 });
    clock.ms += 10_000;
    expect(await s.current()).toEqual({ usd: 60, source: 'pyth', publishTime: T0 + 8 });
    expect(log.info).toHaveBeenCalledTimes(1);
    // The feed stops updating: the last good price, not the fallback.
    clock.ms += 400_000;
    expect(await s.current()).toEqual({ usd: 60, source: 'last', publishTime: T0 + 8 });
  });

  it('unreachable, missing, foreign or timed out: the last good price, else the fallback', async () => {
    const down = pythChain(new Error('fetch failed'));
    expect((await source(down).s.current())).toMatchObject({ usd: 150, source: 'fallback' });
    expect((await source(pythChain(null)).s.current())).toMatchObject({ usd: 150, source: 'fallback' });
    // An account another program owns, or one holding another feed, never prices SOL.
    const notPyth = pythChain(priceUpdate({ price: 5_756_000_000n, publishTime: T0 }), Keypair.generate().publicKey.toBase58());
    expect((await source(notPyth).s.current())).toMatchObject({ usd: 150, source: 'fallback' });
    expect((await source(pythChain(priceUpdate({ price: 9_000_000_000_000n, publishTime: T0, feedId: BTC }))).s.current())).toMatchObject({ usd: 150, source: 'fallback' });
    // A zero or negative price is not a price.
    expect((await source(pythChain(priceUpdate({ price: 0n, publishTime: T0 }))).s.current())).toMatchObject({ source: 'fallback' });
    const hang = { getAccountInfo: () => new Promise(() => undefined) };
    expect(await new PythSolUsd({ rpc: hang as never, fallbackUsd: 120, timeoutMs: 20 }).current()).toMatchObject({ usd: 120, source: 'fallback' });

    const c = pythChain(priceUpdate({ price: 5_756_000_000n, publishTime: T0 }));
    const { s, clock } = source(c);
    expect((await s.current()).usd).toBe(57.56);
    c.env.data = new Error('429 Too Many Requests');
    clock.ms += 61_000;
    expect(await s.current()).toEqual({ usd: 57.56, source: 'last', publishTime: T0 });
  });

  it('the fallback must be a price', () => {
    expect(() => new PythSolUsd({ rpc: pythChain(null).rpc as never, fallbackUsd: 0 })).toThrow(/above 0/);
  });

  it("Hermes's stream comes first while fresh; a stale stream falls through to the account", async () => {
    const c = pythChain(priceUpdate({ price: 5_756_000_000n, publishTime: T0 - 20 }));
    const live = { publishTime: T0 - 1, price: 5_812_345_678n };
    const { s, clock } = source(c, {
      live: { latest: (id: string) => (id === PYTH_SOL_USD_FEED_ID ? { price: live.price, conf: 1n, expo: -8, publishTime: live.publishTime } : null) },
    });
    expect(await s.current()).toEqual({ usd: 58.12345678, source: 'hermes', publishTime: T0 - 1 });
    expect(c.env.reads).toBe(0);
    clock.ms += 600_000;
    c.env.data = priceUpdate({ price: 5_900_000_000n, publishTime: T0 + 595 });
    expect(await s.current()).toEqual({ usd: 59, source: 'pyth', publishTime: T0 + 595 });
  });

  it('a relay is priced at the lowest price quoted in the last 10 minutes', async () => {
    const c = pythChain(priceUpdate({ price: 5_000_000_000n, publishTime: T0 }));
    const { s, clock } = source(c);
    expect((await s.current()).usd).toBe(50);
    c.env.data = priceUpdate({ price: 5_500_000_000n, publishTime: T0 + 60 });
    clock.ms += 61_000;
    // A proof built on the 50 quote is still good after the refresh to 55.
    expect(await s.relayFloor()).toBe(50);
    expect((await s.current()).usd).toBe(55);
    c.env.data = priceUpdate({ price: 5_600_000_000n, publishTime: T0 + 600 });
    clock.ms += 540_000;
    expect(await s.relayFloor()).toBe(55);
  });

  it('pythUsd: price × 10^expo', () => {
    expect(pythUsd(5_756_000_000n, -8)).toBe(57.56);
    expect(pythUsd(-1n, -8)).toBeNull();
    expect(pythUsd(0n, 0)).toBeNull();
  });
});

describe('the fee of a private action at a given SOL price (technical reference "Costs and infrastructure")', () => {
  // The devnet policy: 20 % margin, 20,000 µlamports per CU, the venue's 300k CU, the 0.01 USDC floor.
  const policy = (solUsd: number) => ({ solUsd, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_200_000, minFee: 10_000n });
  const venue = { cuLimit: 300_000 };

  it('a venue trade: 5,000 + 6,000 + 2 × 946,560 = 1,904,120 lamports', () => {
    for (const [usd, network, fee] of [[70, 133_289n, 159_947n], [150, 285_618n, 342_742n]] as const) {
      const q = quoteRelayFee(policy(usd), venue);
      expect(q.lamports).toBe(1_904_120);
      expect([q.networkUsdc, q.fee, q.solUsd]).toEqual([network, fee, usd]);
    }
  });

  it('MKT_CREATE, PARLAY_BUY and EVIDENCE_COMMIT add the account they create', () => {
    expect([rentExempt(472), rentExempt(218), rentExempt(176)]).toEqual([4_176_000, 2_408_160, 2_115_840]);
    const at = (usd: number, rent: number) => quoteRelayFee(policy(usd), { ...venue, marketRentLamports: rent });
    expect([at(70, 4_176_000).networkUsdc, at(70, 4_176_000).fee]).toEqual([425_609n, 510_731n]);
    expect([at(150, 4_176_000).networkUsdc, at(150, 4_176_000).fee]).toEqual([912_018n, 1_094_422n]);
    expect([at(150, 2_408_160).networkUsdc, at(150, 2_115_840).networkUsdc]).toEqual([646_842n, 602_994n]);
  });

  it('a withdrawal pays the Ed25519 signature and 1.2M CU of priority', () => {
    const q = quoteRelayFee(policy(150), { ed25519Signatures: 1 });
    expect(q.lamports).toBe(10_000 + 24_000 + 1_893_120);
    expect(q.fee).toBe(346_882n);
  });
});
