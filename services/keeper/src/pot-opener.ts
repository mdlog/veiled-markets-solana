// The evidence pot opener (EVIDENCE-DESIGN §3.1): every POT_EVERY_S (10 min) it opens a pot, with the devnet terms, on
// each venue market that
// - the API lists (GET /v1/venue/markets: its text is stored and it is not a test market),
// - passed the market standards (docs/solana/MARKET-STANDARDS.md: `standards.status` "passed"),
// - still trades on chain (status active) with at least POT_MIN_WINDOW_H hours left before its close, so agents have
//   time to send evidence (the pot's cutoff is the market's close time),
// - has 2 to 4 outcomes, and has no pot yet (one per market: its PDA is empty).
//
// `open_evidence_pot` is the venue admin's: the key (POT_OPENER_KEYPAIR) must be VenueConfig.admin, which on devnet is
// also the program's upgrade authority. The keeper runs it when that key is given (on Railway for devnet, by the
// operator's choice), or it runs as its own process (pot-opener-main.ts, scripts/devnet/run-pot-opener.sh). The admin pays each pot's
// subsidy (50 mUSDC) and its rent. Spending is bounded: at most POT_PER_ROUND pots a round and POT_PER_DAY in any
// 24 hours, none that would take the admin's mUSDC below POT_RESERVE_USDC or its SOL below POT_MIN_SOL. Markets are
// taken oldest first. The market and its pot PDA are read on chain just before the send; a pot someone else opened
// first is skipped. A failed open waits an hour before it is tried again. Why opening waits is logged once per change.
import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { MARKET_STATUS, decodeMarket } from './evidence-agent.js';
import type { AccountData } from './chain.js';
import type { Logger } from './log.js';
import { associatedTokenAddress, evidencePotAddress, marketPda, openEvidencePotIx, venueConfigPda } from './sdk.js';
import type { Sender } from './sender.js';
import type { Venue } from './venue.js';

/** A failed open is tried again after this (s). */
export const POT_RETRY_AFTER = 3_600;
const DAY = 86_400;

export interface PotTerms {
  /** What one item puts at risk (micro-USDC). */
  stake: bigint;
  /** What the admin puts in (micro-USDC). */
  subsidy: bigint;
  /** The key allowed to post forecasts: the AI judge. */
  judge: PublicKey;
  /** Seconds a market must still trade for a pot to open on it. */
  minWindowSec: number;
  perRound: number;
  perDay: number;
  /** mUSDC (micro) the admin keeps: no pot takes its balance below it. */
  reserve: bigint;
  /** Lamports the admin keeps for fees and rent. */
  minLamports: number;
}

export const POT_DEFAULTS = {
  stake: 5_000_000n,
  subsidy: 50_000_000n,
  minWindowSec: 6 * 3_600,
  perRound: 3,
  perDay: 10,
  reserve: 0n,
  minLamports: 0.02 * LAMPORTS_PER_SOL,
} as const;

/** A venue market as GET /v1/venue/markets lists it: the fields the opener reads. */
export interface ListedMarket {
  market_id: string;
  status?: string;
  phase?: string;
  listed?: boolean;
  n?: number;
  close_ts?: number | string;
  created_at?: number | string | null;
  standards?: { status?: string } | null;
}

/** Why a listed market gets no pot now (read from the API's view; the chain is read again before a send). */
export type PotSkip = 'unlisted' | 'standards' | 'not_trading' | 'outcomes' | 'closes_soon';

const num = (v: number | string | null | undefined): number => (v === null || v === undefined || v === '' ? NaN : Number(v));

/** Why `m` gets no pot now, or null when it is a candidate. */
export function potSkip(m: ListedMarket, now: number, minWindowSec: number): PotSkip | null {
  if (m.listed !== true || !/^\d{1,20}$/.test(m.market_id)) return 'unlisted';
  if (m.standards?.status !== 'passed') return 'standards';
  if (m.status !== 'active' || m.phase !== 'trading') return 'not_trading';
  if (!Number.isInteger(m.n) || m.n! < 2 || m.n! > 4) return 'outcomes';
  const close = num(m.close_ts);
  if (!Number.isFinite(close) || close - now < minWindowSec) return 'closes_soon';
  return null;
}

/** The candidates in `list`, oldest first (created_at, then id). */
export function potCandidates(list: readonly ListedMarket[], now: number, minWindowSec: number): ListedMarket[] {
  const created = (m: ListedMarket) => (Number.isFinite(num(m.created_at)) ? num(m.created_at) : Number.MAX_SAFE_INTEGER);
  return list
    .filter((m) => potSkip(m, now, minWindowSec) === null)
    .sort((a, b) => created(a) - created(b) || (BigInt(a.market_id) < BigInt(b.market_id) ? -1 : 1));
}

/** The initial forecast: n equal shares of 10,000 bps, the remainder to the first outcomes. */
export function equalSplit(n: number): number[] {
  const base = Math.floor(10_000 / n);
  return Array.from({ length: n }, (_, i) => base + (i < 10_000 - base * n ? 1 : 0));
}

/** The admin's associated token account for `mint` (the SDK's derivation, as `open_evidence_pot` defaults to). */
export function associatedTokenAccount(owner: PublicKey, mint: PublicKey): PublicKey {
  return new PublicKey(associatedTokenAddress(owner, mint));
}

/** An SPL token account's amount (u64 at offset 64), or 0 when the account is missing or not a token account. */
export function tokenAmount(acc: AccountData | null): bigint {
  if (!acc || acc.data.length < 72) return 0n;
  return Buffer.from(acc.data).readBigUInt64LE(64);
}

/** Why the opener sent nothing this round although a market wanted a pot. */
export type PotWait = 'not_admin' | 'no_config' | 'daily_cap' | 'low_usdc' | 'low_sol';

export interface PotOpenerHealth {
  everySec: number;
  lastRound: { at: number; ok: boolean; error: string | null } | null;
  /** At the last round: listed markets that want a pot (before the chain was read). */
  candidates: number;
  opened: number;
  failed: number;
  waiting: PotWait | null;
  lastOpen: { marketId: string; pot: string; at: number; signature: string | null } | null;
}

export interface PotOpenerDeps {
  /** The API's market list (GET /v1/venue/markets?limit=200). */
  markets(): Promise<ListedMarket[]>;
  chain: { getAccounts(keys: PublicKey[]): Promise<(AccountData | null)[]> };
  /** Signs and pays as the venue admin. */
  sender: Sender;
  venue: Venue;
  log: Logger;
  terms: PotTerms;
  everySec: number;
  now?: () => number;
}

export class PotOpener {
  private readonly openedAt: number[] = [];
  private readonly retryAt = new Map<string, number>();
  private readonly dryRunDone = new Set<string>();
  private waiting: PotWait | null = null;
  private readonly state: PotOpenerHealth;

  constructor(private readonly d: PotOpenerDeps) {
    this.state = { everySec: d.everySec, lastRound: null, candidates: 0, opened: 0, failed: 0, waiting: null, lastOpen: null };
  }

  private now(): number {
    return this.d.now ? this.d.now() : Math.floor(Date.now() / 1000);
  }

  health(): PotOpenerHealth {
    return { ...this.state, waiting: this.waiting };
  }

  /** Logs why opening waits, once per change. */
  private wait(why: PotWait | null, fields: Record<string, unknown> = {}): void {
    if (why === this.waiting) return;
    this.waiting = why;
    if (why) this.d.log.warn('evidence pots wait', { reason: why, ...fields });
    else this.d.log.info('evidence pots can open again');
  }

  /** One round: the pots it opened (market ids). */
  async round(): Promise<string[]> {
    const at = this.now();
    try {
      const opened = await this.openDue(at);
      this.state.lastRound = { at, ok: true, error: null };
      return opened;
    } catch (e) {
      this.state.lastRound = { at, ok: false, error: (e as Error).message };
      throw e;
    }
  }

  private async openDue(now: number): Promise<string[]> {
    const { terms, venue, sender, chain, log } = this.d;
    const candidates = potCandidates(await this.d.markets(), now, terms.minWindowSec)
      .filter((m) => (this.retryAt.get(m.market_id) ?? 0) <= now && !this.dryRunDone.has(m.market_id));
    this.state.candidates = candidates.length;
    if (!candidates.length) return [];

    const ids = candidates.map((m) => BigInt(m.market_id));
    const programId = venue.programId;
    const accounts = await chain.getAccounts([
      venueConfigPda(programId), sender.payer,
      ...ids.flatMap((id) => [marketPda(id, programId), evidencePotAddress(id, programId)]),
    ]);
    const cfgAcc = accounts[0];
    if (!cfgAcc) {
      this.wait('no_config');
      return [];
    }
    const cfg = venue.decodeConfig(cfgAcc.data);
    if (!cfg.admin.equals(sender.payer)) {
      this.wait('not_admin', { key: sender.payer.toBase58(), admin: cfg.admin.toBase58() });
      return [];
    }
    let lamports = accounts[1]?.lamports ?? 0;
    const adminUsdc = associatedTokenAccount(sender.payer, cfg.usdcMint);
    let usdc = tokenAmount((await chain.getAccounts([adminUsdc]))[0] ?? null);

    const opened: string[] = [];
    while (this.openedAt.length && this.openedAt[0]! <= now - DAY) this.openedAt.shift();
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const marketAcc = accounts[2 + 2 * i];
      if (accounts[3 + 2 * i] || !marketAcc) continue; // a pot already, or no market at that id
      let m: ReturnType<typeof decodeMarket>;
      try {
        m = decodeMarket(venue, marketAcc.data);
      } catch {
        continue; // not a Market account at that address: nothing to open
      }
      if (m.status !== MARKET_STATUS.ACTIVE || m.closeTs - now < terms.minWindowSec || m.n < 2 || m.n > 4) continue;
      if (opened.length >= terms.perRound) break;
      if (this.openedAt.length >= terms.perDay) {
        this.wait('daily_cap', { perDay: terms.perDay });
        return opened;
      }
      if (usdc < terms.subsidy + terms.reserve) {
        this.wait('low_usdc', { admin: sender.payer.toBase58(), usdc: usdc.toString(), needs: (terms.subsidy + terms.reserve).toString() });
        return opened;
      }
      if (lamports < terms.minLamports) {
        this.wait('low_sol', { admin: sender.payer.toBase58(), lamports });
        return opened;
      }
      this.wait(null);

      const pot = evidencePotAddress(id, programId);
      const ix = openEvidencePotIx({
        programId, admin: sender.payer, marketId: id, stake: terms.stake, subsidy: terms.subsidy, cutoff: BigInt(m.closeTs),
        judge: terms.judge, p0: equalSplit(m.n), adminUsdc,
      });
      const context = { marketId: id.toString(), pot: pot.toBase58(), closeTs: m.closeTs, subsidy: terms.subsidy.toString() };
      const r = await sender.send({ action: 'open_pot', ix, deadline: m.closeTs, context });
      if (!r.ok) {
        // Someone else's pot may have landed first: the next round reads the PDA and skips it.
        this.state.failed++;
        this.retryAt.set(id.toString(), now + POT_RETRY_AFTER);
        log.warn('evidence pot not opened', { ...context, stage: r.stage, error: r.error, code: r.code, retryAfterSec: POT_RETRY_AFTER });
        continue;
      }
      if (r.dryRun) {
        this.dryRunDone.add(id.toString());
        log.info('dry run: would open an evidence pot', { ...context, simulationError: r.simulationError });
        continue;
      }
      this.openedAt.push(now);
      this.state.opened++;
      this.state.lastOpen = { marketId: id.toString(), pot: pot.toBase58(), at: now, signature: r.signature };
      usdc -= terms.subsidy;
      lamports -= 0.005 * LAMPORTS_PER_SOL; // the pot's rent and the fee, roughly, until the next round reads it again
      opened.push(id.toString());
      log.info('opened an evidence pot', { ...context, signature: r.signature });
    }
    return opened;
  }
}

/** GET /v1/venue/markets?limit=200 of the public API. */
export async function fetchListedMarkets(apiUrl: string, f: typeof fetch = fetch): Promise<ListedMarket[]> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await f(`${apiUrl.replace(/\/+$/, '')}/v1/venue/markets?limit=200`, { signal: ctl.signal });
    if (r.status !== 200) throw new Error(`GET /v1/venue/markets: HTTP ${r.status}`);
    const body = (await r.json()) as { markets?: ListedMarket[] };
    return Array.isArray(body.markets) ? body.markets : [];
  } finally {
    clearTimeout(timer);
  }
}
