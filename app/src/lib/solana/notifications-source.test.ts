// The privacy rule of the header's notifications: no request depends on what the wallet holds. The source reads whole
// lists (and the books of every final launch market, not only the wallet's), and the wallet's positions are matched
// to them in the browser. So the requests with a wallet full of positions are exactly those with an empty one, none
// names a held market, round or launch, every one is a GET, and working the items out reads nothing at all. The
// claims Portfolio's rows publish (lib/solana/portfolio-claims) add items without adding a request.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ on: new Set(['venueMarkets', 'launches', 'turbo']) }));
vi.mock('./config', async (importOriginal) => {
  const real = await importOriginal<typeof import('./config')>();
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => (flags.on.has(k as string) ? true : t[k as keyof typeof t]) }) };
});

import type { PositionView } from './engine';
import { invalidateReads } from './chain';
import { deriveNotifications } from './notifications';
import { readNotificationSources, TURBO_ROUNDS_READ } from './notifications-source';
import { claimsFor, clearPortfolioClaims, usePortfolioClaims, type PortfolioClaim } from './portfolio-claims';
import { positionKey } from './position-state';
import { invalidateViews } from './rpc';

const NOW = Math.floor(Date.now() / 1000);
const U = 1_000_000n;
const HELD_MARKET = '4009151831334233383';
const HELD_LAUNCH = '1808403917719493186';
const HELD_ROUND = 'RoundHeLd1111111111111111111111111111111111';
const HELD_ASSET = '6491007273342975934';
/** A graduated launch whose market resolved: its books are read whoever holds it. */
const FINAL_LAUNCH = '5434802403434267666';

const md = (question: string) => ({ question, outcomeLabels: ['Yes', 'No'], description: '', category: 3, resolutionSource: 'https://example.org' });
const market = (market_id: string, o: Record<string, unknown> = {}) => ({
  market: `Pda${market_id}`, market_id, n: 2, status: 'active', winner: null, listed: true, metadata_hash: '0a'.repeat(32), metadata: md(`Market ${market_id}`),
  prices: [0.5, 0.5], reserves: ['1', '1'], total_lp: '1', collateral: '1', close_ts: NOW + 86_400, resolution_deadline: NOW + 7 * 86_400,
  created_at: NOW - 86_400, resolved_at: null, trades: '0', volume: '0', ...o,
});
const launch = (market_id: string, o: Record<string, unknown> = {}) => ({
  address: `Launch${market_id}`, market_id, market: `Pda${market_id}`, status: 'funding', listed: true, metadata_hash: '09'.repeat(32), metadata: md(`Launch ${market_id}`),
  standards: { status: 'passed', checked_at: NOW }, pledged_yes: '50000000', pledged_no: '55000000', pledged: '105000000', threshold: '100000000',
  progress_bps: 10_000, open_yes_bps: 4_761, pledge_count: 4, close_ts: NOW + 3 * 86_400, resolution_deadline: NOW + 11 * 86_400,
  funding_deadline: NOW + 86_400, created_at: NOW - 600, graduated_at: null, launch_fee: '0', proposer: '11111111111111111111111111111111',
  can_graduate: false, graduate_reason: 'below_threshold', graduate_needed: '1', graduate_side: null, market_url: null, ...o,
});
const round = {
  round: HELD_ROUND, round_id: 'ab'.repeat(32), asset_id: HELD_ASSET, symbol: 'SOL', price_account: 'P', feed_id: 'cd'.repeat(32), status: 'resolved', winner: 'up',
  open_ts: NOW - 900, close_ts: NOW - 600, betting_deadline: NOW - 660, close_window: 60, betting_open: false,
  open_price: { price: '1', conf: '0', expo: 0, value: '1', publish_time: NOW }, close_price: { price: '2', conf: '0', expo: 0, value: '2', publish_time: NOW },
  pools: { up: '60000000', down: '40000000' }, bets: { up: 1, down: 1 }, fee_pot: '0', payout_ratio: null, claimed: null, paid_out: null, closed: false, live: false,
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function respond(url: string): Response {
  const path = new URL(url, 'http://x').pathname;
  if (path === '/v1/venue/markets') {
    const markets = [
      market(HELD_MARKET, { status: 'resolved', winner: 1, resolved_at: NOW - 60 }),
      market(FINAL_LAUNCH, { status: 'resolved', winner: 1, resolved_at: NOW - 6_000 }),
      market('77'),
    ];
    return json({ updated_at: NOW, count: markets.length, offset: 0, limit: 200, markets });
  }
  if (path === '/v1/venue/launches') {
    const launches = [
      launch(HELD_LAUNCH, { status: 'expired', funding_deadline: NOW - 60 }),
      launch(FINAL_LAUNCH, { status: 'graduated', graduated_at: NOW - 86_400 }),
      launch('31'),
    ];
    return json({ updated_at: NOW, count: launches.length, offset: 0, limit: 200, launches });
  }
  if (path === '/v1/venue/rounds') return json({ updated_at: NOW, count: 1, offset: 0, limit: TURBO_ROUNDS_READ, rounds: [round] });
  if (path === '/v1/markets') return json({ count: 0, markets: [] });
  return json({ error: { code: 'market_not_found', message: 'none' } }, 404);
}

const HOLDINGS: PositionView[] = [
  { marketId: HELD_MARKET, market: null, side: 'yes', shares: 12n * U, notes: [], kind: 6, outcome: 1 },
  { marketId: HELD_ASSET, market: HELD_ROUND, side: 'yes', shares: 10n * U, notes: [], kind: 4, outcome: 1 },
  { marketId: HELD_LAUNCH, market: null, side: 'yes', shares: 5n * U, notes: [], kind: 4, outcome: 1, launch: true },
];

let calls: { url: string; method: string; body: unknown }[] = [];
beforeEach(() => {
  calls = [];
  invalidateViews();
  invalidateReads();
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body });
    return respond(String(url));
  }));
});
afterEach(() => vi.unstubAllGlobals());

/** Reads the sources, then works the items out for `positions` (and Portfolio's claims): the requests made and the items. */
async function run(positions: PositionView[] | null, portfolio?: readonly PortfolioClaim[]) {
  invalidateViews();
  invalidateReads();
  const before = calls.length;
  const s = await readNotificationSources({ unlocked: positions !== null });
  const read = calls.slice(before);
  const items = deriveNotifications({
    now: NOW, positions, venues: s.venues ?? [], launches: s.launches ?? [], opened: s.opened ?? new Map(), rounds: s.rounds ?? [], pmamm: s.pmamm ?? [],
    watchlist: [], newLaunches: true, portfolio,
  });
  // Working the items out reads nothing.
  expect(calls.length).toBe(before + read.length);
  return { urls: read.map((c) => `${c.method} ${c.url}`).sort(), read, items };
}

describe('notifications: no request depends on what the wallet holds', () => {
  it('a wallet with positions makes exactly the requests of an empty one, and still gets its items', async () => {
    const full = await run(HOLDINGS);
    const empty = await run([]);
    expect(full.urls).toEqual(empty.urls);
    expect(full.items.filter((n) => n.scope === 'personal').map((n) => n.id)).toEqual([
      `claim:venue:${HELD_MARKET}:1`,
      `launch-expired:${HELD_LAUNCH}`,
      `turbo:${HELD_ROUND}:1`,
    ]);
    expect(empty.items.filter((n) => n.scope === 'personal')).toEqual([]);
  });

  it('no request names a held market, round or launch; every one is a GET with no body', async () => {
    const { read } = await run(HOLDINGS);
    expect(read.length).toBeGreaterThan(0);
    for (const c of read) {
      expect(c.method).toBe('GET');
      expect(c.body).toBeUndefined();
      for (const held of [HELD_MARKET, HELD_LAUNCH, HELD_ROUND, HELD_ASSET]) expect(c.url).not.toContain(held);
    }
    // Lists, plus the books of the final launch market (read for every visitor) and the venue rules they need.
    const paths = new Set(read.map((c) => new URL(c.url, 'http://x').pathname));
    expect([...paths].sort()).toEqual(['/v1/config', '/v1/markets', '/v1/venue/launches', '/v1/venue/markets', `/v1/venue/markets/${FINAL_LAUNCH}`, '/v1/venue/rounds']);
  });

  it('locked: only the public lists, nothing that only personal items need', async () => {
    const { read, items } = await run(null);
    const paths = [...new Set(read.map((c) => new URL(c.url, 'http://x').pathname))].sort();
    expect(paths).toEqual(['/v1/venue/launches', '/v1/venue/markets']);
    expect(items.map((n) => n.id)).toEqual(['launch-new:31']);
  });

  it('Portfolio’s claims (a round older than those read, a market the list leaves out) add items, not requests', async () => {
    const WALLET = 'Wa11et1111111111111111111111111111111111111';
    const OLD_ROUND = 'RoundOLD1111111111111111111111111111111111';
    const OLD_ASSET = '7700000000000000001';
    const UNLISTED = '9100000000000000002';
    const old: PositionView = { marketId: OLD_ASSET, market: OLD_ROUND, side: 'yes', shares: 10n * U, notes: [], kind: 4, outcome: 1 };
    const unlisted: PositionView = { marketId: UNLISTED, market: null, side: 'yes', shares: 3n * U, notes: [], kind: 6, outcome: 2 };
    const claims: PortfolioClaim[] = [
      { type: 'turbo', key: positionKey(old), shares: old.shares, round: OLD_ROUND, side: 1, state: 'claim', symbol: 'SOL', amount: 18n * U, time: NOW - 3 * 86_400 },
      { type: 'venue', key: positionKey(unlisted), shares: unlisted.shares, marketId: UNLISTED, outcome: 2, state: 'claim', question: 'Unlisted', time: null },
    ];
    // Publishing is memory only: no request.
    clearPortfolioClaims();
    const before = calls.length;
    usePortfolioClaims.getState().publish(WALLET, claims.map((c) => ({ key: c.key, state: 'claim', claim: c })));
    expect(calls.length).toBe(before);
    const portfolio = claimsFor(usePortfolioClaims.getState(), WALLET);
    expect(portfolio).toEqual(claims);

    const holdings = [...HOLDINGS, old, unlisted];
    const merged = await run(holdings, portfolio);
    const plain = await run(holdings);
    const empty = await run([]);
    // The same requests as without the claims, and as an empty wallet's; none names what Portfolio found.
    expect(merged.urls).toEqual(plain.urls);
    expect(merged.urls).toEqual(empty.urls);
    for (const c of merged.read) for (const held of [OLD_ROUND, OLD_ASSET, UNLISTED]) expect(c.url).not.toContain(held);
    // The lists' items, plus Portfolio's two.
    const personal = (x: typeof merged) => x.items.filter((n) => n.scope === 'personal').map((n) => n.id).sort();
    expect(personal(merged)).toEqual([...personal(plain), `claim:venue:${UNLISTED}:2`, `turbo:${OLD_ROUND}:1`].sort());
    clearPortfolioClaims();
  });

  it('a list that fails comes back as null (the bell keeps what it had), not as an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'internal' } }, 500)));
    const s = await readNotificationSources({ unlocked: true });
    expect(s.venues).toBeNull();
    expect(s.launches).toBeNull();
    expect(s.rounds).toBeNull();
    expect(s.opened).toBeNull();
  });
});
