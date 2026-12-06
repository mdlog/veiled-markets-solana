// The launch graduation crank (docs/solana/LAUNCH-DESIGN.md §5 "Keeper", §2.2 `graduate_launch`). Every
// KEEPER_GRADUATE_EVERY_S (15 s) it reads every Launch from the chain (getProgramAccounts on the account
// discriminator and its 190 bytes, through the RPC the turbo keeper uses: an API outage never holds a graduation back)
// and sends `graduate_launch`, signed and paid by the keeper key (the Market's rent, ~0.0042 SOL), for each launch
// that
// - passes the program's gate (`canGraduate`: FUNDING, before its funding deadline, PAUSE_CREATE off, Σ pledged ≥
//   threshold, each side ≥ 5 % of the total),
// - has an empty Market PDA (otherwise a direct MKT_CREATE of the same text came first: pledgers withdraw, §2.6),
// - and is more than GRADUATE_DEADLINE_MARGIN from its funding deadline (a later send may land after it: refused, fee
//   spent).
//
// Graduation is permissionless: the app's relayer route, the devnet script or another keeper may get there first. The
// launch, its Market PDA and the config are read again just before each send, as the turbo keeper does, and again
// after a send that did not land: a launch someone else graduated is logged once and dropped, never retried. Other
// failures are retried after one period, then twice as long each time (capped at 5 min), while the deadline allows.
// Below GRADUATE_MIN_BALANCE nothing is sent and /health says why. Why a launch waits is logged once per change.
import { LAMPORTS_PER_SOL, type PublicKey } from '@solana/web3.js';
import type { AccountData, Chain } from './chain.js';
import { type Clock, type Health, systemClock } from './keeper.js';
import type { Logger } from './log.js';
import {
  LAUNCH_ACCOUNT_BYTES, LAUNCH_FUNDING, LAUNCH_GRADUATED, PAUSE_CREATE, type GraduateBlock, type LaunchAccount, canGraduate,
  decodeLaunch, graduateLaunchIx, launchAccountDiscriminator, launchPda, marketPda,
} from './sdk.js';
import type { SendResult, Sender } from './sender.js';
import type { Venue, VenueConfigView } from './venue.js';

/** No send this close to the funding deadline (s): the transaction could land after it and be refused, fee spent. */
export const GRADUATE_DEADLINE_MARGIN = 10;
/** Below this the keeper graduates nothing: the Market's rent (472 B, ~0.0042 SOL) and the fee, with room to spare. */
export const GRADUATE_MIN_BALANCE = 0.01 * LAMPORTS_PER_SOL;
/** A failed graduation waits one period, then twice as long each time, up to this (s). */
export const GRADUATE_BACKOFF_CAP = 300;

const LAUNCH_DISCRIMINATOR = launchAccountDiscriminator();

/** Why a funding launch is not sent now: the program's gate first, then the keeper's own checks. */
export type GraduateWait = GraduateBlock | 'market_exists' | 'deadline_near';

interface LaunchState {
  marketId: bigint;
  /** The last reason it waited (null: it passed every check), logged once per change. */
  waiting: GraduateWait | null;
  attempts: number;
  nextTryAt: number;
  /** Counted as missed (expired while it could graduate), so it is counted once. */
  missed: boolean;
  dryRunDone: boolean;
}

export interface GraduateCounts {
  /** Graduations this process confirmed. */
  graduated: number;
  /** Launches it was about to graduate, or had sent, that someone else graduated first. */
  lostRace: number;
  /** Sends that did not land for any other reason. */
  failed: number;
  /** Launches this process had due (every check passed) that expired ungraduated: out of SOL, or sends failing. */
  missed: number;
}

export interface GraduateHealth {
  enabled: true;
  everySec: number;
  lastRound: { at: number; ok: boolean; error: string | null } | null;
  /** At the last round: launches funding before their deadline, and those that passed every check. */
  funding: number;
  eligible: number;
  /** VenueConfig's PAUSE_CREATE bit (null before it is read). */
  paused: boolean | null;
  /** The balance read when a launch was last due; `low`: below GRADUATE_MIN_BALANCE, so nothing was sent. */
  balance: { lamports: number; low: boolean } | null;
  /** The last graduation the keeper sent or saw happen first (`signature` only for its own). */
  lastGraduation: { marketId: string; launch: string; market: string; at: number; signature: string | null; by: 'keeper' | 'other' | 'unknown' } | null;
  /** The last send that did not land (not a lost race). */
  lastError: { marketId: string; at: number; stage: string; error: string; code: string | null } | null;
  counts: GraduateCounts;
  warnings: string[];
}

export interface GraduatorDeps {
  chain: Pick<Chain, 'getAccounts' | 'getProgramAccounts' | 'getBalance'>;
  /** Signs and pays: the keeper key. */
  sender: Sender;
  venue: Venue;
  log: Logger;
  clock?: Clock;
  /** The period (KEEPER_GRADUATE_EVERY_S): the first retry's wait, and reported in /health. */
  everySec: number;
}

interface Open {
  address: PublicKey;
  launch: LaunchAccount;
  st: LaunchState;
}

const k = (p: PublicKey) => p.toBase58();
const has = (a: AccountData | null | undefined): a is AccountData => Boolean(a && a.data.length > 0);

export class Graduator {
  readonly counts: GraduateCounts = { graduated: 0, lostRace: 0, failed: 0, missed: 0 };
  private readonly launches = new Map<string, LaunchState>();
  private lastRound: GraduateHealth['lastRound'] = null;
  private lastGraduation: GraduateHealth['lastGraduation'] = null;
  private lastError: GraduateHealth['lastError'] = null;
  private funding = 0;
  private eligible = 0;
  private paused: boolean | null = null;
  private balance: GraduateHealth['balance'] = null;
  /** Due launches were held back for the balance at the last round. */
  private starved = false;
  private running = false;
  private stopped = false;
  private readonly clock: Clock;

  constructor(private readonly d: GraduatorDeps) {
    this.clock = d.clock ?? systemClock;
  }

  /** One pass over every launch; returns the graduations it confirmed. Never throws: a failed pass is reported. */
  async round(): Promise<number> {
    if (this.running || this.stopped) return 0;
    this.running = true;
    const now = this.clock.now();
    try {
      const n = await this.pass(now);
      this.lastRound = { at: now, ok: true, error: null };
      return n;
    } catch (e) {
      const error = (e as Error).message;
      // An RPC outage fails every pass: logged when it starts or changes, not every period.
      if (this.lastRound?.error !== error) this.d.log.warn('launch round failed', { error });
      this.lastRound = { at: now, ok: false, error };
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async pass(now: number): Promise<number> {
    const { chain, venue, sender, log } = this.d;
    const programId = venue.programId;
    const scan = await chain.getProgramAccounts(programId, LAUNCH_DISCRIMINATOR, LAUNCH_ACCOUNT_BYTES);
    const open: Open[] = [];
    const seen = new Set<string>();
    for (const { pubkey, account } of scan) {
      let launch: LaunchAccount;
      try {
        launch = decodeLaunch(account.data);
      } catch {
        continue; // the node filtered on the discriminator and the size: only a broken RPC answer gets here
      }
      // Only the PDA of its own id is a launch the program loads.
      if (!launchPda(launch.marketId, programId).equals(pubkey)) continue;
      // Graduated or cancelled: nothing more to do, ever.
      if (launch.status !== LAUNCH_FUNDING) continue;
      const id = k(pubkey);
      seen.add(id);
      const st = this.launches.get(id);
      if (BigInt(now) >= launch.fundingDeadline) {
        // Expiry is never written: the launch stays FUNDING on chain, so this branch runs every pass; count it once.
        if (st && !st.missed && st.waiting === null) {
          st.missed = true;
          this.counts.missed++;
          log.warn('launch expired before it was graduated: pledgers withdraw', {
            marketId: launch.marketId, launch: pubkey, fundingDeadline: launch.fundingDeadline, attempts: st.attempts,
          });
        }
        continue;
      }
      open.push({ address: pubkey, launch, st: st ?? this.track(id, launch) });
    }
    for (const id of [...this.launches.keys()]) if (!seen.has(id)) this.launches.delete(id);
    this.funding = open.length;
    this.eligible = 0;
    if (!open.length) {
      this.starved = false;
      return 0;
    }

    // The config, and each launch with its Market PDA from one read (one slot): a Market next to a launch the scan saw
    // funding is either someone's graduation since the scan or a direct MKT_CREATE, and the launch's status tells.
    const n = open.length;
    const [cfgAcc, ...read] = await chain.getAccounts([
      venue.config, ...open.map((o) => o.address), ...open.map((o) => marketPda(o.launch.marketId, programId)),
    ]);
    const cfg = this.readConfig(cfgAcc);
    const due: Open[] = [];
    open.forEach((o, i) => {
      if (this.finished(o, read[i], read[n + i], 'other', null)) return;
      const fresh: Open = { ...o, launch: decodeLaunch(read[i]!.data) };
      const why = this.blocker(fresh.launch, cfg, null, now);
      this.note(fresh, why);
      if (why) return;
      this.eligible++;
      if (!o.st.dryRunDone && now >= o.st.nextTryAt) due.push(fresh);
    });
    if (!due.length) {
      this.starved = false;
      return 0;
    }

    const lamports = await chain.getBalance(sender.payer);
    const low = lamports < GRADUATE_MIN_BALANCE;
    if (low && !this.starved) {
      log.warn(`launch graduation held: keeper balance below ${GRADUATE_MIN_BALANCE / LAMPORTS_PER_SOL} SOL`, {
        keeper: sender.payer, lamports, due: due.map((o) => o.launch.marketId),
      });
    }
    if (!low && this.starved) log.info('keeper balance enough again: graduating', { lamports });
    this.balance = { lamports, low };
    this.starved = low;
    if (low) return 0;

    let graduated = 0;
    for (const o of due) {
      if (this.stopped) break;
      if (await this.graduate(o)) graduated++;
    }
    return graduated;
  }

  private track(id: string, launch: LaunchAccount): LaunchState {
    const st: LaunchState = { marketId: launch.marketId, waiting: null, attempts: 0, nextTryAt: 0, missed: false, dryRunDone: false };
    this.launches.set(id, st);
    return st;
  }

  private readConfig(acc: AccountData | null | undefined): VenueConfigView {
    const { venue } = this.d;
    if (!acc || !acc.owner.equals(venue.programId)) throw new Error('VenueConfig not found');
    const cfg = venue.decodeConfig(acc.data);
    this.paused = (cfg.paused & PAUSE_CREATE) !== 0;
    return cfg;
  }

  /** Why `launch` is not sent now (null: send it). */
  private blocker(launch: LaunchAccount, cfg: VenueConfigView, market: AccountData | null | undefined, now: number): GraduateWait | null {
    const gate = canGraduate(launch, cfg, now);
    if (!gate.ok) return gate.reason;
    // The program creates the Market and refuses one with data (lamports alone do not block: create_pda tops up).
    if (has(market)) return 'market_exists';
    if (BigInt(now) >= launch.fundingDeadline - BigInt(GRADUATE_DEADLINE_MARGIN)) return 'deadline_near';
    return null;
  }

  /** Records why a launch waits; logs it once per change (still short of the threshold is routine: debug). */
  private note(o: Open, why: GraduateWait | null): void {
    if (o.st.waiting === why) return;
    o.st.waiting = why;
    if (!why) return;
    const fields = {
      marketId: o.launch.marketId, launch: o.address, why, pledged: o.launch.pledged, threshold: o.launch.threshold,
      fundingDeadline: o.launch.fundingDeadline,
    };
    if (why === 'below_threshold') this.d.log.debug('graduate waiting', fields);
    else this.d.log.info('graduate waiting', fields);
  }

  /** Reads the launch again, then sends `graduate_launch`; true when this send graduated it. */
  private async graduate(o: Open): Promise<boolean> {
    const { chain, venue, sender, log } = this.d;
    const { address, st } = o;
    const market = marketPda(st.marketId, venue.programId);
    const ctx = { marketId: st.marketId, launch: address, market };
    // The account state decides: someone may have graduated it since the pass read it.
    const [cfgAcc, launchAcc, marketAcc] = await chain.getAccounts([venue.config, address, market]);
    const now = this.clock.now();
    if (this.finished(o, launchAcc, marketAcc, 'other', null)) return false;
    const launch = decodeLaunch(launchAcc!.data);
    const why = this.blocker(launch, this.readConfig(cfgAcc), marketAcc, now);
    if (why) {
      this.note({ ...o, launch }, why);
      return false;
    }
    st.attempts++;
    const res = await sender.send({
      action: 'graduate',
      ix: graduateLaunchIx({ payer: sender.payer, marketId: launch.marketId, programId: venue.programId }),
      deadline: Number(launch.fundingDeadline),
      context: { ...ctx, pledged: launch.pledged, threshold: launch.threshold, fundingDeadline: launch.fundingDeadline },
    });
    if (res.ok && res.dryRun) {
      st.dryRunDone = true;
      return false;
    }
    if (res.ok) {
      this.counts.graduated++;
      this.lastGraduation = {
        marketId: launch.marketId.toString(), launch: k(address), market: k(market), at: this.clock.now(), signature: res.signature, by: 'keeper',
      };
      this.launches.delete(k(address));
      log.info('graduated', { ...ctx, signature: res.signature, pledged: launch.pledged });
      return true;
    }
    // Not landed. A refusal, or a transaction that ran and failed, is not what graduated it if it is graduated now;
    // an unconfirmed one may be.
    const by = res.stage === 'confirm' && res.code === null ? 'unknown' : 'other';
    let after: Array<AccountData | null> | null = null;
    try {
      after = await chain.getAccounts([address, market]);
    } catch {
      // Unknown: count it failed; the next pass reads it again.
    }
    if (after && this.finished(o, after[0], after[1], by, res)) return false;
    this.counts.failed++;
    const at = this.clock.now();
    this.lastError = { marketId: launch.marketId.toString(), at, stage: res.stage, error: res.error, code: res.code };
    st.nextTryAt = at + Math.min(this.d.everySec * 2 ** (st.attempts - 1), GRADUATE_BACKOFF_CAP);
    log.warn('graduate not done', { ...ctx, stage: res.stage, error: res.error, code: res.code, signature: res.signature, retryAt: st.nextTryAt });
    return false;
  }

  /**
   * True when nothing is left to send for this launch: it is graduated (by `by`), cancelled or gone (each logged once,
   * and the launch dropped), or its Market PDA holds an account (noted as `market_exists`).
   */
  private finished(
    o: Open, launchAcc: AccountData | null | undefined, marketAcc: AccountData | null | undefined, by: 'other' | 'unknown',
    res: Extract<SendResult, { ok: false }> | null,
  ): boolean {
    const { venue, log } = this.d;
    let launch: LaunchAccount | null = null;
    if (launchAcc && launchAcc.owner.equals(venue.programId)) {
      try {
        launch = decodeLaunch(launchAcc.data);
      } catch {
        launch = null;
      }
    }
    if (launch?.status === LAUNCH_FUNDING) {
      if (!has(marketAcc)) return false;
      this.note({ ...o, launch }, 'market_exists');
      return true;
    }
    const market = marketPda(o.st.marketId, venue.programId);
    const ctx = { marketId: o.st.marketId, launch: o.address, market, refused: res ? (res.code ?? res.error) : null };
    this.launches.delete(k(o.address));
    if (launch?.status === LAUNCH_GRADUATED) {
      this.lastGraduation = {
        marketId: o.st.marketId.toString(), launch: k(o.address), market: k(market), at: Number(launch.graduatedAt), signature: null, by,
      };
      if (by === 'other') {
        this.counts.lostRace++;
        log.info('graduate: someone else graduated it first', ctx);
      } else {
        log.info('graduate: not confirmed, but the launch is graduated (by this transaction or another)', ctx);
      }
      return true;
    }
    log.info(launch ? 'graduate: the launch was cancelled' : 'graduate: the launch account is gone', ctx);
    return true;
  }

  stop(): void {
    this.stopped = true;
  }

  health(): GraduateHealth {
    const warnings: string[] = [];
    if (this.starved) warnings.push(`launch graduation held: keeper balance below ${GRADUATE_MIN_BALANCE / LAMPORTS_PER_SOL} SOL`);
    if (this.lastRound && !this.lastRound.ok) warnings.push('last launch round failed');
    if (this.paused && this.funding > 0) warnings.push('market creation is paused on the venue (no graduations)');
    return {
      enabled: true,
      everySec: this.d.everySec,
      lastRound: this.lastRound,
      funding: this.funding,
      eligible: this.eligible,
      paused: this.paused,
      balance: this.balance,
      lastGraduation: this.lastGraduation,
      lastError: this.lastError,
      counts: { ...this.counts },
      warnings,
    };
  }
}

/** The crank main.ts runs, or null when KEEPER_GRADUATE=0. */
export function createGraduator(cfg: { enabled: boolean; everySec: number }, deps: Omit<GraduatorDeps, 'everySec'>): Graduator | null {
  return cfg.enabled ? new Graduator({ ...deps, everySec: cfg.everySec }) : null;
}

/** The keeper's /health with the crank's section (`launches`); its warnings join the keeper's and decide `ok`. */
export function withGraduation<H extends Pick<Health, 'ok' | 'warnings'>>(
  h: H,
  g: GraduateHealth | null,
): H & { launches: GraduateHealth | { enabled: false } } {
  if (!g) return { ...h, launches: { enabled: false } };
  return { ...h, ok: h.ok && g.warnings.length === 0, warnings: [...h.warnings, ...g.warnings], launches: g };
}
