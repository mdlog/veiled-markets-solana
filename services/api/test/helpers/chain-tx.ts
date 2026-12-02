// Builds getTransaction JSON-RPC results (encoding "json", legacy message) for the Veiled program, the way a
// validator returns them, and parses them through web3.js' own response parser (Connection with a replay fetch).
import bs58 from 'bs58';
import BN from 'bn.js';
import { Connection, Keypair, PublicKey, type VersionedTransactionResponse } from '@solana/web3.js';
import { FIX_MARKET, PROGRAM_ID } from './fixtures.js';
import { coder, eventData, txLogs } from './program.js';

const b32 = (h: string) => [...Buffer.from(h, 'hex')];

export function leavesEvent(t: any, overrides: Record<string, unknown> = {}) {
  return {
    index: new BN(t.insert.index),
    left: b32(t.insert.leftHex),
    right: b32(t.insert.rightHex),
    action: t.action,
    market: t.action === 4 ? PublicKey.default : new PublicKey(FIX_MARKET),
    side: t.side,
    minted_amount: new BN(t.minted?.assumedAmount ?? 0),
    root: b32(BigInt(t.insert.rootAfter).toString(16).padStart(64, '0')),
    memo_a: Buffer.from(t.args.change_memo, 'hex'),
    memo_b: Buffer.from(t.args.new_memo, 'hex'),
    ...overrides,
  };
}

export function transactData(t: any): Buffer {
  const a = t.args;
  return coder.instruction.encode('transact', {
    nf1: b32(t.nf1Hex),
    nf2: b32(t.nf2Hex),
    args: {
      proof: b32(a.proof), root: b32(a.root), change_commitment: b32(a.change_commitment), out_amount: new BN(a.out_amount),
      action: a.action, side: a.side, min_output: new BN(a.min_output), fee: new BN(a.fee), mint_owner_blind: b32(a.mint_owner_blind),
      reveal_origin: a.reveal_origin, origin_out: b32(a.origin_out), valid_until: new BN(a.valid_until),
      recipient: new PublicKey(a.recipient), new_memo: Buffer.from(a.new_memo, 'hex'), change_memo: Buffer.from(a.change_memo, 'hex'),
    },
  });
}

export interface RawTxOpts {
  slot: number;
  ixData: Buffer;
  events: { name: string; data: Record<string, unknown> }[];
  err?: unknown;
  truncated?: boolean;
}

/** The JSON `result` of getTransaction. */
export function rawTx(o: RawTxOpts) {
  const payer = Keypair.generate().publicKey.toBase58();
  let logs = txLogs(o.events.map((e) => eventData(e.name, e.data)));
  if (o.truncated) logs = [...logs.slice(0, 4), 'Log truncated'];
  return {
    slot: o.slot,
    blockTime: 1_800_000_000 + o.slot,
    version: 'legacy',
    transaction: {
      signatures: [bs58.encode(Buffer.alloc(64, o.slot % 256))],
      message: {
        accountKeys: [payer, PROGRAM_ID],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
        recentBlockhash: bs58.encode(Buffer.alloc(32, 7)),
        instructions: [{ programIdIndex: 1, accounts: [0], data: bs58.encode(o.ixData), stackHeight: null }],
      },
    },
    meta: {
      err: o.err ?? null,
      status: o.err ? { Err: o.err } : { Ok: null },
      fee: 5000,
      preBalances: [10_000_000, 1],
      postBalances: [9_995_000, 1],
      innerInstructions: [],
      logMessages: logs,
      preTokenBalances: [],
      postTokenBalances: [],
      rewards: [],
      loadedAddresses: { writable: [], readonly: [] },
      computeUnitsConsumed: 600_000,
    },
  };
}

/** Parses a raw result the way Connection.getTransaction does. */
export async function parse(raw: unknown): Promise<VersionedTransactionResponse> {
  const conn = new Connection('http://replay.invalid', {
    fetch: (async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: '1', result: raw }))) as unknown as typeof fetch,
  });
  return (await conn.getTransaction('x', { maxSupportedTransactionVersion: 0 }))!;
}
