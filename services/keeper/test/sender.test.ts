// RpcSender against a stubbed connection: compute-unit limit from the simulation, the priority fee, signing,
// confirmation, Anchor error names, dry run, fresh blockhashes and the bounded confirmation wait. No network.
import { createPublicKey, verify } from 'node:crypto';
import {
  ComputeBudgetInstruction, ComputeBudgetProgram, Keypair, PublicKey, type SignatureResult, type SimulatedTransactionResponse,
  TransactionMessage, VersionedTransaction, type BlockheightBasedTransactionConfirmationStrategy,
} from '@solana/web3.js';
import { beforeEach, describe, expect, test } from 'vitest';
import { memoryLogger } from '../src/log.js';
import {
  FALLBACK_COMPUTE_UNITS, MAX_COMPUTE_UNITS, RpcSender, type SenderConnection, computeUnitLimit, errorNames,
} from '../src/sender.js';
import { VENUE_IDL, Venue } from '../src/venue.js';

const venue = new Venue(new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'));
const NAMES = errorNames(VENUE_IDL as { errors?: Array<{ code: number; name: string }> });

class StubConn implements SenderConnection {
  blockhashes: string[] = [];
  sims: VersionedTransaction[] = [];
  sent: VersionedTransaction[] = [];
  confirms = 0;
  simResult: SimulatedTransactionResponse = { err: null, logs: ['Program log: ok'], unitsConsumed: 17_494 };
  confirmResult: SignatureResult = { err: null };
  hang = false;

  async getLatestBlockhash() {
    const blockhash = Keypair.generate().publicKey.toBase58();
    this.blockhashes.push(blockhash);
    return { blockhash, lastValidBlockHeight: 1_000 };
  }
  async simulateTransaction(tx: VersionedTransaction) {
    this.sims.push(tx);
    return { context: { slot: 1 }, value: this.simResult };
  }
  async sendRawTransaction(raw: Buffer | Uint8Array | number[]) {
    const tx = VersionedTransaction.deserialize(Uint8Array.from(raw as Uint8Array));
    this.sent.push(tx);
    return `sig${this.sent.length}`;
  }
  async confirmTransaction(strategy: BlockheightBasedTransactionConfirmationStrategy) {
    this.confirms++;
    if (this.hang) {
      await new Promise<void>((_r, reject) => strategy.abortSignal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    return { context: { slot: 2 }, value: this.confirmResult };
  }
}

const payer = Keypair.generate();
let conn: StubConn;
let log: ReturnType<typeof memoryLogger>;
const ix = () => venue.settleRound({ round: Keypair.generate().publicKey, priceAccount: Keypair.generate().publicKey });
const sender = (over: Partial<ConstructorParameters<typeof RpcSender>[2]> = {}) =>
  new RpcSender(conn, payer, { priorityFeeMicroLamports: 10_000, dryRun: false, log, errorNames: NAMES, ...over });
const decompile = (tx: VersionedTransaction) => TransactionMessage.decompile(tx.message).instructions;

beforeEach(() => {
  conn = new StubConn();
  log = memoryLogger();
});

describe('RpcSender', () => {
  test('sizes the compute-unit limit from the simulation, sets the priority fee, signs, sends and confirms', async () => {
    const theIx = ix();
    const res = await sender().send({ action: 'settle', ix: theIx });
    expect(res).toEqual({ ok: true, dryRun: false, signature: 'sig1', computeUnitLimit: 21_993 });
    expect(conn.sims).toHaveLength(1);
    expect(conn.sent).toHaveLength(1);
    expect(conn.confirms).toBe(1);

    // The probe asked for the maximum; the sent transaction carries the measured limit.
    const probe = decompile(conn.sims[0]!);
    expect(ComputeBudgetInstruction.decodeSetComputeUnitLimit(probe[0]!).units).toBe(MAX_COMPUTE_UNITS);
    const [limit, price, call] = decompile(conn.sent[0]!);
    expect(limit!.programId.equals(ComputeBudgetProgram.programId)).toBe(true);
    expect(ComputeBudgetInstruction.decodeSetComputeUnitLimit(limit!).units).toBe(21_993);
    expect(ComputeBudgetInstruction.decodeSetComputeUnitPrice(price!).microLamports).toBe(10_000n);
    expect(call!.programId.equals(theIx.programId)).toBe(true);
    expect(Buffer.from(call!.data)).toEqual(Buffer.from(theIx.data));
    expect(call!.keys.map((k) => k.pubkey.toBase58())).toEqual(theIx.keys.map((k) => k.pubkey.toBase58()));

    // Fee payer = the keeper, and its signature verifies over the message.
    const tx = conn.sent[0]!;
    expect(tx.message.staticAccountKeys[0]!.equals(payer.publicKey)).toBe(true);
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(payer.publicKey.toBytes()).toString('base64url') }, format: 'jwk' });
    expect(verify(null, tx.message.serialize(), key, tx.signatures[0]!)).toBe(true);
    expect(log.entries.some((e) => e.msg === 'confirmed' && e.fields.signature === 'sig1')).toBe(true);
  });

  test('a simulation failure sends nothing and names the Anchor error', async () => {
    conn.simResult = {
      err: { InstructionError: [2, { Custom: 6056 }] },
      logs: ['Program log: AnchorError occurred. Error Code: TurboRoundExists. Error Number: 6056. Error Message: round exists.'],
      unitsConsumed: 9_000,
    };
    const res = await sender().send({ action: 'open', ix: ix() });
    expect(res).toMatchObject({ ok: false, stage: 'simulate', code: 'TurboRoundExists', signature: null });
    expect(conn.sent).toHaveLength(0);
  });

  test('a transaction that fails on chain is reported with the IDL error name', async () => {
    conn.confirmResult = { err: { InstructionError: [2, { Custom: 6063 }] } };
    const res = await sender().send({ action: 'settle', ix: ix() });
    expect(res).toMatchObject({ ok: false, stage: 'confirm', code: 'TurboWindowClosed', signature: 'sig1' });
  });

  test('dry run: simulates and logs what it would send, sends nothing', async () => {
    const theIx = ix();
    const res = await sender({ dryRun: true }).send({ action: 'settle', ix: theIx, context: { symbol: 'SOL' } });
    expect(res).toEqual({ ok: true, dryRun: true, computeUnitLimit: 21_993, simulationError: null });
    expect(conn.sent).toHaveLength(0);
    expect(conn.confirms).toBe(0);
    const entry = log.entries.find((e) => e.msg === 'dry run: would send')!;
    expect(entry.fields).toMatchObject({ action: 'settle', symbol: 'SOL', data: Buffer.from(theIx.data).toString('hex'), computeUnitLimit: 21_993 });
    expect((entry.fields.accounts as string[])[0]).toMatch(/\(writable\)$/);
  });

  test('every send fetches a fresh blockhash', async () => {
    const s = sender();
    await s.send({ action: 'settle', ix: ix() });
    await s.send({ action: 'settle', ix: ix() });
    expect(conn.blockhashes).toHaveLength(2);
    expect(conn.sent[0]!.message.recentBlockhash).toBe(conn.blockhashes[0]);
    expect(conn.sent[1]!.message.recentBlockhash).toBe(conn.blockhashes[1]);
    expect(conn.blockhashes[0]).not.toBe(conn.blockhashes[1]);
  });

  test('confirmation is not awaited forever', async () => {
    conn.hang = true;
    const res = await sender({ confirmTimeoutMs: 50 }).send({ action: 'settle', ix: ix() });
    expect(res).toMatchObject({ ok: false, stage: 'confirm', signature: 'sig1' });
    expect((res as { error: string }).error).toMatch(/not confirmed within/);
  });

  test('a prefix runs before the instruction in the one transaction, simulated together', async () => {
    const settle = ix();
    const open = venue.openRound({ opener: payer.publicKey, symbol: 'SOL', openTs: 1_800_000_300, priceAccount: Keypair.generate().publicKey });
    await sender().send({ action: 'open', prefix: [settle], ix: open });
    for (const tx of [conn.sims[0]!, conn.sent[0]!]) {
      const [, , first, second] = decompile(tx);
      expect(Buffer.from(first!.data)).toEqual(Buffer.from(settle.data));
      expect(Buffer.from(second!.data)).toEqual(Buffer.from(open.data));
    }
    expect(conn.sent).toHaveLength(1);
  });

  test('no priority fee instruction when the fee is 0', async () => {
    await sender({ priorityFeeMicroLamports: 0 }).send({ action: 'close', ix: ix() });
    const ixs = decompile(conn.sent[0]!);
    expect(ixs).toHaveLength(2);
    expect(ComputeBudgetInstruction.decodeInstructionType(ixs[0]!)).toBe('SetComputeUnitLimit');
  });
});

test('computeUnitLimit: 1.2 × consumed + 1,000, bounded, with a fallback', () => {
  expect(computeUnitLimit(17_494)).toBe(21_993);
  expect(computeUnitLimit(1)).toBe(5_000);
  expect(computeUnitLimit(2_000_000)).toBe(MAX_COMPUTE_UNITS);
  expect(computeUnitLimit(undefined)).toBe(FALLBACK_COMPUTE_UNITS);
  expect(computeUnitLimit(0)).toBe(FALLBACK_COMPUTE_UNITS);
});
