// Everything the service knows about the `veiled` program, driven by its IDL: PDAs (§5.1), account decoding,
// transact instruction decoding (nullifiers, the indexer's cross-check) and building (§5.3). Events are decoded by
// the SDK's program.eventsFromTransaction (indexer/parse.ts), not here.
//
// The IDL is B's, compiled into the service from the SDK (packages/sdk/src/program/idl.ts, generated from
// solana/idl/veiled.json), so the bundle never depends on a path at run time; VEILED_IDL_PATH overrides it (a newer
// `anchor build`). Account names are matched with aliases; an IDL account the relayer cannot fill is a build-time
// error (tested), never a silently wrong instruction.
import { existsSync, readFileSync } from 'node:fs';
import { BorshCoder, type Idl } from '@anchor-lang/core';
import { PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, TransactionInstruction } from '@solana/web3.js';
import { PM_AMM_PROGRAM_ID, TOKEN_PROGRAM_ID, VEILED_IDL } from '../sdk.js';
import { hex } from '../util/bytes.js';

type Named = { name: string; data: Record<string, unknown> };
export const ACTION = { DEPOSIT: 0, BUY: 1, SELL: 2, REDEEM: 3, WITHDRAW: 4 } as const;
export const ACTION_NAMES: Record<number, 'buy' | 'sell' | 'redeem' | 'withdraw'> = { 1: 'buy', 2: 'sell', 3: 'redeem', 4: 'withdraw' };

const enc = (s: string) => new TextEncoder().encode(s);
const ZERO32 = '0'.repeat(64);
const DEFAULT_PUBKEY = PublicKey.default.toBase58();

/** Seed of the PDA that signs `emit_cpi!` self-CPIs (Anchor `#[event_cpi]`). */
export const EVENT_AUTHORITY_SEED = '__event_authority';

/** §12 I-07: `valid_until ≤ now + MAX_VALID_FOR`. */
export const MAX_VALID_FOR = 3_600;
/** §12 F-01: `Config.max_fee ≤ MAX_FEE_CEILING` (1 USDC); the cap when the program predates `max_fee`. */
export const MAX_FEE_CEILING = 1_000_000n;
/** Leaves per tree (depth 20). */
export const TREE_CAPACITY = 2 ** 20;

export interface VeiledConfig {
  admin: string;
  guardian: string | null;
  screeningSigner: string | null;
  usdcMint: string;
  pmammProgram: string | null;
  daoUsdc: string | null;
  /** §12 F-02: the tree new leaves go to (0 for a single-tree program). */
  activeTree: number;
  authority: string | null;
  poolUsdc: string;
  treasuryUsdc: string | null;
  minFee: bigint;
  /** §12 F-01: the program refuses fee > max_fee (null on a program without it: MAX_FEE_CEILING applies). */
  maxFee: bigint | null;
  /** §12 F-05: a BUY swaps at most max_buy_bps × market liquidity / 10_000 (null: no cap). */
  maxBuyBps: number | null;
  minDeposit: bigint | null;
  maxDeposit: bigint | null;
  walletCap24h: bigint | null;
  tvlCap: bigint | null;
  tvl: bigint | null;
  depositsPaused: boolean;
  /** Longest attestation validity the program accepts (expires_at - now), seconds. */
  attestationMaxTtl: number | null;
  cluster: number | null;
  version: number | null;
  /** §12 F-04: the timelocked change `propose_config` left in Config.pending (null when `pending_eta` is 0). */
  pending: VeiledPendingChange | null;
}

/** Config.pending: each value is the new one, null when it does not change (`None`). */
export interface VeiledPendingChange {
  eta: number;
  screeningSigner: string | null;
  attestationMaxTtl: number | null;
  minFee: bigint | null;
  maxFee: bigint | null;
}

export interface MarketRecordInfo {
  market: string;
  marketId: bigint;
  yesMint: string | null;
  noMint: string | null;
  poolYes: string;
  poolNo: string;
  curated: boolean;
  listed: boolean;
  settled: boolean;
  winningSide: number;
}

export interface TreeInfo {
  id: number;
  nextIndex: number;
  /** Leaves the tree holds (2^depth). */
  capacity: number;
  /** Non-zero roots in the ring, newest first. */
  roots: string[];
}

/** Reads a decoded IDL field whatever casing the coder used. */
function pick(o: Record<string, unknown>, ...names: string[]): unknown {
  for (const n of names) {
    if (n in o) return o[n];
    const camel = n.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
    if (camel in o) return o[camel];
  }
  return undefined;
}

const asKey = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (v instanceof PublicKey) return v.toBase58();
  if (typeof v === 'object' && v && 'toBase58' in v) return (v as PublicKey).toBase58();
  return String(v);
};
const asBig = (v: unknown): bigint => (v === undefined || v === null ? 0n : BigInt(String(v)));
const asNum = (v: unknown): number => Number(asBig(v));
const asHex = (v: unknown): string => (v ? hex(Uint8Array.from(v as ArrayLike<number>)) : '');
const keyOrNull = (v: unknown) => {
  const k = asKey(v);
  return k === DEFAULT_PUBKEY ? null : k;
};
/** Config.pending as decoded (an `Option` is null when `None`); nothing is pending while `pending_eta` is 0. */
function pendingOf(eta: number | null, raw: unknown): VeiledPendingChange | null {
  if (!eta || !raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const opt = <T,>(v: unknown, f: (x: unknown) => T): T | null => (v === undefined || v === null ? null : f(v));
  return {
    eta,
    screeningSigner: opt(pick(p, 'screening_signer'), asKey),
    attestationMaxTtl: opt(pick(p, 'attestation_max_ttl'), asNum),
    minFee: opt(pick(p, 'min_fee'), asBig),
    maxFee: opt(pick(p, 'max_fee'), asBig),
  };
}

/** Account-name aliases for building instructions from an IDL we did not write. */
const ALIASES: Record<string, string[]> = {
  relayer: ['relayer', 'payer', 'fee_payer'],
  authority: ['authority', 'pool_authority'],
  fee_recipient: ['fee_recipient', 'relayer_usdc', 'fee_account', 'relayer_fee_account'],
  collateral_mint: ['collateral_mint', 'usdc_mint'],
  market_vault: ['market_vault', 'vault'],
  record: ['record', 'market_record'],
  pm_amm_program: ['pm_amm_program', 'pmamm_program'],
  instructions_sysvar: ['instructions_sysvar', 'instructions', 'ix_sysvar'],
  recipient_usdc: ['recipient_usdc', 'recipient_token', 'recipient_token_account'],
  nullifier1: ['nullifier1', 'nf1', 'nullifier_1'],
  nullifier2: ['nullifier2', 'nf2', 'nullifier_2'],
  // §12 F-02 tree rollover: `tree` is the active (insert) tree, `input_tree` the one the proof's root is from.
  tree: ['tree', 'active_tree', 'insert_tree', 'current_tree'],
  input_tree: ['input_tree', 'spend_tree', 'source_tree', 'root_tree'],
  next_tree: ['next_tree', 'new_tree'],
};

export class MissingAccountError extends Error {}

export class VeiledProgram {
  readonly coder: BorshCoder;
  readonly idlSource: 'file' | 'sdk';

  constructor(
    readonly programId: PublicKey,
    readonly idl: Idl,
    source: 'file' | 'sdk' = 'sdk',
  ) {
    this.coder = new BorshCoder({ ...idl, address: programId.toBase58() } as Idl);
    this.idlSource = source;
  }

  /** B's IDL from the SDK, or the file at `idlPath` (VEILED_IDL_PATH) when given. */
  static load(programId: string, idlPath?: string): VeiledProgram {
    if (!idlPath) return new VeiledProgram(new PublicKey(programId), VEILED_IDL as unknown as Idl, 'sdk');
    if (!existsSync(idlPath)) throw new Error(`VEILED_IDL_PATH not found: ${idlPath}`);
    return new VeiledProgram(new PublicKey(programId), JSON.parse(readFileSync(idlPath, 'utf8')) as Idl, 'file');
  }

  // ---- PDAs (§5.1) ----

  private pda(...seeds: Uint8Array[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }
  get configPda() {
    return this.pda(enc('config'));
  }
  /** True for a program with tree rollover (§12 F-02): Config has `active_tree`, trees are ["tree", id u32 LE]. */
  get multiTree(): boolean {
    return this.typeFields('Config').some((f) => f.name === 'active_tree');
  }
  /** Tree `id`: ["tree", id u32 LE]; ["tree"] on a single-tree program (id 0 only). */
  treeAddress(id: number): PublicKey {
    if (!this.multiTree) {
      if (id !== 0) throw new RangeError('this program has a single tree (id 0)');
      return this.pda(enc('tree'));
    }
    const le = new Uint8Array(4);
    new DataView(le.buffer).setUint32(0, id, true);
    return this.pda(enc('tree'), le);
  }
  get treePda() {
    return this.treeAddress(0);
  }
  /** The tree inserts go to: always derived (["tree", Config.active_tree]); Config no longer stores a tree key. */
  activeTreeAddress(cfg: VeiledConfig): PublicKey {
    return this.treeAddress(this.multiTree ? cfg.activeTree : 0);
  }
  get authorityPda() {
    return this.pda(enc('authority'));
  }
  get poolUsdcPda() {
    return this.pda(enc('usdc'));
  }
  get treasuryUsdcPda() {
    return this.pda(enc('treasury'));
  }
  /** Signer of `emit_cpi!` self-CPIs: an inner instruction to us whose first account is this PDA is our event. */
  get eventAuthorityPda() {
    return this.pda(enc(EVENT_AUTHORITY_SEED));
  }
  marketRecordPda(market: PublicKey) {
    return this.pda(enc('mkt'), market.toBytes());
  }
  poolPositionPda(market: PublicKey, side: 1 | 2) {
    return this.pda(enc('pos'), market.toBytes(), Uint8Array.of(side));
  }
  nullifierPda(nf: Uint8Array) {
    return this.pda(enc('nf'), nf);
  }
  depositorPda(wallet: PublicKey) {
    return this.pda(enc('dep'), wallet.toBytes());
  }

  // ---- accounts ----

  private decodeAccount(name: string, data: Buffer): Record<string, unknown> {
    return this.coder.accounts.decode(name, data) as Record<string, unknown>;
  }

  decodeConfig(data: Buffer): VeiledConfig {
    const c = this.decodeAccount('Config', data);
    const big = (...n: string[]) => {
      const v = pick(c, ...n);
      return v === undefined ? null : asBig(v);
    };
    const num = (...n: string[]) => {
      const v = pick(c, ...n);
      return v === undefined ? null : asNum(v);
    };
    return {
      admin: asKey(pick(c, 'admin')) ?? DEFAULT_PUBKEY,
      guardian: keyOrNull(pick(c, 'guardian')),
      screeningSigner: keyOrNull(pick(c, 'screening_signer')),
      usdcMint: asKey(pick(c, 'usdc_mint')) ?? DEFAULT_PUBKEY,
      pmammProgram: keyOrNull(pick(c, 'pmamm_program', 'pm_amm_program')),
      daoUsdc: keyOrNull(pick(c, 'dao_usdc')),
      activeTree: num('active_tree') ?? 0,
      authority: keyOrNull(pick(c, 'authority', 'pool_authority')),
      poolUsdc: asKey(pick(c, 'pool_usdc')) ?? this.poolUsdcPda.toBase58(),
      treasuryUsdc: keyOrNull(pick(c, 'treasury_usdc')),
      minFee: big('min_fee') ?? 0n,
      maxFee: big('max_fee'),
      maxBuyBps: num('max_buy_bps'),
      minDeposit: big('min_deposit'),
      maxDeposit: big('max_deposit'),
      walletCap24h: big('wallet_cap_24h'),
      tvlCap: big('tvl_cap'),
      tvl: big('tvl'),
      depositsPaused: Boolean(pick(c, 'deposits_paused', 'paused')),
      attestationMaxTtl: num('attestation_max_ttl'),
      cluster: num('cluster'),
      version: num('version'),
      pending: pendingOf(num('pending_eta'), pick(c, 'pending')),
    };
  }

  decodeMarketRecord(data: Buffer): MarketRecordInfo {
    const r = this.decodeAccount('MarketRecord', data);
    return {
      market: asKey(pick(r, 'market')) ?? DEFAULT_PUBKEY,
      marketId: asBig(pick(r, 'market_id')),
      yesMint: keyOrNull(pick(r, 'yes_mint')),
      noMint: keyOrNull(pick(r, 'no_mint')),
      poolYes: asKey(pick(r, 'pool_yes')) ?? DEFAULT_PUBKEY,
      poolNo: asKey(pick(r, 'pool_no')) ?? DEFAULT_PUBKEY,
      curated: Boolean(pick(r, 'curated')),
      listed: pick(r, 'listed') === undefined ? true : Boolean(pick(r, 'listed')),
      settled: Boolean(pick(r, 'settled')),
      winningSide: asNum(pick(r, 'winning_side')),
    };
  }

  /** Decodes the zero-copy Tree (`id` when the account does not carry it); roots newest first, no empty slots. */
  decodeTree(data: Buffer, id = 0): TreeInfo {
    const t = this.decodeAccount('Tree', data);
    const ring = (pick(t, 'roots') as ArrayLike<number>[] | undefined) ?? [];
    const rootIndex = asNum(pick(t, 'root_index'));
    const roots: string[] = [];
    for (let k = 0; k < ring.length; k++) {
      const h = asHex(ring[(rootIndex - k + ring.length * 2) % ring.length]);
      if (h && h !== ZERO32) roots.push(h);
    }
    const depth = (pick(t, 'filled') as unknown[] | undefined)?.length;
    const own = pick(t, 'id', 'tree_id');
    return {
      id: own === undefined ? id : asNum(own),
      nextIndex: asNum(pick(t, 'next_index')),
      capacity: depth ? 2 ** depth : TREE_CAPACITY,
      roots,
    };
  }

  /** Fields of an IDL type (struct), [] when absent. */
  typeFields(name: string): { name: string; type: unknown }[] {
    const t = (this.idl.types ?? []).find((x) => x.name === name) as { type?: { kind?: string; fields?: { name: string; type: unknown }[] } } | undefined;
    return t?.type?.kind === 'struct' ? (t.type.fields ?? []) : [];
  }

  /** Account size (8-byte discriminator + data) of an IDL account type, laid out as `#[repr(C)]` (zero-copy). */
  accountSpace(name: string): number {
    return 8 + this.typeLayout({ defined: { name } }).size;
  }

  private typeLayout(t: unknown): { size: number; align: number } {
    const prim: Record<string, [number, number]> = {
      u8: [1, 1], i8: [1, 1], bool: [1, 1], u16: [2, 2], i16: [2, 2], u32: [4, 4], i32: [4, 4], f32: [4, 4],
      u64: [8, 8], i64: [8, 8], f64: [8, 8], u128: [16, 16], i128: [16, 16], pubkey: [32, 1], publicKey: [32, 1],
    };
    if (typeof t === 'string') {
      const p = prim[t];
      if (!p) throw new Error(`no fixed size for IDL type ${t}`);
      return { size: p[0], align: p[1] };
    }
    const o = t as { array?: [unknown, number]; defined?: { name: string } | string };
    if (o.array) {
      const e = this.typeLayout(o.array[0]);
      return { size: e.size * o.array[1], align: e.align };
    }
    if (o.defined) {
      const name = typeof o.defined === 'string' ? o.defined : o.defined.name;
      let size = 0;
      let align = 1;
      for (const f of this.typeFields(name)) {
        const l = this.typeLayout(f.type);
        size = Math.ceil(size / l.align) * l.align + l.size;
        align = Math.max(align, l.align);
      }
      return { size: Math.ceil(size / align) * align, align };
    }
    throw new Error(`no fixed size for IDL type ${JSON.stringify(t)}`);
  }

  /** An IDL instruction's accounts (flattened), or null when the program has no such instruction. */
  instructionAccounts(name: string): IdlAccountNode[] | null {
    const ix = this.idl.instructions.find((i) => i.name === name);
    return ix ? flattenAccounts(ix.accounts as IdlAccountNode[]) : null;
  }

  /** Length of `TransactArgs.proof` in the IDL: 128 (compressed points) or 256 (earlier builds). */
  get proofBytes(): number {
    const f = this.typeFields('TransactArgs').find((x) => x.name === 'proof');
    const arr = (f?.type as { array?: [unknown, number] } | undefined)?.array;
    return arr ? arr[1] : 128;
  }

  /** A numeric IDL constant (`#[constant]`), or null. */
  constant(name: string): number | null {
    const c = (this.idl.constants ?? []).find((x) => x.name === name);
    if (!c) return null;
    const v = Number(String(c.value).replace(/[_\s]/g, ''));
    return Number.isFinite(v) ? v : null;
  }

  accountDiscriminator(name: string): Uint8Array {
    const a = (this.idl.accounts ?? []).find((x) => x.name === name);
    if (!a) throw new Error(`IDL has no account ${name}`);
    return Uint8Array.from(a.discriminator);
  }

  // ---- instructions ----

  /** `transact(nf1, nf2, args)` → the two nullifiers (hex), or null for any other instruction. */
  decodeTransactNullifiers(data: Uint8Array): [string, string] | null {
    let ix: Named | null = null;
    try {
      ix = this.coder.instruction.decode(Buffer.from(data)) as Named | null;
    } catch {
      return null;
    }
    if (!ix || ix.name !== 'transact') return null;
    return [asHex(pick(ix.data, 'nf1', 'nullifier1')), asHex(pick(ix.data, 'nf2', 'nullifier2'))];
  }

  /**
   * Builds an instruction from the IDL: accounts in IDL order, filled by name (aliases allowed); optional accounts
   * not supplied use the program-id sentinel (Anchor's `None`). `null` asks for `None` explicitly, even where the IDL
   * pins an address (as B's builder does: an unused optional account costs no lookup index). Throws
   * MissingAccountError for a required one.
   */
  buildInstruction(name: string, accounts: Record<string, PublicKey | null | undefined>, args: Record<string, unknown>): TransactionInstruction {
    const ix = this.idl.instructions.find((i) => i.name === name);
    if (!ix) throw new Error(`IDL has no instruction ${name}`);
    // `#[event_cpi]` appends these two to every instruction that emits; nobody has to pass them.
    accounts = { event_authority: this.eventAuthorityPda, program: this.programId, ...accounts };
    const keys = flattenAccounts(ix.accounts as IdlAccountNode[]).map((a) => {
      const names = ALIASES[a.name] ?? Object.entries(ALIASES).find(([, v]) => v.includes(a.name))?.[1] ?? [a.name];
      const found = [a.name, ...names].map((n) => accounts[n]).find((k) => k !== undefined);
      if (found === null && !a.optional) throw new MissingAccountError(`${name}: account "${a.name}" is required`);
      const fixed = a.address && found !== null ? new PublicKey(a.address) : undefined;
      const pubkey = found ?? fixed ?? (a.optional ? this.programId : undefined);
      if (!pubkey) throw new MissingAccountError(`${name}: no address for account "${a.name}"`);
      const sentinel = !found && !fixed && !!a.optional;
      return { pubkey, isSigner: !!a.signer && !sentinel, isWritable: !!a.writable && !sentinel };
    });
    const data = this.coder.instruction.encode(name, args);
    return new TransactionInstruction({ programId: this.programId, keys, data });
  }

  /** Static addresses every transact uses (they go in the global lookup table). */
  globalAccounts(cfg: VeiledConfig, feeRecipient: PublicKey): PublicKey[] {
    const list = [
      this.configPda,
      this.activeTreeAddress(cfg),
      new PublicKey(cfg.authority ?? this.authorityPda),
      new PublicKey(cfg.poolUsdc),
      feeRecipient,
      new PublicKey(cfg.pmammProgram ?? PM_AMM_PROGRAM_ID),
      new PublicKey(cfg.usdcMint),
      ...(cfg.daoUsdc ? [new PublicKey(cfg.daoUsdc)] : []),
      new PublicKey(TOKEN_PROGRAM_ID),
      SystemProgram.programId,
      SYSVAR_INSTRUCTIONS_PUBKEY,
      this.eventAuthorityPda,
    ];
    return dedupe(list);
  }
}

export interface IdlAccountNode {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
  address?: string;
  pda?: unknown;
  accounts?: IdlAccountNode[];
}

function flattenAccounts(nodes: IdlAccountNode[]): IdlAccountNode[] {
  return nodes.flatMap((n) => (n.accounts ? flattenAccounts(n.accounts) : [n]));
}

export function dedupe(keys: PublicKey[]): PublicKey[] {
  const seen = new Set<string>();
  return keys.filter((k) => {
    const s = k.toBase58();
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  });
}
