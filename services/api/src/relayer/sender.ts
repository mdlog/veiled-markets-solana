// Builds, simulates, sends and confirms the fee payer's v0 transactions. Simulate first, always: a reverted swap
// still burns ~0.6M CU of fees (spike README, gotcha 11). Sent with skipPreflight (already simulated) and
// rebroadcast until confirmed or the blockhash expires.
import {
  ComputeBudgetProgram,
  TransactionMessage,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type Connection,
  type Keypair,
  type TransactionInstruction,
} from '@solana/web3.js';

export const PACKET_DATA_SIZE = 1232;

type Rpc = Pick<
  Connection,
  'getLatestBlockhash' | 'simulateTransaction' | 'sendRawTransaction' | 'getSignatureStatuses' | 'getBlockHeight'
>;

export class SimulationFailed extends Error {
  constructor(
    readonly err: unknown,
    readonly logs: string[],
    readonly unitsConsumed: number | undefined,
  ) {
    super(describeFailure(err, logs));
  }
}

export class TxTooLarge extends Error {}
export class SendFailed extends Error {
  constructor(
    message: string,
    readonly signature: string,
    readonly onChainError?: unknown,
  ) {
    super(message);
  }
}

/** pm-AMM / Anchor / program error from the simulation, in words (custom error codes are named in relayer.ts). */
export function describeFailure(err: unknown, logs: string[]): string {
  const anchor = logs.map((l) => /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*)$/.exec(l)).find(Boolean);
  if (anchor) return `${anchor[1]} (${anchor[2]}): ${anchor[3]}`;
  const custom = JSON.stringify(err ?? null).match(/"Custom":(\d+)/);
  if (custom) return `custom program error ${custom[1]}`;
  return typeof err === 'string' ? err : JSON.stringify(err);
}

export interface BuiltTx {
  tx: VersionedTransaction;
  signature: string;
  size: number;
  lastValidBlockHeight: number;
}

/**
 * Transient RPC trouble (rate limits such as devnet's "429 Connection rate limits exceeded", dropped connections,
 * gateway errors). Read-only calls are retried; nothing has been sent when one of them fails.
 */
export function isTransientRpcError(e: unknown): boolean {
  const m = String((e as { message?: unknown } | null)?.message ?? e);
  return /\b(429|502|503|504)\b|too many requests|rate limit|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network error/i.test(m);
}

/** Retries an idempotent RPC read on transient errors: 0.5, 1, 2 s apart (4 attempts). */
export async function retryRpc<T>(fn: () => Promise<T>, attempts = 4, baseMs = 500): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i + 1 >= attempts || !isTransientRpcError(e)) throw e;
      await new Promise((r) => setTimeout(r, baseMs * 2 ** i));
    }
  }
}

export class TxSender {
  constructor(
    private readonly rpc: Rpc,
    private readonly payer: Keypair,
    private readonly opts: { priorityMicroLamports: number; confirmTimeoutSec: number; retryMs?: number },
  ) {}

  private get retryMs(): number {
    return this.opts.retryMs ?? 500;
  }

  async build(ixs: TransactionInstruction[], alts: AddressLookupTableAccount[], cuLimit: number): Promise<BuiltTx> {
    const { blockhash, lastValidBlockHeight } = await retryRpc(() => this.rpc.getLatestBlockhash('confirmed'), 4, this.retryMs);
    const budget = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimit }),
      ...(this.opts.priorityMicroLamports > 0 ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: this.opts.priorityMicroLamports })] : []),
    ];
    const msg = new TransactionMessage({
      payerKey: this.payer.publicKey,
      recentBlockhash: blockhash,
      instructions: [...budget, ...ixs],
    }).compileToV0Message(alts);
    const tx = new VersionedTransaction(msg);
    let size: number;
    try {
      tx.sign([this.payer]);
      size = tx.serialize().length;
    } catch (e) {
      throw new TxTooLarge(`transaction does not serialize: ${(e as Error).message}`);
    }
    if (size > PACKET_DATA_SIZE) throw new TxTooLarge(`transaction is ${size} bytes (limit ${PACKET_DATA_SIZE})`);
    const signature = bs58encode(tx.signatures[0]);
    return { tx, signature, size, lastValidBlockHeight };
  }

  async simulate(b: BuiltTx): Promise<{ unitsConsumed: number; logs: string[] }> {
    const res = await retryRpc(() => this.rpc.simulateTransaction(b.tx, { sigVerify: false, commitment: 'confirmed' }), 4, this.retryMs);
    const logs = res.value.logs ?? [];
    if (res.value.err) throw new SimulationFailed(res.value.err, logs, res.value.unitsConsumed);
    return { unitsConsumed: res.value.unitsConsumed ?? 0, logs };
  }

  /** Sends and waits for `confirmed`, rebroadcasting every 2 s; throws SendFailed on an on-chain error or expiry. */
  async sendAndConfirm(b: BuiltTx): Promise<{ signature: string; slot: number }> {
    const raw = b.tx.serialize();
    const deadline = Date.now() + this.opts.confirmTimeoutSec * 1000;
    let lastSend = 0;
    for (;;) {
      if (Date.now() - lastSend > 2_000) {
        lastSend = Date.now();
        await this.rpc.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
      }
      // Once sent, an RPC hiccup must not turn into a reported failure of a transaction that may still land: keep
      // polling until the deadline or the blockhash expiry.
      const st = (await this.rpc.getSignatureStatuses([b.signature]).catch(() => ({ value: [null] }))).value[0];
      if (st?.err) throw new SendFailed(`transaction failed on chain: ${JSON.stringify(st.err)}`, b.signature, st.err);
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return { signature: b.signature, slot: st.slot };
      if (Date.now() > deadline) throw new SendFailed('not confirmed before the timeout', b.signature);
      const height = await this.rpc.getBlockHeight('confirmed').catch(() => 0);
      if (height > b.lastValidBlockHeight) throw new SendFailed('blockhash expired before confirmation', b.signature);
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  /**
   * build → simulate → send. With `tune` (default) the CU limit is lowered to the simulation's +15%; without it the
   * transaction keeps `cuLimit`. Do not tune a pm-AMM swap: its accrual costs ~100k CU when the market was touched
   * in the same second and 450k–750k CU otherwise, so a simulation in the last trade's second under-budgets the
   * transaction that lands a second later (seen on localnet: a SELL simulated at 281k CU ran out at 323k).
   */
  async run(ixs: TransactionInstruction[], alts: AddressLookupTableAccount[], cuLimit: number, opts: { tune?: boolean } = {}) {
    const first = await this.build(ixs, alts, cuLimit);
    const sim = await this.simulate(first);
    const tuned = Math.min(1_400_000, Math.max(50_000, Math.ceil(sim.unitsConsumed * 1.15)));
    const built = (opts.tune ?? true) && tuned < cuLimit ? await this.build(ixs, alts, tuned) : first;
    const sent = await this.sendAndConfirm(built);
    return { ...sent, unitsConsumed: sim.unitsConsumed, size: built.size, cuLimit: built === first ? cuLimit : tuned };
  }
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function bs58encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = '1' + s;
  }
  return s;
}
