// Instruction builders for every veiled instruction (ARCHITECTURE §5.2, §5.3). Account order, writable/signer
// flags and discriminators come from the IDL; absent optional accounts are passed as the program ID (Anchor's
// convention). Byte fields are 32-byte big-endian Uint8Array, u64/i64 are bigint.
import { PublicKey, TransactionInstruction, type AccountMeta } from '@solana/web3.js';
import { type PublicKeyLike, bigIntToBytes, pubkeyBytes } from '../bytes.js';
import type { TransactArgs } from '../wallet.js';
import { Writer } from './borsh.js';
import {
  INSTRUCTIONS_SYSVAR_ID, MAX_MEMO, METADATA_PROGRAM_ID, PMAMM_PROGRAM_ID, PROGRAM_ID, RENT_SYSVAR_ID,
  SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from './constants.js';
import { IDL } from './idl.js';
import {
  associatedTokenAddress, authorityPda, configPda, depositorPda, eventAuthorityPda, lpPositionPda, marketAccounts,
  metadataPda, nullifierPda, pk, poolUsdcPda, treasuryPda, treePda,
} from './pda.js';

const LOADER_V3 = 'BPFLoaderUpgradeab1e11111111111111111111111';

interface IdlAccountItem {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
}
interface IdlIx {
  name: string;
  discriminator: readonly number[];
  accounts: readonly IdlAccountItem[];
}
const IXS = IDL.instructions as unknown as readonly IdlIx[];

export type InstructionName =
  | 'initialize' | 'update_config' | 'propose_admin' | 'accept_admin' | 'set_deposits_paused' | 'register_market'
  | 'set_market_listed' | 'deposit' | 'transact' | 'settle' | 'create_curated_market' | 'resolve_curated_market'
  | 'withdraw_treasury';

export function idlInstruction(name: InstructionName): IdlIx {
  const ix = IXS.find((i) => i.name === name);
  if (!ix) throw new Error(`instruction ${name} not in the IDL`);
  return ix;
}

/** 8-byte Anchor discriminator of an instruction. */
export const discriminator = (name: InstructionName) => Uint8Array.from(idlInstruction(name).discriminator);

type Accounts = Record<string, PublicKeyLike | null | undefined>;

/** Fixed accounts every builder may fill in by name. */
function defaults(program: PublicKey): Accounts {
  return {
    config: configPda(program),
    tree: treePda(program),
    authority: authorityPda(program),
    pool_usdc: poolUsdcPda(program),
    treasury_usdc: treasuryPda(program),
    token_program: TOKEN_PROGRAM_ID,
    system_program: SYSTEM_PROGRAM_ID,
    token_metadata_program: METADATA_PROGRAM_ID,
    rent: RENT_SYSVAR_ID,
    // Anchor event-cpi accounts (deposit, transact, settle).
    event_authority: eventAuthorityPda(program),
    program,
  };
}

/** Account metas in IDL order. `accounts` uses the IDL's snake_case names; `null` = absent optional account. */
export function accountMetas(name: InstructionName, accounts: Accounts, program: PublicKeyLike = PROGRAM_ID): AccountMeta[] {
  const prog = pk(program);
  const all = { ...defaults(prog), ...accounts };
  return idlInstruction(name).accounts.map((a) => {
    const key = all[a.name];
    if (key === null || key === undefined) {
      if (a.optional) return { pubkey: prog, isSigner: false, isWritable: false };
      throw new Error(`${name}: missing account ${a.name}`);
    }
    return { pubkey: pk(key), isSigner: !!a.signer, isWritable: !!a.writable };
  });
}

function build(name: InstructionName, accounts: Accounts, args: Uint8Array, program: PublicKeyLike = PROGRAM_ID) {
  return new TransactionInstruction({
    programId: pk(program),
    keys: accountMetas(name, accounts, program),
    data: Buffer.from(new Writer().raw(discriminator(name)).raw(args).done()),
  });
}

const b32 = (x: Uint8Array | bigint, what: string): Uint8Array => {
  const b = typeof x === 'bigint' ? bigIntToBytes(x, 32) : x;
  if (b.length !== 32) throw new RangeError(`${what} must be 32 bytes`);
  return b;
};

interface WithProgram {
  /** Defaults to the deployed program ID. */
  programId?: PublicKeyLike;
}

// ---------------------------------------------------------------- admin

export interface InitializeParams {
  /** 1 devnet, 2 mainnet, 3 localnet; must be allowed by the verifying key's setup level. */
  cluster: number;
  guardian: PublicKeyLike;
  screeningSigner: PublicKeyLike;
  minFee: bigint;
  maxDeposit: bigint;
  walletCap24h: bigint;
  tvlCap: bigint;
  attestationMaxTtl: bigint;
}

/** Signed by the program's upgrade authority. */
export function initialize(p: WithProgram & { admin: PublicKeyLike; usdcMint: PublicKeyLike; daoUsdc: PublicKeyLike; params: InitializeParams }) {
  const program = p.programId ?? PROGRAM_ID;
  const programData = PublicKey.findProgramAddressSync([pubkeyBytes(program)], new PublicKey(LOADER_V3))[0];
  const q = p.params;
  const args = new Writer()
    .u8(q.cluster)
    .pubkey(q.guardian)
    .pubkey(q.screeningSigner)
    .u64(q.minFee)
    .u64(q.maxDeposit)
    .u64(q.walletCap24h)
    .u64(q.tvlCap)
    .i64(q.attestationMaxTtl)
    .done();
  return build(
    'initialize',
    { admin: p.admin, usdc_mint: p.usdcMint, dao_usdc: p.daoUsdc, program, program_data: programData, pm_amm_program: PMAMM_PROGRAM_ID },
    args,
    program,
  );
}

/** Fields left undefined are unchanged. */
export interface ConfigUpdate {
  guardian?: PublicKeyLike;
  screeningSigner?: PublicKeyLike;
  minFee?: bigint;
  maxDeposit?: bigint;
  walletCap24h?: bigint;
  tvlCap?: bigint;
  attestationMaxTtl?: bigint;
  /** New pm-AMM DAO fee account (must be the DAO's account for the configured USDC mint). */
  daoUsdc?: PublicKeyLike;
}

export function updateConfig(p: WithProgram & { admin: PublicKeyLike; update: ConfigUpdate }) {
  const u = p.update;
  const args = new Writer()
    .option(u.guardian, (w, v) => w.pubkey(v))
    .option(u.screeningSigner, (w, v) => w.pubkey(v))
    .option(u.minFee, (w, v) => w.u64(v))
    .option(u.maxDeposit, (w, v) => w.u64(v))
    .option(u.walletCap24h, (w, v) => w.u64(v))
    .option(u.tvlCap, (w, v) => w.u64(v))
    .option(u.attestationMaxTtl, (w, v) => w.i64(v))
    .option(u.daoUsdc, (w, v) => w.pubkey(v))
    .done();
  return build('update_config', { admin: p.admin, new_dao_usdc: u.daoUsdc ?? null }, args, p.programId);
}

/** Admin transfer step 1; `newAdmin` = 32 zero bytes cancels. */
export const proposeAdmin = (p: WithProgram & { admin: PublicKeyLike; newAdmin: PublicKeyLike }) =>
  build('propose_admin', { admin: p.admin }, new Writer().pubkey(p.newAdmin).done(), p.programId);

/** Admin transfer step 2, signed by the proposed admin. */
export const acceptAdmin = (p: WithProgram & { newAdmin: PublicKeyLike }) =>
  build('accept_admin', { new_admin: p.newAdmin }, new Uint8Array(0), p.programId);

/** Guardian or admin. Only deposits can be paused. */
export const setDepositsPaused = (p: WithProgram & { signer: PublicKeyLike; paused: boolean }) =>
  build('set_deposits_paused', { signer: p.signer }, new Writer().bool(p.paused).done(), p.programId);

export const setMarketListed = (p: WithProgram & { admin: PublicKeyLike; market: PublicKeyLike; listed: boolean }) =>
  build('set_market_listed', { admin: p.admin, record: marketAccounts(p.market, { program: p.programId }).record }, new Writer().bool(p.listed).done(), p.programId);

/** Moves Treasury USDC to `to` (any USDC token account except the pool's). */
export const withdrawTreasury = (p: WithProgram & { admin: PublicKeyLike; to: PublicKeyLike; amount: bigint }) =>
  build('withdraw_treasury', { admin: p.admin, to: p.to }, new Writer().u64(p.amount).done(), p.programId);

// ---------------------------------------------------------------- markets

/** Anyone: registers the pm-AMM market at `market` (payer covers the record and two token accounts). */
export function registerMarket(p: WithProgram & { payer: PublicKeyLike; market: PublicKeyLike }) {
  const m = marketAccounts(p.market, { program: p.programId });
  return build(
    'register_market',
    { payer: p.payer, market: m.market, record: m.record, pool_yes: m.poolYes, pool_no: m.poolNo, yes_mint: m.yesMint, no_mint: m.noMint },
    new Uint8Array(0),
    p.programId,
  );
}

export interface CuratedMarketParams {
  marketId: bigint;
  endTs: bigint;
  /** 1–64 bytes UTF-8. */
  name: string;
  initialPriceBps: number;
  /** Treasury USDC deposited as liquidity. */
  liquidity: bigint;
  /** Lamports from the admin to the Authority PDA (pays pm-AMM's rent for the market accounts). */
  authorityFunding: bigint;
}

export function createCuratedMarket(p: WithProgram & { admin: PublicKeyLike; usdcMint: PublicKeyLike; params: CuratedMarketParams; market: PublicKeyLike }) {
  const m = marketAccounts(p.market, { program: p.programId });
  const auth = authorityPda(p.programId ?? PROGRAM_ID);
  const q = p.params;
  const args = new Writer()
    .u64(q.marketId)
    .i64(q.endTs)
    .string(q.name)
    .u16(q.initialPriceBps)
    .u64(q.liquidity)
    .u64(q.authorityFunding)
    .done();
  return build(
    'create_curated_market',
    {
      admin: p.admin,
      market: m.market,
      record: m.record,
      pool_yes: m.poolYes,
      pool_no: m.poolNo,
      collateral_mint: p.usdcMint,
      yes_mint: m.yesMint,
      no_mint: m.noMint,
      vault: m.vault,
      yes_metadata: metadataPda(m.yesMint),
      no_metadata: metadataPda(m.noMint),
      lp_position: lpPositionPda(m.market, auth),
      pm_amm_program: PMAMM_PROGRAM_ID,
    },
    args,
    p.programId,
  );
}

export const resolveCuratedMarket = (p: WithProgram & { admin: PublicKeyLike; market: PublicKeyLike; side: number }) => {
  const m = marketAccounts(p.market, { program: p.programId });
  return build(
    'resolve_curated_market',
    { admin: p.admin, record: m.record, pm_amm_program: PMAMM_PROGRAM_ID, market: m.market },
    new Writer().u8(p.side).done(),
    p.programId,
  );
};

/** Anyone, after pm-AMM resolution: claims the pool's whole position in `market`. */
export function settle(p: WithProgram & { market: PublicKeyLike; usdcMint: PublicKeyLike }) {
  const m = marketAccounts(p.market, { program: p.programId });
  return build(
    'settle',
    {
      record: m.record,
      pool_yes: m.poolYes,
      pool_no: m.poolNo,
      pm_amm_program: PMAMM_PROGRAM_ID,
      market: m.market,
      collateral_mint: p.usdcMint,
      yes_mint: m.yesMint,
      no_mint: m.noMint,
      market_vault: m.vault,
    },
    new Uint8Array(0),
    p.programId,
  );
}

// ---------------------------------------------------------------- deposit

export interface DepositParams extends WithProgram {
  depositor: PublicKeyLike;
  usdcMint: PublicKeyLike;
  /** Source token account; defaults to the depositor's USDC ATA. */
  depositorUsdc?: PublicKeyLike;
  amount: bigint;
  /** inner = P(pk, blinding) (notes.inner); the program binds it to origin(depositor). */
  inner: Uint8Array | bigint;
  memo: Uint8Array;
}

/** Must be preceded immediately by the screening attestation (screeningInstruction) for `depositor`. */
export function deposit(p: DepositParams) {
  if (p.memo.length > MAX_MEMO) throw new RangeError(`memo longer than ${MAX_MEMO} bytes`);
  const program = p.programId ?? PROGRAM_ID;
  const args = new Writer().u64(p.amount).fixed(b32(p.inner, 'inner'), 32).bytes(p.memo).done();
  return build(
    'deposit',
    {
      depositor: p.depositor,
      depositor_state: depositorPda(p.depositor, program),
      depositor_usdc: p.depositorUsdc ?? associatedTokenAddress(p.depositor, p.usdcMint),
      instructions: INSTRUCTIONS_SYSVAR_ID,
    },
    args,
    program,
  );
}

// ---------------------------------------------------------------- transact

/** The pm-AMM market a BUY / SELL / REDEEM trades. */
export interface TransactMarket {
  market: PublicKeyLike;
  /** pm-AMM DAO fee account (Config.dao_usdc). */
  daoUsdc: PublicKeyLike;
  /** Curated markets: Treasury USDC. Others: a USDC account owned by the market's pm-AMM authority. */
  creatorUsdc: PublicKeyLike;
}

export interface TransactParams extends WithProgram {
  relayer: PublicKeyLike;
  /** Fee recipient token account; must be the one bound in extDataHash (`feeRecipient`). */
  relayerUsdc: PublicKeyLike;
  usdcMint: PublicKeyLike;
  /** 32-byte big-endian nullifiers (TransactPlan.nf1 / nf2). */
  nf1: Uint8Array;
  nf2: Uint8Array;
  /** wallet.withProof(plan, proof256). */
  args: TransactArgs;
  /** Required for BUY / SELL / REDEEM; omitted for WITHDRAW. */
  market?: TransactMarket;
}

export function encodeTransactArgs(nf1: Uint8Array, nf2: Uint8Array, a: TransactArgs): Uint8Array {
  if (a.newMemo.length > MAX_MEMO || a.changeMemo.length > MAX_MEMO) throw new RangeError(`memo longer than ${MAX_MEMO} bytes`);
  return new Writer()
    .fixed(nf1, 32, 'nf1')
    .fixed(nf2, 32, 'nf2')
    .fixed(a.proof, 256, 'proof')
    .fixed(a.root, 32, 'root')
    .fixed(a.changeCommitment, 32, 'changeCommitment')
    .u64(a.outAmount)
    .u8(a.action)
    .u8(a.side)
    .u64(a.minOutput)
    .u64(a.fee)
    .fixed(a.mintOwnerBlind, 32, 'mintOwnerBlind')
    .u8(a.revealOrigin)
    .fixed(a.originOut, 32, 'originOut')
    .i64(a.validUntil)
    .fixed(a.recipient, 32, 'recipient')
    .bytes(a.newMemo)
    .bytes(a.changeMemo)
    .done();
}

/** The named accounts of `transact` (snake_case, IDL names); null = absent optional. */
export function transactAccounts(p: TransactParams): Accounts {
  const program = p.programId ?? PROGRAM_ID;
  const withdraw = p.args.action === 4;
  const base: Accounts = {
    relayer: p.relayer,
    nullifier1: nullifierPda(p.nf1, program),
    nullifier2: nullifierPda(p.nf2, program),
    relayer_usdc: p.relayerUsdc,
  };
  const none = {
    record: null, pool_yes: null, pool_no: null, pm_amm_program: null, market: null, collateral_mint: null,
    yes_mint: null, no_mint: null, market_vault: null, dao_usdc: null, creator_usdc: null,
  };
  if (withdraw) {
    if (p.market) throw new Error('WITHDRAW takes no market');
    return {
      ...base,
      ...none,
      recipient_usdc: associatedTokenAddress(p.args.recipient, p.usdcMint),
      instructions: INSTRUCTIONS_SYSVAR_ID,
    };
  }
  if (!p.market) throw new Error(`action ${p.args.action} needs a market`);
  const m = marketAccounts(p.market.market, { program });
  return {
    ...base,
    record: m.record,
    pool_yes: m.poolYes,
    pool_no: m.poolNo,
    pm_amm_program: PMAMM_PROGRAM_ID,
    market: m.market,
    collateral_mint: p.usdcMint,
    yes_mint: m.yesMint,
    no_mint: m.noMint,
    market_vault: m.vault,
    dao_usdc: p.market.daoUsdc,
    creator_usdc: p.market.creatorUsdc,
    recipient_usdc: null,
    instructions: null,
  };
}

/** `transact(nf1, nf2, args)`. A WITHDRAW must be preceded immediately by the recipient's screening attestation. */
export function transact(p: TransactParams) {
  return build('transact', transactAccounts(p), encodeTransactArgs(p.nf1, p.nf2, p.args), p.programId);
}

/** creator_usdc for a market: Treasury USDC if the Authority PDA created it (curated), else the authority's ATA. */
export function creatorUsdcFor(marketAuthority: PublicKeyLike, usdcMint: PublicKeyLike, programId: PublicKeyLike = PROGRAM_ID): PublicKey {
  return authorityPda(programId).equals(pk(marketAuthority)) ? treasuryPda(programId) : associatedTokenAddress(marketAuthority, usdcMint);
}
