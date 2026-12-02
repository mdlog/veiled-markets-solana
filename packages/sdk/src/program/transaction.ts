// Assembling a relayer's `transact` transaction: compute budget, the recipient's attestation (WITHDRAW), the
// instruction, and the address lookup tables that make it fit one packet (v0 + ALT with 79-byte memos and the
// 128-byte compressed proof; sizes in solana/README.md; 26 accounts incl. both trees and the event-cpi pair).
import {
  type AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, type TransactionInstruction, TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import type { PublicKeyLike } from '../bytes.js';
import { VENUE_PROGRAM_ID } from '../constants.js';
import { vaultPda, venueConfigPda } from '../venue/ids.js';
import { type Attestation, screeningInstruction } from './attestation.js';
import {
  INSTRUCTIONS_SYSVAR_ID, PMAMM_PROGRAM_ID, PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, TRANSACT_COMPUTE_UNITS,
} from './constants.js';
import { type TransactMarket, type TransactParams, transact } from './instructions.js';
import { authorityPda, configPda, eventAuthorityPda, marketAccounts, pk, poolUsdcPda, treasuryPda, treePda } from './pda.js';

/** Solana packet limit for a serialized transaction. */
export const PACKET_BYTES = 1232;

/**
 * Protocol-wide lookup table: accounts every `transact` shares, one per deployment. Signers, the nullifier PDAs,
 * the recipient's USDC account and invoked program IDs (veiled, Compute Budget, Ed25519) stay static keys.
 * Trees: pass every tree id that may be an input or the active tree (0..=Config.active_tree); the relayer extends
 * the table with the new tree at each rollover, so notes of closed trees stay spendable in one packet.
 */
export function globalLookupTableAddresses(p: { usdcMint: PublicKeyLike; daoUsdc: PublicKeyLike; treeIds: readonly number[]; programId?: PublicKeyLike }): PublicKey[] {
  const program = p.programId ?? PROGRAM_ID;
  return [
    configPda(program),
    authorityPda(program),
    poolUsdcPda(program),
    treasuryPda(program),
    pk(PMAMM_PROGRAM_ID),
    pk(p.usdcMint),
    pk(p.daoUsdc),
    pk(TOKEN_PROGRAM_ID),
    pk(SYSTEM_PROGRAM_ID),
    pk(INSTRUCTIONS_SYSVAR_ID),
    pk(program),
    eventAuthorityPda(program),
    ...p.treeIds.map((id) => treePda(id, program)),
  ];
}

/** Per-market lookup table (created once per registered market). */
export function marketLookupTableAddresses(m: TransactMarket & { programId?: PublicKeyLike }): PublicKey[] {
  const a = marketAccounts(m.market, { program: m.programId });
  return [a.record, a.poolYes, a.poolNo, a.market, a.yesMint, a.noMint, a.vault, pk(m.creatorUsdc)];
}

/**
 * The venue's entries (NEAR-PORT §2.4): the venue program, VenueConfig and the vault, shared by every venue action
 * (5–11). The relayer adds them to its global table; a venue Market PDA stays a static key (one per market, and
 * MKT_CREATE's does not exist before the transaction).
 */
export function venueLookupTableAddresses(p: { venueProgramId?: PublicKeyLike } = {}): PublicKey[] {
  const venue = p.venueProgramId ?? VENUE_PROGRAM_ID;
  return [pk(venue), venueConfigPda(venue), vaultPda(venue)];
}

export interface TransactTxParams extends TransactParams {
  /** WITHDRAW only: the recipient's attestation (signer, signature, expiresAt, cluster; subject = recipient). */
  attestation?: Omit<Attestation, 'subject'>;
  computeUnits?: number;
  /** Optional priority fee. */
  microLamportsPerCu?: number;
}

/** [compute budget..., (Ed25519 attestation), transact]. */
export function transactInstructions(p: TransactTxParams): TransactionInstruction[] {
  const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: p.computeUnits ?? TRANSACT_COMPUTE_UNITS })];
  if (p.microLamportsPerCu) ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: p.microLamportsPerCu }));
  if (p.args.action === 4) {
    if (!p.attestation) throw new Error('WITHDRAW needs the recipient screening attestation');
    ixs.push(screeningInstruction({ ...p.attestation, subject: p.args.recipient }));
  } else if (p.attestation) {
    throw new Error('only WITHDRAW carries an attestation');
  }
  ixs.push(transact(p));
  return ixs;
}

/** Unsigned v0 transaction (payer = relayer) using the given lookup tables. */
export function transactTransaction(p: TransactTxParams & { recentBlockhash: string; lookupTables: AddressLookupTableAccount[] }): VersionedTransaction {
  const msg = new TransactionMessage({
    payerKey: pk(p.relayer),
    recentBlockhash: p.recentBlockhash,
    instructions: transactInstructions(p),
  }).compileToV0Message(p.lookupTables);
  return new VersionedTransaction(msg);
}

/** Serialized size of a (signed or unsigned) versioned transaction. */
export function transactionSize(tx: VersionedTransaction): number {
  const n = tx.message.header.numRequiredSignatures;
  return (n < 0x80 ? 1 : 2) + 64 * n + tx.message.serialize().length;
}
