// Everything the service knows about the `veiled` program, driven by its IDL: PDAs (§5.1), account decoding,
// event decoding (§5.4), transact instruction decoding (nullifiers) and building (§5.3).
//
// Integration point with workstream B: load B's IDL (VEILED_IDL_PATH) and nothing else changes here; the
// provisional IDL in provisional-idl.ts mirrors the contract until then. Account names are matched with aliases so
// B's naming (e.g. `pool_authority` vs `authority`) does not matter; an IDL account the relayer cannot fill is a
// build-time error (tested), never a silently wrong instruction.
import { existsSync, readFileSync } from 'node:fs';
import { BorshCoder, type Idl } from '@anchor-lang/core';
import { PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, TransactionInstruction } from '@solana/web3.js';
import { PM_AMM_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../sdk.js';
import { hex } from '../util/bytes.js';
import { PROVISIONAL_IDL } from './provisional-idl.js';

type Named = { name: string; data: Record<string, unknown> };
export const ACTION = { DEPOSIT: 0, BUY: 1, SELL: 2, REDEEM: 3, WITHDRAW: 4 } as const;
export const ACTION_NAMES: Record<number, 'buy' | 'sell' | 'redeem' | 'withdraw'> = { 1: 'buy', 2: 'sell', 3: 'redeem', 4: 'withdraw' };

const enc = (s: string) => new TextEncoder().encode(s);
const ZERO32 = '0'.repeat(64);
const DEFAULT_PUBKEY = PublicKey.default.toBase58();

/** Anchor `emit_cpi!` marker: sha256("anchor:event")[..8]. The self-CPI's data is TAG ‖ event discriminator ‖ borsh. */
export const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);
/** Seed of the PDA that signs `emit_cpi!` self-CPIs (Anchor `#[event_cpi]`). */
export const EVENT_AUTHORITY_SEED = '__event_authority';

export interface VeiledConfig {
  admin: string;
  guardian: string | null;
  screeningSigner: string | null;
  usdcMint: string;
  pmammProgram: string | null;
  daoUsdc: string | null;
  tree: string | null;
  authority: string | null;
  poolUsdc: string;
  treasuryUsdc: string | null;
  minFee: bigint;
  maxDeposit: bigint | null;
  walletCap24h: bigint | null;
  tvlCap: bigint | null;
  tvl: bigint | null;
  depositsPaused: boolean;
  /** Longest attestation validity the program accepts (expires_at - now), seconds. */
  attestationMaxTtl: number | null;
  cluster: number | null;
  version: number | null;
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
  nextIndex: number;
  /** Non-zero roots in the ring, newest first. */
  roots: string[];
}

export type DecodedEvent =
  | { name: 'Deposited'; index: number; commitment: string; amount: bigint; depositor: string; memo: string; root: string }
  | {
      name: 'Leaves';
      index: number;
      left: string;
      right: string;
      action: number;
      market: string | null;
      side: number;
      mintedAmount: bigint;
      root: string;
      memoA: string;
      memoB: string;
      /** The spent pair (ARCHITECTURE §12); null while the program's IDL does not carry it. */
      nf1: string | null;
      nf2: string | null;
    }
  | { name: 'Withdrawn'; recipient: string; amount: bigint; fee: bigint; nf1: string | null; nf2: string | null }
  | { name: 'Settled'; market: string; winningSide: number; amount: bigint }
  | { name: 'MarketRegistered'; market: string; marketId: bigint; curated: boolean }
  | { name: 'ConfigChanged'; field: string }
  | { name: string; raw: Record<string, unknown> };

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
/** nf1/nf2 of a Leaves/Withdrawn event, or nulls when the IDL's event has no such fields. */
const nullifierPair = (d: Record<string, unknown>) => {
  const [a, b] = [pick(d, 'nf1', 'nullifier1'), pick(d, 'nf2', 'nullifier2')];
  return a === undefined || b === undefined ? { nf1: null, nf2: null } : { nf1: asHex(a), nf2: asHex(b) };
};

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
};

export class MissingAccountError extends Error {}

export class VeiledProgram {
  readonly coder: BorshCoder;
  readonly idlSource: 'file' | 'provisional';

  constructor(
    readonly programId: PublicKey,
    readonly idl: Idl,
    source: 'file' | 'provisional' = 'provisional',
  ) {
    this.coder = new BorshCoder({ ...idl, address: programId.toBase58() } as Idl);
    this.idlSource = source;
  }

  /**
   * True when the program emits its tree events with `emit_cpi!` (ARCHITECTURE §12): its `transact` takes the
   * `#[event_cpi]` accounts. Then a truncated log can only lose log events (MarketRegistered, ConfigChanged), never
   * a leaf.
   */
  get emitsCpiEvents(): boolean {
    const ix = this.idl.instructions.find((i) => i.name === 'transact');
    return !!ix && flattenAccounts(ix.accounts as IdlAccountNode[]).some((a) => a.name === 'event_authority');
  }

  /** B's IDL when present (explicit path, or the Anchor build output), else the provisional one. */
  static load(programId: string, idlPath?: string): VeiledProgram {
    // B's committed IDL (solana/idl) first, then a fresh `anchor build` output.
    const candidates = idlPath
      ? [idlPath]
      : ['../../../../solana/idl/veiled.json', '../../../../solana/target/idl/veiled.json'].map((p) => new URL(p, import.meta.url).pathname);
    for (const p of candidates) {
      if (existsSync(p)) return new VeiledProgram(new PublicKey(programId), JSON.parse(readFileSync(p, 'utf8')) as Idl, 'file');
    }
    if (idlPath) throw new Error(`VEILED_IDL_PATH not found: ${idlPath}`);
    return new VeiledProgram(new PublicKey(programId), PROVISIONAL_IDL as unknown as Idl, 'provisional');
  }

  // ---- PDAs (§5.1) ----

  private pda(...seeds: Uint8Array[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }
  get configPda() {
    return this.pda(enc('config'));
  }
  get treePda() {
    return this.pda(enc('tree'));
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
      tree: keyOrNull(pick(c, 'tree')),
      authority: keyOrNull(pick(c, 'authority', 'pool_authority')),
      poolUsdc: asKey(pick(c, 'pool_usdc')) ?? this.poolUsdcPda.toBase58(),
      treasuryUsdc: keyOrNull(pick(c, 'treasury_usdc')),
      minFee: big('min_fee') ?? 0n,
      maxDeposit: big('max_deposit'),
      walletCap24h: big('wallet_cap_24h'),
      tvlCap: big('tvl_cap'),
      tvl: big('tvl'),
      depositsPaused: Boolean(pick(c, 'deposits_paused', 'paused')),
      attestationMaxTtl: num('attestation_max_ttl'),
      cluster: num('cluster'),
      version: num('version'),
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

  /** Decodes the zero-copy Tree; `roots` comes back newest first without the empty slots. */
  decodeTree(data: Buffer): TreeInfo {
    const t = this.decodeAccount('Tree', data);
    const ring = (pick(t, 'roots') as ArrayLike<number>[] | undefined) ?? [];
    const rootIndex = asNum(pick(t, 'root_index'));
    const roots: string[] = [];
    for (let k = 0; k < ring.length; k++) {
      const h = asHex(ring[(rootIndex - k + ring.length * 2) % ring.length]);
      if (h && h !== ZERO32) roots.push(h);
    }
    return { nextIndex: asNum(pick(t, 'next_index')), roots };
  }

  accountDiscriminator(name: string): Uint8Array {
    const a = (this.idl.accounts ?? []).find((x) => x.name === name);
    if (!a) throw new Error(`IDL has no account ${name}`);
    return Uint8Array.from(a.discriminator);
  }

  // ---- events ----

  private normalizeEvent(name: string, d: Record<string, unknown>): DecodedEvent {
    switch (name) {
      case 'Deposited':
        return {
          name,
          index: asNum(pick(d, 'index')),
          commitment: asHex(pick(d, 'commitment')),
          amount: asBig(pick(d, 'amount')),
          depositor: asKey(pick(d, 'depositor')) ?? '',
          memo: asHex(pick(d, 'memo')),
          root: asHex(pick(d, 'root')),
        };
      case 'Leaves':
        return {
          name,
          index: asNum(pick(d, 'index')),
          left: asHex(pick(d, 'left')),
          right: asHex(pick(d, 'right')),
          action: asNum(pick(d, 'action')),
          market: keyOrNull(pick(d, 'market')),
          side: asNum(pick(d, 'side')),
          mintedAmount: asBig(pick(d, 'minted_amount')),
          root: asHex(pick(d, 'root')),
          memoA: asHex(pick(d, 'memo_a')),
          memoB: asHex(pick(d, 'memo_b')),
          ...nullifierPair(d),
        };
      case 'Withdrawn':
        return {
          name,
          recipient: asKey(pick(d, 'recipient')) ?? '',
          amount: asBig(pick(d, 'amount')),
          fee: asBig(pick(d, 'fee')),
          ...nullifierPair(d),
        };
      case 'Settled':
        return { name, market: asKey(pick(d, 'market')) ?? '', winningSide: asNum(pick(d, 'winning_side')), amount: asBig(pick(d, 'amount')) };
      case 'MarketRegistered':
        return { name, market: asKey(pick(d, 'market')) ?? '', marketId: asBig(pick(d, 'market_id')), curated: Boolean(pick(d, 'curated')) };
      case 'ConfigChanged':
        return { name, field: String(pick(d, 'field') ?? '') };
      default:
        return { name, raw: d };
    }
  }

  /** Decodes one `Program data:` payload (base64); null if it is not one of this program's events. */
  decodeEventData(base64: string): DecodedEvent | null {
    let ev: Named | null = null;
    try {
      ev = this.coder.events.decode(base64) as Named | null;
    } catch {
      return null;
    }
    return ev ? this.normalizeEvent(ev.name, ev.data) : null;
  }

  /**
   * Events emitted by this program in a transaction's logs. The invoke stack is tracked so a `Program data:` line
   * is attributed to the program that logged it (a CPI'd program cannot forge our events).
   */
  eventsFromLogs(logs: readonly string[]): { events: DecodedEvent[]; truncated: boolean } {
    const me = this.programId.toBase58();
    const stack: string[] = [];
    const events: DecodedEvent[] = [];
    let truncated = false;
    for (const line of logs) {
      let m = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[\d+\]$/.exec(line);
      if (m) {
        stack.push(m[1]);
        continue;
      }
      m = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) (success|failed)/.exec(line);
      if (m) {
        stack.pop();
        continue;
      }
      if (line === 'Log truncated') {
        truncated = true;
        continue;
      }
      if (line.startsWith('Program data: ') && stack[stack.length - 1] === me) {
        const e = this.decodeEventData(line.slice('Program data: '.length));
        if (e) events.push(e);
      }
    }
    return { events, truncated };
  }

  /**
   * `emit_cpi!` payload: data = EVENT_IX_TAG ‖ discriminator ‖ borsh. Only the caller can check where it came from
   * (an inner instruction to this program whose first account is `eventAuthorityPda`), see indexer/parse.ts.
   */
  eventFromCpiData(data: Uint8Array): DecodedEvent | null {
    if (data.length < 16 || !EVENT_IX_TAG.every((b, i) => data[i] === b)) return null;
    return this.decodeEventData(Buffer.from(data.subarray(8)).toString('base64'));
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
   * not supplied use the program-id sentinel (Anchor's `None`). Throws MissingAccountError for a required one.
   */
  buildInstruction(name: string, accounts: Record<string, PublicKey | undefined>, args: Record<string, unknown>): TransactionInstruction {
    const ix = this.idl.instructions.find((i) => i.name === name);
    if (!ix) throw new Error(`IDL has no instruction ${name}`);
    // `#[event_cpi]` appends these two to every instruction that emits; nobody has to pass them.
    accounts = { event_authority: this.eventAuthorityPda, program: this.programId, ...accounts };
    const keys = flattenAccounts(ix.accounts as IdlAccountNode[]).map((a) => {
      const names = ALIASES[a.name] ?? Object.entries(ALIASES).find(([, v]) => v.includes(a.name))?.[1] ?? [a.name];
      const found = [a.name, ...names].map((n) => accounts[n]).find((k) => k !== undefined);
      const fixed = a.address ? new PublicKey(a.address) : undefined;
      const pubkey = found ?? fixed ?? (a.optional ? this.programId : undefined);
      if (!pubkey) throw new MissingAccountError(`${name}: no address for account "${a.name}"`);
      const sentinel = !found && !fixed && a.optional;
      return { pubkey, isSigner: !!a.signer && !sentinel, isWritable: !!a.writable && !sentinel };
    });
    const data = this.coder.instruction.encode(name, args);
    return new TransactionInstruction({ programId: this.programId, keys, data });
  }

  /** Static addresses every transact uses (they go in the global lookup table). */
  globalAccounts(cfg: VeiledConfig, feeRecipient: PublicKey): PublicKey[] {
    const list = [
      this.configPda,
      new PublicKey(cfg.tree ?? this.treePda),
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

interface IdlAccountNode {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
  address?: string;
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
