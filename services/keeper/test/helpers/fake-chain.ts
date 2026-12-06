// A fake chain for the scheduler tests: in-memory accounts (encoded with the venue IDL's coder, so the keeper's real
// decoders run), subscriptions the test fires by hand, and a Sender that applies the four turbo instructions and
// `graduate_launch` with the program's rules (solana/programs/veiled_venue/src/turbo/instructions.rs,
// launch/instructions.rs), so "another keeper acted first" and on-chain refusals behave as on devnet. Price accounts
// are read by owner, as the program does: Pyth PriceUpdateV2 or Chainlink Transmissions. No network.
import anchor from '@anchor-lang/core';
import { Keypair, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import type { AccountData, Chain } from '../../src/chain.js';
import { CHAINLINK_STORE, chainlinkPriceUpdate } from '../../src/chainlink.js';
import { PYTH_RECEIVER, type PriceUpdate, decodePriceUpdate, moveRailOk, priceRailsOk } from '../../src/pyth.js';
import type { Action, SendRequest, SendResult, Sender } from '../../src/sender.js';
import {
  LAUNCH_FUNDING, LAUNCH_GRADUATED, type LaunchAccount, PAUSE_CREATE, TURBO_ACTIVE, TURBO_CANCELLED, TURBO_DOWN, TURBO_RESOLVED,
  TURBO_UP, assetIdFromHash, decodeLaunch, launchPda, marketPda, roundId,
} from '../../src/sdk.js';
import { CLAIM_TIMEOUT, PAUSE_TURBO, type TurboRoundView, type Venue, outstanding } from '../../src/venue.js';
import { type TransmissionSpec, encodeTransmissions } from './chainlink.js';
import { type PriceSpec, encodePriceUpdate } from './pyth.js';

const { BN } = anchor as unknown as { BN: new (v: string | number) => unknown };
const bn = (v: bigint | number) => new BN(v.toString());

export class FakeClock {
  constructor(public t: number) {}
  now(): number {
    return this.t;
  }
  set(t: number): void {
    this.t = t;
  }
  advance(s: number): void {
    this.t += s;
  }
}

/** A program error, as the simulation would report it. */
class ProgramError extends Error {}

const u64le = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const sym16 = (s: string) => {
  const b = new Array<number>(16).fill(0);
  Buffer.from(s, 'latin1').forEach((x, i) => (b[i] = x));
  return b;
};
const arr = (hexOrBytes: string | Uint8Array, len = 32) => {
  const b = typeof hexOrBytes === 'string' ? Buffer.from(hexOrBytes, 'hex') : Buffer.from(hexOrBytes);
  if (b.length !== len) throw new Error(`expected ${len} bytes`);
  return [...b];
};

export interface SentTx {
  action: Action;
  name: string;
  args: Record<string, unknown>;
  ix: TransactionInstruction;
  at: number;
  result: SendResult;
}

export class FakeChain implements Chain, Sender {
  readonly accounts = new Map<string, AccountData>();
  readonly subs = new Map<string, Set<(a: AccountData) => void>>();
  readonly sent: SentTx[] = [];
  /** Failures to return from the next sends, in order (before the program runs); `code` as a confirmed on-chain error. */
  readonly failNext: Array<{ stage: 'simulate' | 'send' | 'confirm'; error: string; code?: string }> = [];
  /** Runs just before each send is applied: another keeper acting in between. */
  beforeSend: ((req: SendRequest, name: string) => Promise<void> | void) | null = null;
  dryRun = false;
  balance = 2_000_000_000;
  reads = 0;
  readonly admin = Keypair.generate().publicKey;
  readonly vault = Keypair.generate().publicKey;
  readonly payer: PublicKey;

  constructor(
    readonly venue: Venue,
    readonly clock: FakeClock,
    payer: PublicKey = Keypair.generate().publicKey,
  ) {
    this.payer = payer;
  }

  // ------------------------------------------------------------------ Chain

  async getAccounts(keys: PublicKey[]): Promise<(AccountData | null)[]> {
    this.reads++;
    return keys.map((key) => {
      const a = this.accounts.get(key.toBase58());
      return a ? { owner: a.owner, data: Uint8Array.from(a.data), lamports: a.lamports } : null;
    });
  }

  async getProgramAccounts(programId: PublicKey, discriminator: Uint8Array, dataSize: number) {
    this.reads++;
    const out: Array<{ pubkey: PublicKey; account: AccountData }> = [];
    for (const [id, a] of this.accounts) {
      if (!a.owner.equals(programId) || a.data.length !== dataSize) continue;
      if (!discriminator.every((b, i) => a.data[i] === b)) continue;
      out.push({ pubkey: new PublicKey(id), account: { owner: a.owner, data: Uint8Array.from(a.data), lamports: a.lamports } });
    }
    return out;
  }

  async getBalance(): Promise<number> {
    return this.balance;
  }

  subscribe(key: PublicKey, onChange: (a: AccountData) => void): () => void {
    const id = key.toBase58();
    const set = this.subs.get(id) ?? new Set();
    set.add(onChange);
    this.subs.set(id, set);
    return () => {
      set.delete(onChange);
      if (!set.size) this.subs.delete(id);
    };
  }

  /** Delivers the account's current state to its subscribers (an onAccountChange notification). */
  emit(key: PublicKey | string): void {
    const id = typeof key === 'string' ? key : key.toBase58();
    const a = this.accounts.get(id);
    if (!a) return;
    for (const cb of this.subs.get(id) ?? []) cb({ owner: a.owner, data: Uint8Array.from(a.data), lamports: a.lamports });
  }

  // ------------------------------------------------------------------ state setup

  async putConfig(paused = 0): Promise<void> {
    const types = (this.venue.idl.types ?? []) as Array<{ name: string; type: { fields?: Array<{ name: string }> } }>;
    const pending = Object.fromEntries((types.find((t) => t.name === 'TimelockedUpdate')?.type.fields ?? []).map((f) => [f.name, null]));
    // Sized from the IDL, so the fixture follows VenueConfig as later stages carve fields out of `reserved`.
    const cfgFields = (types.find((t) => t.name === 'VenueConfig')?.type.fields ?? []) as Array<{ name: string; type: unknown }>;
    const reservedLen = (cfgFields.find((f) => f.name === 'reserved')?.type as { array?: [unknown, number] } | undefined)?.array?.[1] ?? 0;
    const later = Object.fromEntries(cfgFields.filter((f) => f.name === 'bond_floor_bps').map((f) => [f.name, 0]));
    const k = () => Keypair.generate().publicKey;
    const data = await this.venue.coder.accounts.encode('VenueConfig', {
      ...later,
      version: 1, cluster: 1, bump: 255, vault_bump: 255,
      admin: this.admin, pending_admin: PublicKey.default, guardian: k(), caller_authority: k(), usdc_mint: k(),
      vault: this.vault, trading_closer: k(),
      protocol_fee_bps: 50, creator_fee_bps: 50, lp_fee_bps: 100, min_trade: bn(100_000), min_liquidity: bn(10_000_000),
      max_buy_bps: 2_000, paused, vote_window: bn(1_800), dispute_window: bn(1_800), disputed_timeout: bn(86_400),
      vote_bond: bn(1_000_000), min_voters: 3, dispute_bond_multiplier: 3, committee_quorum: 2, resolver_reward_bps: 5_000,
      winner_claim_priority: bn(0), pending_eta: bn(0), pending, reserved: new Array(reservedLen).fill(0),
    });
    this.accounts.set(this.venue.config.toBase58(), { owner: this.venue.programId, data: Uint8Array.from(data), lamports: 1 });
  }

  async putFeed(f: { symbol: string; priceAccount: string; feedId: string; duration?: number; closeWindow?: number; enabled?: boolean }): Promise<PublicKey> {
    const address = this.venue.feedAddress(f.symbol);
    const data = await this.venue.coder.accounts.encode('TurboFeed', {
      bump: 254, symbol_len: f.symbol.length, symbol: sym16(f.symbol), price_account: new PublicKey(f.priceAccount),
      feed_id: arr(f.feedId), duration: bn(f.duration ?? 300), close_window: bn(f.closeWindow ?? 60), enabled: f.enabled ?? true,
      reserved: new Array(32).fill(0),
    });
    this.accounts.set(address.toBase58(), { owner: this.venue.programId, data: Uint8Array.from(data), lamports: 1 });
    return address;
  }

  setPrice(account: string, spec: PriceSpec, owner = PYTH_RECEIVER): void {
    this.accounts.set(account, { owner: new PublicKey(owner), data: encodePriceUpdate(spec), lamports: 1 });
  }

  /** A Chainlink Transmissions account (owned by the store program unless `owner` says otherwise). */
  setChainlinkPrice(account: string, spec: TransmissionSpec, owner = CHAINLINK_STORE): void {
    this.accounts.set(account, { owner: new PublicKey(owner), data: encodeTransmissions(spec), lamports: 1 });
  }

  /** A round in any state, as `open_round` (and later steps) would have written it. */
  async putRound(p: Partial<TurboRoundView> & { symbol: string; openTs: number; priceAccount: PublicKey; feedId: string }): Promise<PublicKey> {
    const rid = roundId(p.symbol, BigInt(p.openTs));
    const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from('round'), rid], this.venue.programId);
    const closeTs = p.closeTs ?? p.openTs + 300;
    const view: TurboRoundView = {
      address, assetId: assetIdFromHash(rid), roundId: rid, status: TURBO_ACTIVE, winner: 0, opener: this.payer,
      closeWindow: 60, baselinePrice: 7_220_847_169n, baselineConf: 4_538_331n, baselineExpo: -8, baselinePublishTime: p.openTs - 5,
      closeTs, bettingDeadline: closeTs - Math.floor((closeTs - p.openTs) / 5), poolUp: 0n, poolDown: 0n, feePot: 0n, betsUp: 0,
      betsDown: 0, closePrice: 0n, closePublishTime: 0, payoutPool: 0n, winningStake: 0n, claimedUp: 0n, claimedDown: 0n,
      paidOut: 0n, settledAt: 0, ...p,
    };
    await this.writeRound(view, bump);
    return address;
  }

  async writeRound(r: TurboRoundView, bump?: number): Promise<void> {
    const b = bump ?? PublicKey.findProgramAddressSync([Buffer.from('round'), r.roundId], this.venue.programId)[1];
    const data = await this.venue.coder.accounts.encode('TurboRound', {
      asset_id: bn(r.assetId), round_id: arr(r.roundId), bump: b, status: r.status, winner: r.winner,
      symbol_len: r.symbol.length, symbol: sym16(r.symbol), opener: r.opener, price_account: r.priceAccount, feed_id: arr(r.feedId),
      close_window: bn(r.closeWindow), baseline_price: bn(r.baselinePrice), baseline_conf: bn(r.baselineConf),
      baseline_expo: r.baselineExpo, baseline_publish_time: bn(r.baselinePublishTime), open_ts: bn(r.openTs), close_ts: bn(r.closeTs),
      betting_deadline: bn(r.bettingDeadline), pool_up: bn(r.poolUp), pool_down: bn(r.poolDown), fee_pot: bn(r.feePot),
      bets_up: r.betsUp, bets_down: r.betsDown, close_price: bn(r.closePrice), close_conf: bn(0),
      close_publish_time: bn(r.closePublishTime), payout_pool: bn(r.payoutPool), winning_stake: bn(r.winningStake),
      claimed_up: bn(r.claimedUp), claimed_down: bn(r.claimedDown), paid_out: bn(r.paidOut), settled_at: bn(r.settledAt),
      reserved: new Array(16).fill(0),
    });
    this.accounts.set(r.address.toBase58(), { owner: this.venue.programId, data: Uint8Array.from(data), lamports: 1_215_400 });
  }

  round(address: PublicKey): TurboRoundView | null {
    const a = this.accounts.get(address.toBase58());
    return a ? this.venue.decodeRound(address, a.data) : null;
  }

  /** A Launch as `propose_launch` and the pledges would have left it (funding, threshold met 60/40, an hour left). */
  async putLaunch(p: Partial<LaunchAccount> & { marketId: bigint }): Promise<PublicKey> {
    const now = BigInt(this.clock.now());
    const [address, bump] = PublicKey.findProgramAddressSync([Buffer.from('launch'), u64le(p.marketId)], this.venue.programId);
    await this.writeLaunch(address, {
      bump, status: LAUNCH_FUNDING, metadataHash: new Uint8Array(32).fill(7), closeTs: now + 86_400n, resolutionDeadline: now + 172_800n,
      fundingDeadline: now + 3_600n, threshold: 100_000_000n, pledged: [60_000_000n, 40_000_000n], pledgeCount: 2,
      proposer: this.admin, createdAt: now - 600n, graduatedAt: 0n, launchFee: 0n, ...p,
    });
    return address;
  }

  async writeLaunch(address: PublicKey, l: LaunchAccount): Promise<void> {
    const data = await this.venue.coder.accounts.encode('Launch', {
      market_id: bn(l.marketId), bump: l.bump, status: l.status, metadata_hash: [...l.metadataHash], close_ts: bn(l.closeTs),
      resolution_deadline: bn(l.resolutionDeadline), funding_deadline: bn(l.fundingDeadline), threshold: bn(l.threshold),
      pledged: l.pledged.map(bn), pledge_count: l.pledgeCount, proposer: l.proposer, created_at: bn(l.createdAt),
      graduated_at: bn(l.graduatedAt), launch_fee: bn(l.launchFee), reserved: new Array(32).fill(0),
    });
    this.accounts.set(address.toBase58(), { owner: this.venue.programId, data: Uint8Array.from(data), lamports: 2_212_320 });
  }

  launch(address: PublicKey): LaunchAccount | null {
    const a = this.accounts.get(address.toBase58());
    return a ? decodeLaunch(a.data) : null;
  }

  /** A Market at the id's PDA (472 B, the Market discriminator): only its existence matters to the keeper. */
  putMarket(marketId: bigint): PublicKey {
    const address = marketPda(marketId, this.venue.programId);
    const data = new Uint8Array(472);
    data.set(this.venue.coder.accounts.accountDiscriminator('Market'));
    this.accounts.set(address.toBase58(), { owner: this.venue.programId, data, lamports: 4_176_000 });
    return address;
  }

  /** Sends of one instruction. */
  sentOf(name: string): SentTx[] {
    return this.sent.filter((s) => s.name === name);
  }

  // ------------------------------------------------------------------ Sender (the program's rules)

  /**
   * One transaction: `prefix` then `ix`, all applied or none (a failing instruction rolls the accounts back). Each
   * instruction is recorded in `sent`, all with the transaction's one result object.
   */
  async send(req: SendRequest): Promise<SendResult> {
    const ixs = [...(req.prefix ?? []), req.ix];
    const decoded = ixs.map((ix) => {
      const d = this.venue.coder.instruction.decode(Buffer.from(ix.data));
      if (!d) throw new Error('undecodable instruction');
      return { ix, name: d.name, args: d.data as Record<string, unknown> };
    });
    const record = (result: SendResult) => {
      for (const d of decoded) this.sent.push({ action: req.action, name: d.name, args: d.args, ix: d.ix, at: this.clock.now(), result });
      return result;
    };
    const signature = `sig-${this.sent.length + 1}`;
    if (this.beforeSend) await this.beforeSend(req, decoded[decoded.length - 1]!.name);
    const fail = this.failNext.shift();
    if (fail) return record({ ok: false, stage: fail.stage, error: fail.error, code: fail.code ?? null, signature: fail.code ? signature : null });
    if (this.dryRun) return record({ ok: true, dryRun: true, computeUnitLimit: 25_000, simulationError: null });
    const before = new Map(this.accounts);
    try {
      for (const d of decoded) await this.apply(d.name, d.args, d.ix, d.ix.keys[0]!.pubkey);
    } catch (e) {
      this.accounts.clear();
      for (const [key, acc] of before) this.accounts.set(key, acc);
      if (e instanceof ProgramError) return record({ ok: false, stage: 'simulate', error: e.message, code: e.message, signature: null });
      throw e;
    }
    return record({ ok: true, dryRun: false, signature, computeUnitLimit: 25_000 });
  }

  /** Applies an instruction as signer `by` (another keeper uses this directly). */
  async apply(name: string, args: Record<string, unknown>, ix: TransactionInstruction, by: PublicKey): Promise<void> {
    const now = this.clock.now();
    const no = (code: string): never => {
      throw new ProgramError(code);
    };
    const keyAt = (i: number) => ix.keys[i]!.pubkey;
    const cfgAcc = this.accounts.get(this.venue.config.toBase58());
    const cfg = cfgAcc ? this.venue.decodeConfig(cfgAcc.data) : no('AccountNotInitialized');
    if (name === 'graduate_launch') {
      // payer, config, launch, market, system_program
      if (cfg.paused & PAUSE_CREATE) no('Paused');
      const l = this.launch(keyAt(2)) ?? no('AccountNotInitialized');
      if (!keyAt(2).equals(launchPda(l.marketId, this.venue.programId))) no('ConstraintSeeds');
      if (l.status !== LAUNCH_FUNDING) no('LaunchNotFunding');
      if (!(BigInt(now) < l.fundingDeadline)) no('LaunchExpired');
      const total = l.pledged[0] + l.pledged[1];
      if (total < l.threshold) no('LaunchBelowThreshold');
      if (l.pledged.some((s) => s * 10_000n < total * 500n)) no('LaunchSideTooSmall');
      if (!keyAt(3).equals(marketPda(l.marketId, this.venue.programId))) no('BadMarketId');
      if (this.accounts.get(keyAt(3).toBase58())?.data.length) no('MarketExists');
      this.putMarket(l.marketId);
      const fee = (l.pledged[0] * 500n) / 10_000n + (l.pledged[1] * 500n) / 10_000n;
      await this.writeLaunch(keyAt(2), { ...l, status: LAUNCH_GRADUATED, graduatedAt: BigInt(now), launchFee: fee });
      return;
    }
    if (name === 'open_round') {
      const symbol = String(args.symbol);
      const openTs = Number(String(args.open_ts));
      if (cfg.paused & PAUSE_TURBO) no('Paused');
      const feedAcc = this.accounts.get(keyAt(2).toBase58()) ?? no('AccountNotInitialized');
      const feed = this.venue.decodeFeed(keyAt(2), feedAcc.data);
      if (!feed.enabled) no('TurboFeedDisabled');
      if (feed.symbol !== symbol) no('TurboBadSymbol');
      if (openTs <= 0 || openTs % feed.duration !== 0 || Math.abs(now - openTs) > 60) no('TurboBadOpenTime');
      if (!keyAt(3).equals(feed.priceAccount)) no('TurboBadPriceAccount');
      const u = this.readPrice(keyAt(3), no);
      if (u.feedId !== feed.feedId) no('TurboWrongFeedId');
      if (u.verification.level !== 'full') no('TurboPartialPrice');
      if (now - u.publishTime > 60) no('TurboStalePrice');
      if (!priceRailsOk(u)) no('TurboBadPrice');
      const roundKey = this.venue.roundAddress(symbol, openTs);
      if (!keyAt(4).equals(roundKey)) no('TurboRoundMismatch');
      const existing = this.accounts.get(roundKey.toBase58());
      if (existing && existing.owner.equals(this.venue.programId) && existing.data.length) no('TurboRoundExists');
      await this.putRound({
        symbol, openTs, priceAccount: feed.priceAccount, feedId: feed.feedId, opener: by, closeWindow: feed.closeWindow,
        closeTs: openTs + feed.duration, baselinePrice: u.price, baselineConf: u.conf, baselineExpo: u.exponent,
        baselinePublishTime: u.publishTime,
      });
      return;
    }
    const roundKey = keyAt(name === 'cancel_round' ? 2 : 0);
    const r = this.round(roundKey) ?? no('AccountNotInitialized');
    const windowEnd = r.closeTs + r.closeWindow;
    if (name === 'settle_round') {
      if (r.status !== TURBO_ACTIVE) no('TurboRoundNotActive');
      if (now < r.closeTs) no('TurboRoundNotEnded');
      if (now > windowEnd) no('TurboWindowClosed');
      if (!keyAt(1).equals(r.priceAccount)) no('TurboBadPriceAccount');
      const u = this.readPrice(keyAt(1), no);
      if (u.feedId !== r.feedId) no('TurboWrongFeedId');
      if (u.verification.level !== 'full') no('TurboPartialPrice');
      if (u.publishTime < r.closeTs) no('TurboPriceTooEarly');
      if (u.publishTime > windowEnd) no('TurboPriceTooLate');
      if (!priceRailsOk(u)) no('TurboBadPrice');
      if (u.exponent !== r.baselineExpo) no('TurboExpoMismatch');
      if (!moveRailOk(r.baselinePrice, u.price)) no('TurboPriceMove');
      const winner = u.price > r.baselinePrice ? TURBO_UP : TURBO_DOWN;
      const winning = winner === TURBO_UP ? r.poolUp : r.poolDown;
      await this.writeRound({
        ...r, closePrice: u.price, closePublishTime: u.publishTime, winner, payoutPool: r.poolUp + r.poolDown,
        winningStake: winning, status: winning > 0n ? TURBO_RESOLVED : TURBO_CANCELLED, settledAt: now,
      });
      return;
    }
    if (name === 'cancel_round') {
      if (r.status !== TURBO_ACTIVE) no('TurboRoundNotActive');
      if (!by.equals(cfg.admin) && !(now > windowEnd)) no('TurboWindowOpen');
      await this.writeRound({ ...r, status: TURBO_CANCELLED, winner: 0, payoutPool: r.poolUp + r.poolDown, winningStake: 0n, settledAt: now });
      return;
    }
    if (name === 'close_round') {
      if (r.status === TURBO_ACTIVE) no('TurboNotSettled');
      if (!(now > r.closeTs)) no('TurboRoundNotEnded');
      if (!keyAt(1).equals(r.opener)) no('TurboRoundMismatch');
      if (!keyAt(3).equals(cfg.vault)) no('BadVault');
      if (!(outstanding(r) === 0n || now >= r.settledAt + CLAIM_TIMEOUT)) no('TurboClaimsOutstanding');
      this.accounts.delete(roundKey.toBase58());
      return;
    }
    throw new Error(`the fake chain does not run ${name}`);
  }

  /** The program's oracle read: the owner picks the decoder (a Chainlink feed id is the account's own bytes). */
  private readPrice(address: PublicKey, no: (code: string) => never): PriceUpdate {
    const pa = this.accounts.get(address.toBase58()) ?? no('TurboBadPriceAccount');
    const owner = pa.owner.toBase58();
    if (owner === PYTH_RECEIVER) return decodePriceUpdate(pa.data);
    if (owner === CHAINLINK_STORE) return chainlinkPriceUpdate(address, pa.data);
    return no('TurboBadPriceAccount');
  }
}
