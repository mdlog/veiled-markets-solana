// Builds getTransaction JSON-RPC results (encoding "json", legacy message) for the Veiled program, the way a
// validator returns them, and parses them through web3.js' own response parser (Connection with a replay fetch).
import bs58 from 'bs58';
import BN from 'bn.js';
import { Connection, Keypair, PublicKey, type VersionedTransactionResponse } from '@solana/web3.js';
import { EVENT_IX_TAG } from '../../../../packages/sdk/src/program/constants.js';
import { FIX_MARKET, PROGRAM_ID } from './fixtures.js';
import { coder, eventData, program, txLogs } from './program.js';

const b32 = (h: string) => [...Buffer.from(h, 'hex')];

export function leavesEvent(t: any, overrides: Record<string, unknown> = {}) {
  return {
    tree: t.args.tree_id ?? 0,
    index: new BN(t.insert.index),
    nf1: b32(t.nf1Hex),
    nf2: b32(t.nf2Hex),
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
      proof: b32(a.proof), root: b32(a.root), tree_id: a.tree_id ?? 0, change_commitment: b32(a.change_commitment), out_amount: new BN(a.out_amount),
      action: a.action, side: a.side, min_output: new BN(a.min_output), fee: new BN(a.fee), mint_owner_blind: b32(a.mint_owner_blind),
      reveal_origin: a.reveal_origin, origin_out: b32(a.origin_out), valid_until: new BN(a.valid_until),
      recipient: new PublicKey(a.recipient), new_memo: Buffer.from(a.new_memo, 'hex'), change_memo: Buffer.from(a.change_memo, 'hex'),
    },
  });
}

export function withdrawnEvent(t: any) {
  return { nf1: b32(t.nf1Hex), nf2: b32(t.nf2Hex), recipient: new PublicKey(t.args.recipient), amount: new BN((BigInt(t.args.out_amount) - BigInt(t.args.fee)).toString()), fee: new BN(t.args.fee) };
}

/** Events the program emits with emit_cpi! (ARCHITECTURE §12); the others are `emit!` log lines. */
export const CPI_EVENTS = new Set(['Deposited', 'Leaves', 'Withdrawn', 'Settled']);

/** Data of an emit_cpi! self-CPI: EVENT_IX_TAG ‖ discriminator ‖ borsh. */
export function cpiEventData(name: string, data: Record<string, unknown>): Buffer {
  return Buffer.concat([Buffer.from(EVENT_IX_TAG), Buffer.from(eventData(name, data), 'base64')]);
}

export interface RawTxOpts {
  slot: number;
  ixData: Buffer;
  events: { name: string; data: Record<string, unknown> }[];
  err?: unknown;
  truncated?: boolean;
  /** The event authority is loaded from a lookup table (v0 transaction), as the relayer sends it. */
  authorityFromAlt?: boolean;
  /** Make the self-CPIs carry the payer instead of the event authority as first account (forgery). */
  forgeAuthority?: boolean;
  /** Also put an EVENT_IX_TAG instruction at the top level (forgery). */
  topLevelEvent?: { name: string; data: Record<string, unknown> };
}

/** The JSON `result` of getTransaction. */
export function rawTx(o: RawTxOpts) {
  const payer = Keypair.generate().publicKey.toBase58();
  // CPI_EVENTS as self-CPIs, the rest as `emit!` log lines, as B's program does. Encoded with Anchor's BorshCoder
  // (helpers/program.ts), independently of the SDK decoder under test.
  const asCpi = (name: string) => CPI_EVENTS.has(name);
  let logs = txLogs(o.events.filter((e) => !asCpi(e.name)).map((e) => eventData(e.name, e.data)));
  if (o.truncated) logs = [...logs.slice(0, 4), 'Log truncated'];
  const inner = o.events
    .filter((e) => asCpi(e.name))
    .map((e) => ({ programIdIndex: 1, accounts: [o.forgeAuthority ? 0 : 2], data: bs58.encode(cpiEventData(e.name, e.data)), stackHeight: 2 }));
  const top = [{ programIdIndex: 1, accounts: [0], data: bs58.encode(o.ixData), stackHeight: null }];
  if (o.topLevelEvent) top.push({ programIdIndex: 1, accounts: [2], data: bs58.encode(cpiEventData(o.topLevelEvent.name, o.topLevelEvent.data)), stackHeight: null });
  return {
    slot: o.slot,
    blockTime: 1_800_000_000 + o.slot,
    version: o.authorityFromAlt ? 0 : 'legacy',
    transaction: {
      signatures: [bs58.encode(Buffer.alloc(64, o.slot % 256))],
      message: {
        // Index 2 is the event authority either way: the third static key, or the first loaded (readonly) address.
        accountKeys: o.authorityFromAlt ? [payer, PROGRAM_ID] : [payer, PROGRAM_ID, program.eventAuthorityPda.toBase58()],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: o.authorityFromAlt ? 1 : 2 },
        recentBlockhash: bs58.encode(Buffer.alloc(32, 7)),
        instructions: top,
        ...(o.authorityFromAlt
          ? { addressTableLookups: [{ accountKey: Keypair.generate().publicKey.toBase58(), writableIndexes: [], readonlyIndexes: [0] }] }
          : {}),
      },
    },
    meta: {
      err: o.err ?? null,
      status: o.err ? { Err: o.err } : { Ok: null },
      fee: 5000,
      preBalances: o.authorityFromAlt ? [10_000_000, 1] : [10_000_000, 1, 0],
      postBalances: o.authorityFromAlt ? [9_995_000, 1] : [9_995_000, 1, 0],
      innerInstructions: inner.length ? [{ index: 0, instructions: inner }] : [],
      logMessages: logs,
      preTokenBalances: [],
      postTokenBalances: [],
      rewards: [],
      loadedAddresses: { writable: [], readonly: o.authorityFromAlt ? [program.eventAuthorityPda.toBase58()] : [] },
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
