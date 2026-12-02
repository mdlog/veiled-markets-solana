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
