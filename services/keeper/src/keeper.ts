// The turbo keeper's scheduler. The chain enforces every rule; the keeper only has to be timely:
//
// - discover (on start and every minute): every TurboFeed (enabled ones kept), every TurboRound that still exists
//   (closed rounds are gone), VenueConfig (pause bit, vault) and the keeper's balance;
// - tick (every 2 s): read every price account in use in one batched call, then
//   - open each enabled feed's round at each `duration` boundary B on the first Full update published at or after B
//     (and at most 55 s old), retrying until now > B + 50 (then the boundary is skipped and logged), and never on a
//     feed whose latest update is older than 120 s (reported stale);
//   - settle each active round on the first Full update with close_ts ≤ publish_time ≤ close_ts + close_window,
//     also driven by an onAccountChange subscription while the round is in its window (Partial updates wait);
//   - one price ends a round and starts the next: the round ending at B is settled in the same transaction that
//     opens the round starting at B, so both read one update and the new round's baseline (its price to beat) is
//     the old round's close. A round settles alone only when that open cannot carry it: no open coming for its
//     feed and price account (disabled, paused, boundary done or given up), a joint send that failed, or fewer than
//     JOIN_MARGIN seconds left in its window;
//   - cancel each round still active after close_ts + close_window;
//   - close each settled or cancelled round that owes nothing (or is 30 days past settled_at).
//
// Before every send the account state is read again: if another keeper already acted, nothing is sent. Retries are
// bounded: opens by B + 50, settles by the window's end, cancels and closes by an exponential backoff that gives up
// after CANCEL_CLOSE_MAX_ATTEMPTS (the round is then listed as stuck in /health).
//
// A price account is read by its owner, as the program does: the Pyth receiver (PriceUpdateV2, src/pyth.ts) or the
// Chainlink store (Transmissions, src/chainlink.ts). A Chainlink transmission becomes a Full update with conf 0,
// exponent −decimals and publish_time = timestamp, and a Chainlink feed's feed_id is its price account's own bytes,
// so every rule above applies to both unchanged (Chainlink feeds update every ~3 s and run a 30 s close window).
import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import type { AccountData, Chain } from './chain.js';
import type { Logger } from './log.js';
import { CHAINLINK_STORE, ChainlinkDecodeError, chainlinkPriceUpdate, isChainlinkFeed } from './chainlink.js';
import { PYTH_RECEIVER, type PriceUpdate, PythDecodeError, decodePriceUpdate, formatPrice, isFull, moveRailOk, priceRailsOk } from './pyth.js';
import type { Action, SendResult, Sender } from './sender.js';
import {
  PAUSE_TURBO, TURBO_FEED_SIZE, TURBO_ROUND_SIZE, type TurboFeedView, type TurboRoundView, type Venue, type VenueConfigView,
  closable, isActive, outstanding,
} from './venue.js';

export interface Clock {
  /** Unix seconds. */
  now(): number;
}
export const systemClock: Clock = { now: () => Math.floor(Date.now() / 1000) };

/** The brief's timing rules, in seconds. */
export const TIMING = {
  /** Open only on a Full update with publish_time ≥ now − OPEN_FRESHNESS (the program allows 60). */
  OPEN_FRESHNESS: 55,
  /** Retry an open until now > B + OPEN_GIVE_UP (the program allows 60). */
  OPEN_GIVE_UP: 50,
  /** A feed whose latest update is older than this is stale: no open, flagged in /health. */
  STALE_AFTER: 120,
  OPEN_RETRY: 5,
  SETTLE_RETRY: 2,
  /** A round waits for the next round's open to carry its settle until this many seconds before its window ends. */
  JOIN_MARGIN: 10,
  BACKOFF_BASE: 2,
  BACKOFF_CAP: 1_800,
} as const;
export const CANCEL_CLOSE_MAX_ATTEMPTS = 20;
export const LOW_BALANCE_LAMPORTS = 0.2 * LAMPORTS_PER_SOL;

interface PriceObs {
  account: string;
  /** When the keeper last read or was told about the account. */
  seenAt: number;
  /** Pyth PriceUpdateV2 or a Chainlink transmission (in the same shape: Full, conf 0); null when unusable. */
  update: PriceUpdate | null;
  /** Why `update` is null or unusable (missing account, wrong owner, undecodable). */
  error: string | null;
}

interface Boundary {
  openTs: number;
  state: 'pending' | 'opened' | 'skipped' | 'dry-run';
  attempts: number;
  nextTryAt: number;
  waiting: string | null;
}

interface FeedState {
  view: TurboFeedView;
  boundary: Boundary | null;
  lastOpened: { openTs: number; round: string; signature: string | null; by: 'keeper' | 'other' } | null;
  lastError: string | null;
}

interface Retry {
  attempts: number;
  nextTryAt: number;
}

interface RoundState {
  view: TurboRoundView;
  retry: Record<Exclude<Action, 'open' | 'judge' | 'vote' | 'claim_bond' | 'graduate'>, Retry>;
  gaveUp: Set<Action>;
  dryRunDone: Set<Action>;
  /** publish_time of the last update logged as not qualifying (to log each once). */
  noted: number | null;
  /** A joint settle-and-open carrying this round's settle is in flight. */
  joining: boolean;
  /** A joint send failed: settle this round alone. */
  soloSettle: boolean;
}

export interface Counts {
  opened: number;
  settled: number;
  cancelled: number;
  closed: number;
  failed: number;
  skipped: number;
}

export interface FeedHealth {
  symbol: string;
  /** Which oracle the feed reads: Chainlink iff its feed_id is its price account's own 32 bytes. */
  oracle: 'pyth' | 'chainlink';
  status: 'ok' | 'stale';
  priceAccount: string;
  duration: number;
  closeWindow: number;
  lastUpdateAge: number | null;
  lastPublishTime: number | null;
  verification: 'full' | 'partial' | null;
  price: string | null;
  error: string | null;
  /** The last open attempt's error (an Anchor error name when there is one); null after a success. */
  lastOpenError: string | null;
  lastOpenedRound: FeedState['lastOpened'];
  boundary: { openTs: number; state: Boundary['state']; attempts: number; waiting: string | null } | null;
}

export interface Health {
  ok: boolean;
  warnings: string[];
  now: number;
  startedAt: number;
  dryRun: boolean;
  keeper: string;
  program: string;
  symbols: string[] | null;
  paused: boolean | null;
  lastDiscovery: { at: number; ok: boolean; error: string | null } | null;
  lastTick: number | null;
  balance: { lamports: number; sol: number; low: boolean; warning: string | null } | null;
  feeds: FeedHealth[];
  rounds: { tracked: number; active: number; awaitingSettle: number; awaitingClaims: number; stuck: Array<{ round: string; symbol: string; action: Action }> };
  counts: Counts;
  subscriptions: number;
}

export interface KeeperDeps {
  chain: Chain;
  sender: Sender;
  venue: Venue;
  clock?: Clock;
  log: Logger;
  /** KEEPER_SYMBOLS: only these symbols (feeds and rounds) when set. */
  symbols?: string[] | null;
  dryRun?: boolean;
}

const k = (p: PublicKey) => p.toBase58();

export class Keeper {
  readonly counts: Counts = { opened: 0, settled: 0, cancelled: 0, closed: 0, failed: 0, skipped: 0 };
  private readonly feeds = new Map<string, FeedState>();
  private readonly rounds = new Map<string, RoundState>();
  private readonly prices = new Map<string, PriceObs>();
  private readonly subs = new Map<string, () => void>();
  private readonly inflight = new Map<string, Promise<void>>();
  private config: VenueConfigView | null = null;
  private balance: number | null = null;
  private lowWarned = false;
  private lastDiscovery: Health['lastDiscovery'] = null;
  private lastTick: number | null = null;
  private ticking = false;
  private discovering = false;
  private stopped = false;
  private readonly clock: Clock;
  private readonly startedAt: number;
  private readonly allow: Set<string> | null;
  private readonly dryRun: boolean;

  constructor(private readonly d: KeeperDeps) {
    this.clock = d.clock ?? systemClock;
    this.startedAt = this.clock.now();
    this.allow = d.symbols?.length ? new Set(d.symbols) : null;
    this.dryRun = d.dryRun ?? false;
  }

  private allowed(symbol: string): boolean {
    return this.allow === null || this.allow.has(symbol);
  }

  // ------------------------------------------------------------------ discovery

  /** Reads every TurboFeed, TurboRound, the VenueConfig and the balance. Keeps the previous view on failure. */
  async discover(): Promise<void> {
    if (this.discovering || this.stopped) return;
    this.discovering = true;
    const now = this.clock.now();
    const { chain, venue, log } = this.d;
    try {
      const [feedAccs, roundAccs, [cfgAcc], balance] = await Promise.all([
        chain.getProgramAccounts(venue.programId, venue.accountDiscriminator('TurboFeed'), TURBO_FEED_SIZE),
        chain.getProgramAccounts(venue.programId, venue.accountDiscriminator('TurboRound'), TURBO_ROUND_SIZE),
        chain.getAccounts([venue.config]),
        chain.getBalance(this.d.sender.payer),
      ]);
      this.balance = balance;
      if (cfgAcc && cfgAcc.owner.equals(venue.programId)) {
        this.config = venue.decodeConfig(cfgAcc.data);
      } else {
        this.config = null;
        log.error('VenueConfig not found: is veiled_venue initialized on this cluster?', { config: venue.config });
      }

      const seenFeeds = new Set<string>();
      for (const { pubkey, account } of feedAccs) {
        let view: TurboFeedView;
        try {
          view = venue.decodeFeed(pubkey, account.data);
        } catch (e) {
          log.warn('skipping an undecodable TurboFeed', { feed: pubkey, error: (e as Error).message });
          continue;
        }
        if (!view.enabled || !this.allowed(view.symbol)) continue;
        seenFeeds.add(view.symbol);
        const prev = this.feeds.get(view.symbol);
        if (!prev) {
          log.info('feed enabled', { symbol: view.symbol, priceAccount: view.priceAccount, duration: view.duration, closeWindow: view.closeWindow });
          this.feeds.set(view.symbol, { view, boundary: null, lastOpened: null, lastError: null });
        } else {
          if (!prev.view.priceAccount.equals(view.priceAccount) || prev.view.duration !== view.duration || prev.view.feedId !== view.feedId) {
            log.info('feed changed', { symbol: view.symbol, priceAccount: view.priceAccount, duration: view.duration, closeWindow: view.closeWindow });
            prev.boundary = null;
          }
          prev.view = view;
        }
      }
      for (const symbol of [...this.feeds.keys()]) {
        if (!seenFeeds.has(symbol)) {
          log.info('feed disabled or removed: no more opens', { symbol });
          this.feeds.delete(symbol);
        }
      }

      const seenRounds = new Set<string>();
      for (const { pubkey, account } of roundAccs) {
        let view: TurboRoundView;
        try {
          view = venue.decodeRound(pubkey, account.data);
        } catch (e) {
          log.warn('skipping an undecodable TurboRound', { round: pubkey, error: (e as Error).message });
          continue;
        }
        if (!this.allowed(view.symbol)) continue;
        seenRounds.add(k(pubkey));
        this.adoptRound(view);
      }
      for (const id of [...this.rounds.keys()]) {
        if (!seenRounds.has(id) && !this.inflightFor(id)) this.rounds.delete(id);
      }
      this.lastDiscovery = { at: now, ok: true, error: null };
      log.debug('discovery', { feeds: this.feeds.size, rounds: this.rounds.size, balance });
      const low = balance < LOW_BALANCE_LAMPORTS;
      if (low && !this.lowWarned) log.warn('keeper balance below 0.2 SOL', { keeper: this.d.sender.payer, lamports: balance });
      if (!low && this.lowWarned) log.info('keeper balance back above 0.2 SOL', { lamports: balance });
      this.lowWarned = low;
    } catch (e) {
      this.lastDiscovery = { at: now, ok: false, error: (e as Error).message };
      log.error('discovery failed', { error: (e as Error).message });
    } finally {
      this.discovering = false;
    }
  }

  private adoptRound(view: TurboRoundView): RoundState {
    const id = k(view.address);
    const prev = this.rounds.get(id);
    if (prev) {
      prev.view = view;
      return prev;
    }
    const fresh = (): Retry => ({ attempts: 0, nextTryAt: 0 });
    const st: RoundState = {
      view,
      retry: { settle: fresh(), cancel: fresh(), close: fresh() },
      gaveUp: new Set(),
      dryRunDone: new Set(),
      noted: null,
      joining: false,
      soloSettle: false,
    };
    this.rounds.set(id, st);
    const feed = this.feeds.get(view.symbol);
    if (feed && (!feed.lastOpened || feed.lastOpened.openTs < view.openTs)) {
      feed.lastOpened = { openTs: view.openTs, round: id, signature: null, by: view.opener.equals(this.d.sender.payer) ? 'keeper' : 'other' };
    }
    return st;
  }

  // ------------------------------------------------------------------ prices

  private observe(account: PublicKey, acc: AccountData | null, now: number): PriceObs {
    const id = k(account);
    let obs: PriceObs;
    const owner = acc ? k(acc.owner) : null;
    if (!acc) {
      obs = { account: id, seenAt: now, update: null, error: 'price account not found' };
    } else if (owner !== PYTH_RECEIVER && owner !== CHAINLINK_STORE) {
      obs = {
        account: id, seenAt: now, update: null,
        error: `price account owner is ${owner}, neither the Pyth receiver (${PYTH_RECEIVER}) nor the Chainlink store (${CHAINLINK_STORE})`,
      };
    } else {
      // The program picks the oracle by the owner too (Pyth PriceUpdateV2 or Chainlink Transmissions).
      try {
        const update = owner === PYTH_RECEIVER ? decodePriceUpdate(acc.data) : chainlinkPriceUpdate(account, acc.data);
        obs = { account: id, seenAt: now, update, error: null };
      } catch (e) {
        const error = e instanceof PythDecodeError ? e.message
          : e instanceof ChainlinkDecodeError ? `Chainlink ${e.message}`
          : `undecodable: ${(e as Error).message}`;
        obs = { account: id, seenAt: now, update: null, error };
      }
    }
    // An older publish_time than the one already seen (a lagging RPC node) never replaces a newer one.
    const prev = this.prices.get(id);
    if (prev?.update && obs.update && obs.update.publishTime < prev.update.publishTime) return prev;
    this.prices.set(id, obs);
    return obs;
  }

  /** A pushed account change (onAccountChange): record it and settle any round waiting on it. */
  onPriceChange(account: PublicKey, acc: AccountData): void {
    if (this.stopped) return;
    const now = this.clock.now();
    this.observe(account, acc, now);
    for (const st of this.rounds.values()) {
      if (st.view.priceAccount.equals(account)) this.maybeSettle(st, now);
    }
  }

  private feedUpdate(feed: TurboFeedView): { update: PriceUpdate | null; error: string | null } {
    const obs = this.prices.get(k(feed.priceAccount));
    if (!obs) return { update: null, error: null };
    if (obs.error || !obs.update) return { update: null, error: obs.error };
    if (obs.update.feedId !== feed.feedId) return { update: null, error: `price account carries feed ${obs.update.feedId}, not ${feed.feedId}` };
    return { update: obs.update, error: null };
  }

  // ------------------------------------------------------------------ tick

  /** One pass: read the prices in use, then open, settle, cancel and close what is due. */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const now = this.clock.now();
      const watch = new Map<string, PublicKey>();
      for (const f of this.feeds.values()) watch.set(k(f.view.priceAccount), f.view.priceAccount);
      for (const st of this.rounds.values()) {
        if (this.inSettleWindow(st.view, now)) watch.set(k(st.view.priceAccount), st.view.priceAccount);
      }
      const keys = [...watch.values()];
      if (keys.length) {
        try {
          const accs = await this.d.chain.getAccounts(keys);
          keys.forEach((key, i) => this.observe(key, accs[i] ?? null, now));
        } catch (e) {
          this.d.log.warn('price poll failed', { error: (e as Error).message });
        }
      }
      for (const f of this.feeds.values()) this.maybeOpen(f, now);
      for (const st of [...this.rounds.values()]) {
        this.maybeSettle(st, now);
        this.maybeCancel(st, now);
        this.maybeClose(st, now);
      }
      this.syncSubscriptions(now);
      this.lastTick = now;
    } finally {
      this.ticking = false;
    }
  }

  private inSettleWindow(r: TurboRoundView, now: number): boolean {
    return isActive(r) && now >= r.closeTs && now <= r.closeTs + r.closeWindow;
  }

  private syncSubscriptions(now: number): void {
    const want = new Map<string, PublicKey>();
    for (const st of this.rounds.values()) {
      if (this.inSettleWindow(st.view, now)) want.set(k(st.view.priceAccount), st.view.priceAccount);
    }
    for (const [id, key] of want) {
      if (this.subs.has(id)) continue;
      try {
        this.subs.set(id, this.d.chain.subscribe(key, (acc) => this.onPriceChange(key, acc)));
        this.d.log.debug('watching price account', { priceAccount: id });
      } catch (e) {
        this.d.log.warn('subscribe failed (polling continues)', { priceAccount: id, error: (e as Error).message });
      }
    }
    for (const [id, unsub] of [...this.subs]) {
      if (!want.has(id)) {
        unsub();
        this.subs.delete(id);
      }
    }
  }

  // ------------------------------------------------------------------ tasks

  private inflightFor(roundId: string): boolean {
    for (const key of this.inflight.keys()) if (key.endsWith(`:${roundId}`)) return true;
    return false;
  }

  private launch(key: string, task: () => Promise<void>): void {
    if (this.inflight.has(key)) return;
    const p = task()
      .catch((e: unknown) => {
        this.counts.failed++;
        this.d.log.error('keeper task failed', { task: key, error: (e as Error).message });
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
  }

  /** Resolves once no send is in flight (tests; shutdown). */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight.values()]);
  }

  private failed(action: Action, res: Extract<SendResult, { ok: false }>, ctx: Record<string, unknown>): void {
    this.counts.failed++;
    this.d.log.warn(`${action} not done`, { ...ctx, stage: res.stage, error: res.error, code: res.code, signature: res.signature });
  }

  // ------------------------------------------------------------------ open

  private openable(feed: TurboFeedView, now: number, openTs: number): { ok: true; update: PriceUpdate } | { ok: false; why: string; stale: boolean } {
    const { update, error } = this.feedUpdate(feed);
    if (!update) return { ok: false, why: error ?? 'no price read yet', stale: error !== null };
    const age = now - update.publishTime;
    if (age > TIMING.STALE_AFTER) return { ok: false, why: `latest update is ${age} s old`, stale: true };
    // The baseline is a price of the round itself, and the same update settles the round ending at B (published ≥ B).
    if (update.publishTime < openTs) return { ok: false, why: 'no update since the boundary yet', stale: false };
    if (!isFull(update)) return { ok: false, why: 'latest update is Partial', stale: false };
    if (update.publishTime < now - TIMING.OPEN_FRESHNESS) return { ok: false, why: `latest update is ${age} s old (need ≤ ${TIMING.OPEN_FRESHNESS})`, stale: false };
    if (!priceRailsOk(update)) return { ok: false, why: 'price fails the rails (price > 0, conf ≤ price/200)', stale: false };
    return { ok: true, update };
  }

  private maybeOpen(feed: FeedState, now: number): void {
    const { view } = feed;
    const { log } = this.d;
    const b = feed.boundary;
    if (b && b.state === 'pending' && now > b.openTs + TIMING.OPEN_GIVE_UP && !this.inflight.has(`open:${view.symbol}:${b.openTs}`)) {
      b.state = 'skipped';
      this.counts.skipped++;
      log.warn('open skipped: no fresh Full update in time', { symbol: view.symbol, openTs: b.openTs, attempts: b.attempts, waiting: b.waiting });
    }
    const B = Math.floor(now / view.duration) * view.duration;
    if (B <= 0) return;
    if (!feed.boundary || feed.boundary.openTs !== B) {
      // A boundary first seen after its open window (e.g. on start) is not ours to report.
      if (now > B + TIMING.OPEN_GIVE_UP) return;
      feed.boundary = { openTs: B, state: 'pending', attempts: 0, nextTryAt: 0, waiting: null };
    }
    const cur = feed.boundary;
    if (cur.state !== 'pending' || now < cur.nextTryAt) return;
    const key = `open:${view.symbol}:${B}`;
    if (this.inflight.has(key)) return;
    const roundAddr = this.d.venue.roundAddress(view.symbol, B);
    if (this.rounds.has(k(roundAddr))) {
      cur.state = 'opened';
      return;
    }
    if (this.config && (this.config.paused & PAUSE_TURBO) !== 0) return this.wait(feed, 'venue paused (PAUSE_TURBO)');
    const check = this.openable(view, now, B);
    if (!check.ok) return this.wait(feed, check.why);
    cur.waiting = null;
    this.launch(key, () => this.open(feed, B, roundAddr));
  }

  private wait(feed: FeedState, why: string): void {
    const b = feed.boundary;
    if (!b || b.waiting === why) return;
    b.waiting = why;
    this.d.log.info('open waiting', { symbol: feed.view.symbol, openTs: b.openTs, why });
  }

  /**
   * The active round of `view`'s feed ending at `openTs` on the same price account, whose settle the open at
   * `openTs` carries (null: the open goes alone).
   */
  private endingRound(view: TurboFeedView, openTs: number): RoundState | null {
    for (const st of this.rounds.values()) {
      const r = st.view;
      if (r.symbol !== view.symbol || r.closeTs !== openTs || !isActive(r) || !r.priceAccount.equals(view.priceAccount)) continue;
      if (st.soloSettle || st.gaveUp.has('settle') || st.dryRunDone.has('settle') || this.inflight.has(`settle:${k(r.address)}`)) return null;
      return st;
    }
    return null;
  }

  private async open(feed: FeedState, openTs: number, roundAddr: PublicKey): Promise<void> {
    const { chain, venue, sender, log } = this.d;
    const { view } = feed;
    const b = feed.boundary!;
    b.attempts++;
    const ctx = { symbol: view.symbol, openTs, round: roundAddr };
    const ending = this.endingRound(view, openTs);
    // The account state decides: if the round exists, someone opened it; the ending round settles only if active.
    const [roundAcc, priceAcc, endingAcc] = await chain.getAccounts(
      ending ? [roundAddr, view.priceAccount, ending.view.address] : [roundAddr, view.priceAccount],
    );
    const now = this.clock.now();
    const obs = this.observe(view.priceAccount, priceAcc ?? null, now);
    if (roundAcc && roundAcc.owner.equals(venue.programId) && roundAcc.data.length > 0) {
      b.state = 'opened';
      const st = this.adoptRound(venue.decodeRound(roundAddr, roundAcc.data));
      log.info('open: round already exists (another keeper opened it)', { ...ctx, opener: st.view.opener });
      return;
    }
    if (now > openTs + TIMING.OPEN_GIVE_UP) return;
    const check = this.openable(view, now, openTs);
    if (!check.ok) return this.wait(feed, check.why);
    let join: RoundState | null = null;
    if (ending && endingAcc) {
      const r = (ending.view = venue.decodeRound(ending.view.address, endingAcc.data));
      if (isActive(r) && now <= r.closeTs + r.closeWindow && !this.settleBlocker(r, obs)) join = ending;
    } else if (ending && !endingAcc) {
      this.rounds.delete(k(ending.view.address));
    }
    const u = check.update;
    const jctx = join ? { settles: join.view.address, settlesOpenTs: join.view.openTs } : {};
    if (join) {
      join.joining = true;
      join.retry.settle.attempts++;
    }
    let res: SendResult;
    try {
      res = await sender.send({
        action: 'open',
        ...(join ? { prefix: [venue.settleRound({ round: join.view.address, priceAccount: join.view.priceAccount })] } : {}),
        ix: venue.openRound({ opener: sender.payer, symbol: view.symbol, openTs, priceAccount: view.priceAccount }),
        deadline: join ? Math.min(openTs + TIMING.OPEN_GIVE_UP, join.view.closeTs + join.view.closeWindow) : openTs + TIMING.OPEN_GIVE_UP,
        context: { ...ctx, ...jctx, baselinePublishTime: u.publishTime, price: formatPrice(u.price, u.exponent) },
      });
    } finally {
      if (join) join.joining = false;
    }
    if (!res.ok) {
      this.failed('open', res, { ...ctx, ...jctx });
      b.nextTryAt = this.clock.now() + TIMING.OPEN_RETRY;
      feed.lastError = res.code ?? res.error;
      // The ending round must not wait on another joint try: it settles alone (the window is short).
      if (join) join.soloSettle = true;
      return;
    }
    if (res.dryRun) {
      b.state = 'dry-run';
      if (join) join.dryRunDone.add('settle');
      return;
    }
    b.state = 'opened';
    this.counts.opened++;
    feed.lastError = null;
    feed.lastOpened = { openTs, round: k(roundAddr), signature: res.signature, by: 'keeper' };
    if (join) {
      this.counts.settled++;
      log.info('settled', {
        symbol: join.view.symbol, round: join.view.address, openTs: join.view.openTs, closeTs: join.view.closeTs,
        signature: res.signature, publishTime: u.publishTime, withOpen: true,
      });
      await this.refresh(join);
    }
    log.info('opened', { ...ctx, signature: res.signature, ...(join ? { baselineIsCloseOf: join.view.address } : {}) });
    try {
      const [acc] = await chain.getAccounts([roundAddr]);
      if (acc && acc.owner.equals(venue.programId)) this.adoptRound(venue.decodeRound(roundAddr, acc.data));
    } catch {
      // Discovery picks it up within a minute.
    }
  }

  // ------------------------------------------------------------------ settle

  /** Why `update` cannot settle `r` (null: it can). */
  private settleBlocker(r: TurboRoundView, obs: PriceObs | undefined): string | null {
    if (!obs) return 'no price read yet';
    if (obs.error || !obs.update) return obs.error ?? 'no price';
    const u = obs.update;
    if (u.feedId !== r.feedId) return `price account carries feed ${u.feedId}`;
    if (u.publishTime < r.closeTs) return 'no update since close_ts yet';
    if (u.publishTime > r.closeTs + r.closeWindow) return 'first update after close_ts is past the window';
    if (!isFull(u)) return 'Partial update';
    if (!priceRailsOk(u)) return 'price fails the rails (price > 0, conf ≤ price/200)';
    if (u.exponent !== r.baselineExpo) return `exponent ${u.exponent} ≠ baseline ${r.baselineExpo}`;
    if (!moveRailOk(r.baselinePrice, u.price)) return 'move from the baseline is over 50 %';
    return null;
  }

  /**
   * The feed whose next open will carry `st`'s settle (one transaction, so the new baseline is this close), or null
   * when `st` must settle alone: no enabled feed of its symbol on its price account at a boundary, turbo paused, that
   * boundary already opened or given up, a failed joint send, or fewer than JOIN_MARGIN seconds left in the window.
   */
  private openCarrying(st: RoundState, now: number): FeedState | null {
    const r = st.view;
    if (st.soloSettle || now > r.closeTs + r.closeWindow - TIMING.JOIN_MARGIN || now > r.closeTs + TIMING.OPEN_GIVE_UP) return null;
    if (this.config && (this.config.paused & PAUSE_TURBO) !== 0) return null;
    const feed = this.feeds.get(r.symbol);
    if (!feed || !feed.view.priceAccount.equals(r.priceAccount) || r.closeTs % feed.view.duration !== 0) return null;
    const b = feed.boundary;
    if (b && b.openTs === r.closeTs && b.state !== 'pending') return null;
    if (this.rounds.has(k(this.d.venue.roundAddress(r.symbol, r.closeTs)))) return null;
    return feed;
  }

  private maybeSettle(st: RoundState, now: number): void {
    const r = st.view;
    if (!this.inSettleWindow(r, now) || st.gaveUp.has('settle') || st.dryRunDone.has('settle')) return;
    const key = `settle:${k(r.address)}`;
    if (st.joining || this.inflight.has(key) || now < st.retry.settle.nextTryAt) return;
    const obs = this.prices.get(k(r.priceAccount));
    const why = this.settleBlocker(r, obs);
    if (why) {
      // Log an update that is new enough to matter (≥ close_ts) once, so Partial and rail misses are visible.
      const pt = obs?.update?.publishTime ?? null;
      if (pt !== null && pt >= r.closeTs && st.noted !== pt) {
        st.noted = pt;
        this.d.log.info('settle waiting', { symbol: r.symbol, round: r.address, closeTs: r.closeTs, publishTime: pt, why });
      }
      return;
    }
    const carrier = this.openCarrying(st, now);
    if (carrier) return this.maybeOpen(carrier, now);
    this.launch(key, () => this.settle(st));
  }

  private async settle(st: RoundState): Promise<void> {
    const { chain, venue, sender, log } = this.d;
    const r0 = st.view;
    const ctx = { symbol: r0.symbol, round: r0.address, openTs: r0.openTs, closeTs: r0.closeTs };
    st.retry.settle.attempts++;
    const [roundAcc, priceAcc] = await chain.getAccounts([r0.address, r0.priceAccount]);
    const now = this.clock.now();
    const obs = this.observe(r0.priceAccount, priceAcc ?? null, now);
    if (!roundAcc) {
      this.rounds.delete(k(r0.address));
      log.info('settle: round already closed', ctx);
      return;
    }
    const r = (st.view = venue.decodeRound(r0.address, roundAcc.data));
    if (!isActive(r)) {
      log.info('settle: already settled or cancelled (another keeper)', { ...ctx, status: r.status });
      return;
    }
    if (now > r.closeTs + r.closeWindow) return;
    if (this.settleBlocker(r, obs)) return;
    const u = obs.update!;
    const res = await sender.send({
      action: 'settle',
      ix: venue.settleRound({ round: r.address, priceAccount: r.priceAccount }),
      deadline: r.closeTs + r.closeWindow,
      context: { ...ctx, publishTime: u.publishTime, price: formatPrice(u.price, u.exponent) },
    });
    if (!res.ok) {
      this.failed('settle', res, ctx);
      st.retry.settle.nextTryAt = this.clock.now() + TIMING.SETTLE_RETRY;
      return;
    }
    if (res.dryRun) {
      st.dryRunDone.add('settle');
      return;
    }
    this.counts.settled++;
    log.info('settled', { ...ctx, signature: res.signature, publishTime: u.publishTime });
    await this.refresh(st);
  }

  // ------------------------------------------------------------------ cancel

  private backoff(t: Retry, now: number): void {
    t.nextTryAt = now + Math.min(TIMING.BACKOFF_BASE * 2 ** Math.max(0, t.attempts - 1), TIMING.BACKOFF_CAP);
  }

  private maybeCancel(st: RoundState, now: number): void {
    const r = st.view;
    if (!isActive(r) || !(now > r.closeTs + r.closeWindow)) return;
    if (st.gaveUp.has('cancel') || st.dryRunDone.has('cancel') || now < st.retry.cancel.nextTryAt) return;
    const id = k(r.address);
    if (st.joining || this.inflight.has(`settle:${id}`)) return;
    this.launch(`cancel:${id}`, () => this.cancel(st));
  }

  private async cancel(st: RoundState): Promise<void> {
    const { chain, venue, sender, log } = this.d;
    const ctx = { symbol: st.view.symbol, round: st.view.address, openTs: st.view.openTs, closeTs: st.view.closeTs };
    const t = st.retry.cancel;
    t.attempts++;
    const [roundAcc] = await chain.getAccounts([st.view.address]);
    if (!roundAcc) {
      this.rounds.delete(k(st.view.address));
      return;
    }
    const r = (st.view = venue.decodeRound(st.view.address, roundAcc.data));
    if (!isActive(r)) {
      log.info('cancel: already settled or cancelled (another keeper)', { ...ctx, status: r.status });
      return;
    }
    log.warn('round missed its settle window: cancelling so stakes refund', { ...ctx, windowEnd: r.closeTs + r.closeWindow });
    const res = await sender.send({ action: 'cancel', ix: venue.cancelRound({ signer: sender.payer, round: r.address }), context: ctx });
    if (!res.ok) {
      this.failed('cancel', res, ctx);
      this.giveUpOrBackoff(st, 'cancel', ctx);
      return;
    }
    if (res.dryRun) {
      st.dryRunDone.add('cancel');
      return;
    }
    this.counts.cancelled++;
    log.info('cancelled', { ...ctx, signature: res.signature });
    await this.refresh(st);
  }

  private giveUpOrBackoff(st: RoundState, action: 'cancel' | 'close', ctx: Record<string, unknown>): void {
    const t = st.retry[action];
    if (t.attempts >= CANCEL_CLOSE_MAX_ATTEMPTS) {
      st.gaveUp.add(action);
      this.d.log.error(`${action}: giving up after ${t.attempts} attempts (listed as stuck in /health)`, ctx);
      return;
    }
    this.backoff(t, this.clock.now());
  }

  // ------------------------------------------------------------------ close

  private maybeClose(st: RoundState, now: number): void {
    const r = st.view;
    if (!closable(r, now) || st.gaveUp.has('close') || st.dryRunDone.has('close') || now < st.retry.close.nextTryAt) return;
    this.launch(`close:${k(r.address)}`, () => this.close(st));
  }

  private async close(st: RoundState): Promise<void> {
    const { chain, venue, sender, log } = this.d;
    const id = k(st.view.address);
    const ctx = { symbol: st.view.symbol, round: st.view.address, openTs: st.view.openTs };
    const t = st.retry.close;
    t.attempts++;
    const [roundAcc, cfgAcc] = await chain.getAccounts([st.view.address, venue.config]);
    if (!roundAcc) {
      this.rounds.delete(id);
      log.info('close: round already closed (another keeper)', ctx);
      return;
    }
    if (cfgAcc && cfgAcc.owner.equals(venue.programId)) this.config = venue.decodeConfig(cfgAcc.data);
    if (!this.config) {
      log.error('close: VenueConfig not found', ctx);
      this.giveUpOrBackoff(st, 'close', ctx);
      return;
    }
    const r = (st.view = venue.decodeRound(st.view.address, roundAcc.data));
    const now = this.clock.now();
    if (!closable(r, now)) return;
    const res = await sender.send({
      action: 'close',
      ix: venue.closeRound({ round: r.address, opener: r.opener, vault: this.config.vault }),
      context: { ...ctx, outstanding: outstanding(r), feePot: r.feePot, rentTo: r.opener },
    });
    if (!res.ok) {
      this.failed('close', res, ctx);
      this.giveUpOrBackoff(st, 'close', ctx);
      return;
    }
    if (res.dryRun) {
      st.dryRunDone.add('close');
      return;
    }
    this.counts.closed++;
    this.rounds.delete(id);
    log.info('closed', { ...ctx, signature: res.signature, rentTo: r.opener });
  }

  /** Re-reads a round after a send (its new status decides what is next). */
  private async refresh(st: RoundState): Promise<void> {
    try {
      const [acc] = await this.d.chain.getAccounts([st.view.address]);
      if (!acc) this.rounds.delete(k(st.view.address));
      else st.view = this.d.venue.decodeRound(st.view.address, acc.data);
    } catch {
      // The next discovery reads it.
    }
  }

  // ------------------------------------------------------------------ ops

  stop(): void {
    this.stopped = true;
    for (const unsub of this.subs.values()) unsub();
    this.subs.clear();
  }

  health(): Health {
    const now = this.clock.now();
    const warnings: string[] = [];
    const feeds: FeedHealth[] = [...this.feeds.values()].map((f) => {
      const obs = this.prices.get(k(f.view.priceAccount));
      const { update, error } = this.feedUpdate(f.view);
      const age = update ? now - update.publishTime : null;
      const stale = age === null || age > TIMING.STALE_AFTER;
      if (stale) warnings.push(`${f.view.symbol} feed is stale${age === null ? '' : ` (${age} s)`}`);
      return {
        symbol: f.view.symbol,
        oracle: isChainlinkFeed(f.view.feedId, f.view.priceAccount) ? 'chainlink' : 'pyth',
        status: stale ? 'stale' : 'ok',
        priceAccount: k(f.view.priceAccount),
        duration: f.view.duration,
        closeWindow: f.view.closeWindow,
        lastUpdateAge: age,
        lastPublishTime: update?.publishTime ?? null,
        verification: update ? update.verification.level : null,
        price: update ? formatPrice(update.price, update.exponent) : null,
        error: error ?? (obs ? null : 'not read yet'),
        lastOpenError: f.lastError,
        lastOpenedRound: f.lastOpened,
        boundary: f.boundary ? { openTs: f.boundary.openTs, state: f.boundary.state, attempts: f.boundary.attempts, waiting: f.boundary.waiting } : null,
      };
    });
    const rounds = [...this.rounds.values()];
    const stuck = rounds.flatMap((st) => [...st.gaveUp].map((action) => ({ round: k(st.view.address), symbol: st.view.symbol, action })));
    if (stuck.length) warnings.push(`${stuck.length} round action(s) gave up`);
    const low = this.balance !== null && this.balance < LOW_BALANCE_LAMPORTS;
    if (low) warnings.push('keeper balance below 0.2 SOL');
    if (this.lastDiscovery && !this.lastDiscovery.ok) warnings.push('last discovery failed');
    const paused = this.config ? (this.config.paused & PAUSE_TURBO) !== 0 : null;
    if (paused) warnings.push('turbo is paused on the venue (no opens)');
    if (this.lastDiscovery?.ok && !this.feeds.size) warnings.push('no enabled turbo feed');
    return {
      ok: warnings.length === 0,
      warnings,
      now,
      startedAt: this.startedAt,
      dryRun: this.dryRun,
      keeper: k(this.d.sender.payer),
      program: k(this.d.venue.programId),
      symbols: this.allow ? [...this.allow] : null,
      paused,
      lastDiscovery: this.lastDiscovery,
      lastTick: this.lastTick,
      balance: this.balance === null ? null : {
        lamports: this.balance,
        sol: this.balance / LAMPORTS_PER_SOL,
        low,
        warning: low ? 'below 0.2 SOL: fund the keeper (each open locks ~0.0012 SOL of round rent until its close)' : null,
      },
      feeds,
      rounds: {
        tracked: rounds.length,
        active: rounds.filter((st) => isActive(st.view)).length,
        awaitingSettle: rounds.filter((st) => this.inSettleWindow(st.view, now)).length,
        awaitingClaims: rounds.filter((st) => !isActive(st.view) && !closable(st.view, now)).length,
        stuck,
      },
      counts: { ...this.counts },
      subscriptions: this.subs.size,
    };
  }
}
