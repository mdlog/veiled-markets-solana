// SHIM, to be removed at merge: the reviewer swaps this file for the SDK import (packages/sdk/src/venue/evidence.ts,
// Task 4 of docs/solana/EVIDENCE-PLAN.md). Until then it holds minimal versions of the planned SDK functions
// evidence-pots.mts uses, with the planned names: evidencePotAddress, decodeEvidencePot, openEvidencePotIx (args as
// Task 2: `open_evidence_pot(stake u64, subsidy u64, cutoff i64, judge Pubkey, p0 [u16; 4])`).
// The EvidencePot layout follows EVIDENCE-DESIGN.md §4.2 after the 8-byte Anchor discriminator (Borsh, little-endian).
// ASSUMED, check against the IDL at merge: open_evidence_pot's accounts are [admin (signer, writable), config, market,
// pot (writable, created), admin_usdc (writable), vault (writable), token_program, system_program].
import { createHash } from 'node:crypto';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

const VENUE = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const sha256 = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());
const u64le = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const i64le = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(v);
  return b;
};
const pda = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, VENUE)[0];

export const EVIDENCE_POT_DISCRIMINATOR = sha256('account:EvidencePot').slice(0, 8);

export interface EvidencePot {
  marketId: bigint; bump: number; n: number; judge: PublicKey; funder: PublicKey; stake: bigint; subsidy: bigint; balance: bigint;
  cutoff: bigint; items: number; judged: number; forecast: number[]; pos: bigint[]; neg: bigint[]; claimed: number; closed: boolean;
}

export function evidencePotAddress(marketId: bigint): PublicKey {
  return pda([Buffer.from('evidence_pot'), u64le(marketId)]);
}

export function decodeEvidencePot(data: Uint8Array): EvidencePot {
  const b = Buffer.from(data);
  if (b.length < 8 || !b.subarray(0, 8).equals(Buffer.from(EVIDENCE_POT_DISCRIMINATOR))) throw new Error('not an EvidencePot account');
  let at = 8;
  const take = (n: number) => {
    if (at + n > b.length) throw new RangeError('account data is too short');
    at += n;
    return at - n;
  };
  const u8 = () => b.readUInt8(take(1));
  const u16 = () => b.readUInt16LE(take(2));
  const u32 = () => b.readUInt32LE(take(4));
  const u64 = () => b.readBigUInt64LE(take(8));
  const i64 = () => b.readBigInt64LE(take(8));
  const key = () => new PublicKey(b.subarray(take(32), at));
  const four = <T,>(f: () => T) => [f(), f(), f(), f()];
  return {
    marketId: u64(), bump: u8(), n: u8(), judge: key(), funder: key(), stake: u64(), subsidy: u64(), balance: u64(), cutoff: i64(),
    items: u32(), judged: u32(), forecast: four(u16), pos: four(u64), neg: four(u64), claimed: u32(), closed: u8() !== 0,
  };
}

/** `open_evidence_pot(stake, subsidy, cutoff, judge, p0)`: the admin signs; the subsidy moves from `adminUsdc` to the vault. */
export function openEvidencePotIx(p: {
  admin: PublicKey; marketId: bigint; stake: bigint; subsidy: bigint; cutoff: bigint; judge: PublicKey; p0: readonly number[]; adminUsdc: PublicKey;
}): TransactionInstruction {
  if (p.p0.length < 2 || p.p0.length > 4 || p.p0.reduce((a, b) => a + b, 0) !== 10_000) throw new RangeError('p0 is 2–4 bps values summing to 10,000');
  const p0 = Buffer.alloc(8);
  p.p0.forEach((x, i) => p0.writeUInt16LE(x, 2 * i));
  const data = Buffer.concat([Buffer.from(sha256('global:open_evidence_pot').slice(0, 8)), u64le(p.stake), u64le(p.subsidy), i64le(p.cutoff), p.judge.toBuffer(), p0]);
  return new TransactionInstruction({
    programId: VENUE,
    keys: [
      { pubkey: p.admin, isSigner: true, isWritable: true },
      { pubkey: pda([Buffer.from('venue')]), isSigner: false, isWritable: false },
      { pubkey: pda([Buffer.from('market'), u64le(p.marketId)]), isSigner: false, isWritable: false },
      { pubkey: evidencePotAddress(p.marketId), isSigner: false, isWritable: true },
      { pubkey: p.adminUsdc, isSigner: false, isWritable: true },
      { pubkey: pda([Buffer.from('vault')]), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}
