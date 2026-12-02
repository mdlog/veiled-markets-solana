// pm-AMM layout, math and swap parsing, against accounts and a transaction recorded from devnet/mainnet
// (test/fixtures/pmamm-*.json). Also the relayer fee model.
import { readFileSync } from 'node:fs';
import { Connection } from '@solana/web3.js';
import { priceFromReserves } from '@pm-amm/sdk/math';
import { describe, expect, it } from 'vitest';
import { extractSwaps, impliedYesPrice } from '../src/markets/history.js';
import { NULLIFIER_RENT, quoteRelayFee, TOKEN_ACCOUNT_RENT } from '../src/relayer/fees.js';
import {
  decodeMarket,
  deriveMarketPda,
  deriveNoMint,
  deriveYesMint,
  isMarketAccount,
  MarketClosedError,
  marketState,
  minOutput,
  PM_AMM_PROGRAM_ID,
  PM_AMM_USDC,
  quoteBuy,
  quoteSell,
  quoteSwap,
  type PmAmmMarket,
} from '../src/sdk.js';

const rec = JSON.parse(readFileSync(new URL('./fixtures/pmamm-markets.json', import.meta.url), 'utf8')) as {
  accounts: { cluster: 'devnet' | 'mainnet'; address: string; owner: string; dataBase64: string }[];
};
const markets = rec.accounts.map((a) => ({ ...a, m: decodeMarket(a.address, Buffer.from(a.dataBase64, 'base64')) }));
// Mainnet "Will Predict be hacked…": unresolved, with liquidity. Quoted at its recorded accrual time.
const live: PmAmmMarket = markets.find((x) => x.address.startsWith('8zHWRg'))!.m;
const at = live.lastAccrualTs; // quote at the recorded state: no accrual between record and quote

describe('pm-AMM market layout (recorded accounts)', () => {
  it('decodes every recorded market: owner, discriminator, collateral, PDAs', () => {
    for (const { cluster, address, owner, dataBase64, m } of markets) {
      const data = Buffer.from(dataBase64, 'base64');
      expect(owner).toBe(PM_AMM_PROGRAM_ID);
      expect(isMarketAccount(data)).toBe(true);
      expect(data.length).toBe(443);
      expect(m.collateralMint).toBe(PM_AMM_USDC[cluster]);
      // The market PDA comes from market_id; the mints from the market: a misread offset breaks these.
      expect(deriveMarketPda(m.marketId)).toBe(address);
      expect(deriveYesMint(address)).toBe(m.yesMint);
      expect(deriveNoMint(address)).toBe(m.noMint);
      expect(m.endTs).toBeGreaterThan(m.startTs);
      expect(m.name.length).toBeGreaterThan(0);
      expect([0, 1, 2]).toContain(m.winningSide);
    }
  });

  it('rejects other accounts', () => {
    expect(isMarketAccount(Buffer.alloc(443))).toBe(false);
    expect(isMarketAccount(Buffer.alloc(10))).toBe(false);
  });
});

describe('pm-AMM math', () => {
  it("price matches pm-AMM's own priceFromReserves and is a probability", () => {
    const s = marketState(live, at);
    expect(s.price).toBeGreaterThan(0);
    expect(s.price).toBeLessThan(1);
    expect(s.price).toBeCloseTo(priceFromReserves(s.x, s.y, s.lEff), 12);
    expect(s.poolValue).toBeGreaterThan(0);
  });

  it('reserves rescale with L_eff = L0·√(T−t): the price is invariant, the depth shrinks', () => {
    const a = marketState(live, at);
    const b = marketState(live, at + Math.floor((live.endTs - at) / 2));
    expect(b.price).toBeCloseTo(a.price, 9);
    expect(b.lEff).toBeLessThan(a.lEff);
  });

  it('buy: 2% fee on the USDC leg, price moves toward the side, bigger trades get worse prices', () => {
    const small = quoteBuy(live, 1, 1_000_000n, at);
    const big = quoteBuy(live, 1, 100_000_000n, at);
    expect(small.fee).toBe(20_000n);
    expect(small.priceAfter).toBeGreaterThan(small.priceBefore);
    expect(big.avgPrice).toBeGreaterThan(small.avgPrice); // USDC per share: larger trades pay more
    expect(small.avgPrice).toBeGreaterThan(small.priceBefore); // fee + impact: never below the mid price
    expect(small.out).toBeGreaterThan(1_000_000n); // YES price < 1 → more than 1 share per USDC
    const no = quoteBuy(live, 2, 1_000_000n, at);
    expect(no.priceAfter).toBeLessThan(no.priceBefore);
  });

  it('buy then sell loses about the two fees (no free round trip)', () => {
    // A small trade against a ~10 USDC-deep book (selling against the pre-trade state is an upper bound).
    const b = quoteBuy(live, 1, 100_000n, at);
    const s = quoteSell(live, 1, b.out, at);
    expect(s.out).toBeLessThan(100_000n);
    expect(Number(s.out)).toBeGreaterThan(100_000 * 0.94);
  });

  it('min_output applies the slippage bound', () => {
    expect(minOutput(1_000_000n, 100)).toBe(990_000n);
    expect(minOutput(1_000_000n, 0)).toBe(1_000_000n);
  });

  it('expired, resolved and empty markets refuse quotes', () => {
    const empty = markets.find((x) => x.address.startsWith('EYuV'))!.m; // devnet market with L0 = 0
    expect(marketState(empty, empty.lastAccrualTs).price).toBe(0.5);
    expect(() => quoteSwap(empty, 'usdcToYes', 1_000_000n, empty.lastAccrualTs)).toThrow(/no liquidity/);
    expect(() => quoteSwap(live, 'usdcToYes', 1_000_000n, live.endTs + 1)).toThrow(MarketClosedError);
    expect(() => quoteSwap({ ...live, resolved: true, winningSide: 1 }, 'usdcToYes', 1_000_000n, at)).toThrow(/resolved/);
    expect(marketState({ ...live, resolved: true, winningSide: 2 }, at).price).toBe(0);
  });
});

describe('swap history (recorded devnet transaction)', () => {
  it('extracts the fill: direction, amounts, trader and the implied fee-adjusted price', async () => {
    const recorded = JSON.parse(readFileSync(new URL('./fixtures/pmamm-swap-tx.json', import.meta.url), 'utf8'));
    // Replay the recorded RPC response through web3.js' own parser.
    const conn = new Connection('http://replay.invalid', {
      fetch: (async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: '1', result: recorded.result }))) as unknown as typeof fetch,
    });
    const tx = await conn.getTransaction(recorded.signature, { maxSupportedTransactionVersion: 0 });
    const swaps = extractSwaps(tx!);
    expect(swaps).toHaveLength(1);
    expect(swaps[0]).toMatchObject({
      market: 'ACG19YBfBGorii1k73bSuv7SERj2xrvm6vUyzGMH53PZ',
      trader: 'wsEAkGy4CbA4PVpQbsqWzCjDMkNQpVXg4tq5YyA9aQz',
      direction: 'usdcToNo',
      amountIn: '25000000',
      amountOut: '35743733',
    });
    expect(swaps[0].priceYes).toBeCloseTo(1 - (25 * 0.98) / 35.743733, 5);
  });

  it('implied YES price per direction; YES<->NO and empty fills have none', () => {
    expect(impliedYesPrice('usdcToYes', 980n, 2000n)).toBeCloseTo((980 * 0.98) / 2000, 6);
    expect(impliedYesPrice('yesToUsdc', 2000n, 980n)).toBeCloseTo(980 / 0.98 / 2000, 6);
    expect(impliedYesPrice('noToUsdc', 2000n, 980n)).toBeCloseTo(1 - 980 / 0.98 / 2000, 6);
    expect(impliedYesPrice('yesToNo', 10n, 10n)).toBeNull();
    expect(impliedYesPrice('usdcToYes', 10n, 0n)).toBeNull();
  });
});

describe('relayer fee model', () => {
  const policy = { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n };

  it('covers signature, priority fee and the two nullifier PDAs, plus margin', () => {
    expect(NULLIFIER_RENT).toBe(946_560);
    const q = quoteRelayFee(policy);
    expect(q.lamports).toBe(5_000 + 20_000 + 2 * 946_560);
    expect(q.fee).toBe(BigInt(Math.ceil((q.lamports / 1e9) * 150 * 1.2 * 1e6)));
  });

  it('adds token account rent and the Ed25519 signature; never below the floors', () => {
    const base = quoteRelayFee(policy);
    expect(quoteRelayFee(policy, { createAtas: 1 }).lamports - base.lamports).toBe(TOKEN_ACCOUNT_RENT);
    expect(quoteRelayFee(policy, { ed25519Signatures: 1 }).lamports - base.lamports).toBe(5_000);
    expect(quoteRelayFee({ ...policy, solUsd: 0 }).fee).toBe(10_000n);
    expect(quoteRelayFee({ ...policy, solUsd: 0 }, { onchainMinFee: 25_000n }).fee).toBe(25_000n);
  });
});
