// Instruction builders for every veiled instruction (ARCHITECTURE §5.2, §5.3). Account order, writable/signer
// flags and discriminators come from the IDL; absent optional accounts are passed as the program ID (Anchor's
// convention). Byte fields are 32-byte big-endian Uint8Array, u64/i64 are bigint.
import { PublicKey, TransactionInstruction, type AccountMeta } from '@solana/web3.js';
import { type PublicKeyLike, bigIntToBytes, pubkeyBytes } from '../bytes.js';
import type { TransactArgs } from '../wallet.js';
import { Writer } from './borsh.js';
import {
  INSTRUCTIONS_SYSVAR_ID, MAX_MEMO, METADATA_PROGRAM_ID, PMAMM_PROGRAM_ID, PROGRAM_ID, PROOF_BYTES, RENT_SYSVAR_ID,
  SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, TREE_ACCOUNT_BYTES, TREE_GROWTH_BYTES,
} from './constants.js';
import { VENUE_PROGRAM_ID } from '../constants.js';
import { evidencePotAddress } from '../venue/evidence.js';
import { marketPda as venueMarketPda, vaultPda, venueConfigPda } from '../venue/ids.js';
import { IDL } from './idl.js';
import {
  associatedTokenAddress, authorityPda, configPda, depositorPda, eventAuthorityPda, lpPositionPda, marketAccounts,
  metadataPda, nullifierPda, PARLAY_MAX_LEGS, PARLAY_MIN_LEGS, parlayGlobalsPda, pk, poolUsdcPda, treasuryPda, treePda,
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
  | 'initialize' | 'update_config' | 'propose_config' | 'apply_config' | 'cancel_config' | 'propose_admin'
  | 'accept_admin' | 'set_deposits_paused' | 'register_market' | 'set_market_listed' | 'advance_tree' | 'deposit'
  | 'transact' | 'settle' | 'create_curated_market' | 'resolve_curated_market' | 'withdraw_treasury';

export function idlInstruction(name: InstructionName): IdlIx {
  const ix = IXS.find((i) => i.name === name);
  if (!ix) throw new Error(`instruction ${name} not in the IDL`);
  return ix;
}

/** 8-byte Anchor discriminator of an instruction. */
export const discriminator = (name: InstructionName) => Uint8Array.from(idlInstruction(name).discriminator);

type Accounts = Record<string, PublicKeyLike | null | undefined>;

/** Fixed accounts every builder may fill in by name (trees are per id: builders pass them explicitly). */
function defaults(program: PublicKey): Accounts {
  return {
    config: configPda(program),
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
  /** 0 < minFee ≤ maxFee ≤ MAX_FEE_CEILING (1 USDC). */
  minFee: bigint;
  maxFee: bigint;
  /** Smallest deposit (anti-dust; ARCHITECTURE suggests 1 USDC = 1_000_000n). 0 < minDeposit ≤ maxDeposit. */
  minDeposit: bigint;
  maxDeposit: bigint;
  walletCap24h: bigint;
  /** Largest Pool USDC balance a deposit may produce. */
  tvlCap: bigint;
  /** A BUY may spend at most maxBuyBps / 10_000 of the market vault's USDC (1..=10_000; default 1_000). */
  maxBuyBps: number;
  /** MIN_ATTESTATION_TTL (300) ..= MAX_ATTESTATION_TTL (86,400). */
  attestationMaxTtl: bigint;
}

/** Signed by the program's upgrade authority. Then create tree 0 with `advanceTreeInstructions({ id: 0, ... })`. */
export function initialize(p: WithProgram & { admin: PublicKeyLike; usdcMint: PublicKeyLike; daoUsdc: PublicKeyLike; params: InitializeParams }) {
  const program = p.programId ?? PROGRAM_ID;
  const programData = PublicKey.findProgramAddressSync([pubkeyBytes(program)], new PublicKey(LOADER_V3))[0];
  const q = p.params;
  const args = new Writer()
    .u8(q.cluster)
    .pubkey(q.guardian)
    .pubkey(q.screeningSigner)
    .u64(q.minFee)
    .u64(q.maxFee)
    .u64(q.minDeposit)
    .u64(q.maxDeposit)
    .u64(q.walletCap24h)
    .u64(q.tvlCap)
    .u16(q.maxBuyBps)
    .i64(q.attestationMaxTtl)
    .done();
  return build(
    'initialize',
    { admin: p.admin, usdc_mint: p.usdcMint, dao_usdc: p.daoUsdc, program, program_data: programData, pm_amm_program: PMAMM_PROGRAM_ID },
    args,
    program,
  );
}

/** Settings that change immediately. Fields left undefined are unchanged. */
export interface ConfigUpdate {
  guardian?: PublicKeyLike;
  minDeposit?: bigint;
  maxDeposit?: bigint;
  walletCap24h?: bigint;
  tvlCap?: bigint;
  maxBuyBps?: number;
  /** New pm-AMM DAO fee account (must be the DAO's account for the configured USDC mint). */
  daoUsdc?: PublicKeyLike;
}

export function updateConfig(p: WithProgram & { admin: PublicKeyLike; update: ConfigUpdate }) {
  const u = p.update;
  const args = new Writer()
    .option(u.guardian, (w, v) => w.pubkey(v))
    .option(u.minDeposit, (w, v) => w.u64(v))
    .option(u.maxDeposit, (w, v) => w.u64(v))
    .option(u.walletCap24h, (w, v) => w.u64(v))
    .option(u.tvlCap, (w, v) => w.u64(v))
    .option(u.maxBuyBps, (w, v) => w.u16(v))
    .option(u.daoUsdc, (w, v) => w.pubkey(v))
    .done();
  return build('update_config', { admin: p.admin, new_dao_usdc: u.daoUsdc ?? null }, args, p.programId);
}

/**
 * Settings that can block or tax exits: they change only through proposeConfig → (CONFIG_TIMELOCK) → applyConfig
 * (§12 F-04). Fields left undefined are unchanged. While a signer rotation is pending, both signers are accepted.
 */
export interface TimelockedUpdate {
  screeningSigner?: PublicKeyLike;
  attestationMaxTtl?: bigint;
  minFee?: bigint;
  maxFee?: bigint;
}

export function encodeTimelockedUpdate(u: TimelockedUpdate): Uint8Array {
  return new Writer()
    .option(u.screeningSigner, (w, v) => w.pubkey(v))
    .option(u.attestationMaxTtl, (w, v) => w.i64(v))
    .option(u.minFee, (w, v) => w.u64(v))
    .option(u.maxFee, (w, v) => w.u64(v))
    .done();
}

/** Admin: schedules `update` for now + CONFIG_TIMELOCK[cluster] (replaces any pending proposal). */
export const proposeConfig = (p: WithProgram & { admin: PublicKeyLike; update: TimelockedUpdate }) =>
  build('propose_config', { admin: p.admin }, encodeTimelockedUpdate(p.update), p.programId);

/** Admin: applies the pending proposal once Config.pending_eta has passed. */
export const applyConfig = (p: WithProgram & { admin: PublicKeyLike }) =>
  build('apply_config', { admin: p.admin }, new Uint8Array(0), p.programId);

/** Admin: drops the pending proposal. */
export const cancelConfig = (p: WithProgram & { admin: PublicKeyLike }) =>
  build('cancel_config', { admin: p.admin }, new Uint8Array(0), p.programId);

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

// ---------------------------------------------------------------- trees

/** One `advance_tree(id)` step: grows tree `id` by up to TREE_GROWTH_BYTES (the last step initializes it). */
export function advanceTree(p: WithProgram & { payer: PublicKeyLike; id: number }) {
  if (!Number.isInteger(p.id) || p.id < 0 || p.id > 0xffff_ffff) throw new RangeError('tree id must be a u32');
  const program = p.programId ?? PROGRAM_ID;
  return build(
    'advance_tree',
    { payer: p.payer, tree: treePda(Math.max(p.id - 1, 0), program), next_tree: treePda(p.id, program) },
    new Writer().u32(p.id).done(),
    program,
  );
}

/** Steps still needed to finish a tree whose account currently has `dataLength` bytes (0 = not created): 7 when new. */
export function advanceTreeSteps(dataLength = 0): number {
  if (dataLength < 0 || dataLength > TREE_ACCOUNT_BYTES) throw new RangeError('bad tree account length');
  return Math.ceil((TREE_ACCOUNT_BYTES - dataLength) / TREE_GROWTH_BYTES);
}

/**
 * The instructions that create tree `id` (send them in one transaction; payer pays ~0.466 SOL rent):
 * `id = 0` after `initialize` (bootstrap), or `id = Config.active_tree + 1` once the active tree has at most
 * ROLLOVER_MARGIN free leaves. Pass the tree account's current data length if a rollover was started but not
 * finished (surplus steps are harmless no-ops once the tree is active, so the default of 7 is always safe).
 */
export function advanceTreeInstructions(p: WithProgram & { payer: PublicKeyLike; id: number; currentDataLength?: number }) {
  return Array.from({ length: advanceTreeSteps(p.currentDataLength ?? 0) }, () => advanceTree(p));
}

// ---------------------------------------------------------------- deposit

export interface DepositParams extends WithProgram {
  depositor: PublicKeyLike;
  usdcMint: PublicKeyLike;
  /** Config.active_tree: the deposit's leaves go into this tree. */
  activeTree: number;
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
      tree: treePda(p.activeTree, program),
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

/** The venue accounts of a private venue action (5–17, NEAR-PORT §2.2, EVIDENCE-DESIGN §4). */
export interface TransactVenue {
  /**
   * The venue account `veiled` passes as `venue_market`: the Market PDA (`marketPda(id)`) for 5–10, the new market's
   * PDA for MKT_CREATE (11), the TurboRound for 12–13, the Ticket PDA (`parlayTicketPda`) for 14–15 (for 14 it does
   * not exist yet), the EvidenceItem (`evidenceItemAddress`) for 16–17 (for 16 it does not exist yet).
   */
  market: PublicKeyLike;
  /** The venue program; defaults to VENUE_PROGRAM_ID (`veiled` CPIs only into that constant, V5). */
  programId?: PublicKeyLike;
  /**
   * Parlays only: the leg Market PDAs in slip order, passed after `transact`'s accounts as
   * `[ParlayGlobals (writable), leg 1 … n]`. PARLAY_BUY (14): exactly `side` (2–4) legs, writable (the venue adds
   * the ticket's payout to each leg's `parlay_exposure`). PARLAY_CLAIM (15): the ticket's legs, writable (each is
   * settled on use and its exposure released), or none when the ticket is already settled (`settle_ticket`).
   */
  legs?: readonly PublicKeyLike[];
  /**
   * Evidence only (16–17): the venue market id of the item's pot. Its EvidencePot (writable) and Market PDA follow
   * `transact`'s accounts: the Market read-only for EVIDENCE_COMMIT (an open market is only read), writable for
   * EVIDENCE_CLAIM (settled on use).
   */
  evidenceMarketId?: bigint;
}

export interface TransactParams extends WithProgram {
  /** Fee payer and only signer (pays the nullifier rent). The fee itself always goes to Treasury USDC. */
  relayer: PublicKeyLike;
  usdcMint: PublicKeyLike;
  /** Config.active_tree: the new leaves go into this tree. `args.treeId` names the input tree (may be the same). */
  activeTree: number;
  /** 32-byte big-endian nullifiers (TransactPlan.nf1 / nf2). */
  nf1: Uint8Array;
  nf2: Uint8Array;
  /** wallet.withProof(plan, proof128). */
  args: TransactArgs;
  /** Required for BUY / SELL / REDEEM; omitted for WITHDRAW and the venue actions. */
  market?: TransactMarket;
  /** Required for the venue actions 5–17; omitted otherwise. */
  venue?: TransactVenue;
}

export function encodeTransactArgs(nf1: Uint8Array, nf2: Uint8Array, a: TransactArgs): Uint8Array {
  if (a.newMemo.length > MAX_MEMO || a.changeMemo.length > MAX_MEMO) throw new RangeError(`memo longer than ${MAX_MEMO} bytes`);
  if (!Number.isInteger(a.treeId) || a.treeId < 0 || a.treeId > 0xffff_ffff) throw new RangeError('treeId must be a u32');
  return new Writer()
    .fixed(nf1, 32, 'nf1')
    .fixed(nf2, 32, 'nf2')
    .fixed(a.proof, PROOF_BYTES, 'proof (128-byte compressed)')
    .fixed(a.root, 32, 'root')
    .u32(a.treeId)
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
    tree: treePda(p.activeTree, program),
    input_tree: treePda(p.args.treeId, program),
    nullifier1: nullifierPda(p.nf1, program),
    nullifier2: nullifierPda(p.nf2, program),
  };
  const none = {
    record: null, pool_yes: null, pool_no: null, pm_amm_program: null, market: null, collateral_mint: null,
    yes_mint: null, no_mint: null, market_vault: null, dao_usdc: null, creator_usdc: null,
  };
  const noVenue = { venue_market: null, venue_program: null, venue_config: null, venue_vault: null };
  if (p.args.action >= 5) {
    // Venue actions 5–17: the four venue accounts, no pm-AMM account, no recipient account, no sysvar. The parlay and
    // evidence actions add their remaining accounts (transactRemainingAccounts); every named account is the same for
    // 5–17.
    if (p.args.action > LAST_VENUE_ACTION) throw new Error(`action ${p.args.action} is not a venue action (5..${LAST_VENUE_ACTION})`);
    if (p.market) throw new Error(`venue action ${p.args.action} takes \`venue\`, not a pm-AMM \`market\``);
    if (!p.venue) throw new Error(`venue action ${p.args.action} needs \`venue.market\``);
    const venueProgram = p.venue.programId ?? VENUE_PROGRAM_ID;
    return {
      ...base,
      ...none,
      recipient_usdc: null,
      instructions: null,
      venue_market: p.venue.market,
      venue_program: venueProgram,
      venue_config: venueConfigPda(venueProgram),
      venue_vault: vaultPda(venueProgram),
    };
  }
  if (p.venue) throw new Error(`action ${p.args.action} takes no venue accounts`);
  if (withdraw) {
    if (p.market) throw new Error('WITHDRAW takes no market');
    return {
      ...base,
      ...none,
      ...noVenue,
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
    ...noVenue,
  };
}

/** The last private venue action `veiled` knows (EVIDENCE_CLAIM). */
const LAST_VENUE_ACTION = 17;
const PARLAY_BUY = 14;
const PARLAY_CLAIM = 15;
const EVIDENCE_COMMIT = 16;
const EVIDENCE_CLAIM = 17;

/**
 * The accounts after `transact`'s named ones (Anchor remaining accounts): `[ParlayGlobals (w), leg 1 … n (w)]` for the
 * parlay actions (veiled `venue::parlay_accounts` / `parlay_binding`, veiled_venue `parlay::execute`: a buy books its
 * payout to each leg's `parlay_exposure`, a claim settles each leg on use),
 * `[EvidencePot (w), Market]` for the evidence actions (veiled `venue::evidence_accounts`, veiled_venue
 * `evidence::execute`), none otherwise.
 */
export function transactRemainingAccounts(p: Pick<TransactParams, 'args' | 'venue'>): AccountMeta[] {
  const action = p.args.action;
  const legs = p.venue?.legs;
  const evidence = action === EVIDENCE_COMMIT || action === EVIDENCE_CLAIM;
  if (!evidence && p.venue?.evidenceMarketId !== undefined) throw new Error(`action ${action} takes no evidenceMarketId`);
  if (evidence) {
    if (legs !== undefined) throw new Error(`action ${action} takes no parlay legs`);
    const id = p.venue?.evidenceMarketId;
    if (!p.venue || id === undefined) throw new Error(`evidence action ${action} needs \`venue.market\` (the item) and \`venue.evidenceMarketId\``);
    const venueProgram = p.venue.programId ?? VENUE_PROGRAM_ID;
    return [
      { pubkey: evidencePotAddress(id, venueProgram), isSigner: false, isWritable: true },
      { pubkey: venueMarketPda(id, venueProgram), isSigner: false, isWritable: action === EVIDENCE_CLAIM },
    ];
  }
  if (action !== PARLAY_BUY && action !== PARLAY_CLAIM) {
    if (legs !== undefined) throw new Error(`action ${action} takes no parlay legs`);
    return [];
  }
  if (!p.venue) throw new Error(`venue action ${action} needs \`venue.market\``);
  const n = legs?.length ?? 0;
  if (action === PARLAY_BUY) {
    // `veiled` requires exactly 1 + side remaining accounts, side = n (MissingMarketAccounts otherwise).
    if (n < PARLAY_MIN_LEGS || n > PARLAY_MAX_LEGS) throw new Error('PARLAY_BUY needs `venue.legs`: 2 to 4 leg markets in slip order');
    if (p.args.side !== n) throw new Error(`PARLAY_BUY: side must be the leg count (${n}), got ${p.args.side}`);
  } else if (n !== 0 && (n < PARLAY_MIN_LEGS || n > PARLAY_MAX_LEGS)) {
    throw new Error('PARLAY_CLAIM takes the ticket\'s 2 to 4 leg markets, or none once the ticket is settled');
  }
  const venueProgram = p.venue.programId ?? VENUE_PROGRAM_ID;
  return [
    { pubkey: parlayGlobalsPda(venueProgram), isSigner: false, isWritable: true },
    ...(legs ?? []).map((l) => ({ pubkey: pk(l), isSigner: false, isWritable: true })),
  ];
}

/** `transact(nf1, nf2, args)`. A WITHDRAW must be preceded immediately by the recipient's screening attestation. */
export function transact(p: TransactParams) {
  const ix = build('transact', transactAccounts(p), encodeTransactArgs(p.nf1, p.nf2, p.args), p.programId);
  ix.keys.push(...transactRemainingAccounts(p));
  return ix;
}

/** creator_usdc for a market: Treasury USDC if the Authority PDA created it (curated), else the authority's ATA. */
export function creatorUsdcFor(marketAuthority: PublicKeyLike, usdcMint: PublicKeyLike, programId: PublicKeyLike = PROGRAM_ID): PublicKey {
  return authorityPda(programId).equals(pk(marketAuthority)) ? treasuryPda(programId) : associatedTokenAddress(marketAuthority, usdcMint);
}
