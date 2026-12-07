// Sends one keeper instruction: simulate (to size the compute-unit limit and to catch a doomed transaction for
// free), then sign, send and confirm with a fresh blockhash, with a priority fee. In dry-run mode it simulates and
// logs what it would send, and sends nothing. Every call fetches its own blockhash, so a retry is always a fresh
// transaction.
import {
  ComputeBudgetProgram, type Keypair, PublicKey, type RpcResponseAndContext, type SignatureResult,
  type SimulatedTransactionResponse, type TransactionInstruction, TransactionMessage, VersionedTransaction,
  type BlockhashWithExpiryBlockHeight, type SimulateTransactionConfig, type SendOptions,
  type BlockheightBasedTransactionConfirmationStrategy, type Commitment,
} from '@solana/web3.js';
import type { Fields, Logger } from './log.js';

/**
 * 'judge' and 'vote' are the AI agent's (evidence-judge.ts, ai-voter.ts), sent with the AI key; 'graduate' is the
 * launch crank's (launches.ts), sent with the keeper key.
 */
export type Action =
  | 'open' | 'settle' | 'cancel' | 'close' | 'judge' | 'vote' | 'claim_bond' | 'graduate' | 'team_vote' | 'finalize_votes' | 'team_claim_bond'
  | 'open_pot';

export interface SendRequest {
  action: Action;
  ix: TransactionInstruction;
  /** Instructions that run before `ix` in the same transaction: all of them land, or none does. */
  prefix?: TransactionInstruction[];
  /** Unix seconds after which the transaction is useless: confirmation is not awaited past it (plus a margin). */
  deadline?: number;
  /** Extra log fields (symbol, round, open_ts). */
  context?: Fields;
}

export type SendResult =
  | { ok: true; dryRun: false; signature: string; computeUnitLimit: number }
  | { ok: true; dryRun: true; computeUnitLimit: number | null; simulationError: string | null }
  | { ok: false; stage: 'simulate' | 'send' | 'confirm'; error: string; code: string | null; signature: string | null };

export interface Sender {
  readonly payer: PublicKey;
  send(req: SendRequest): Promise<SendResult>;
}

/** The part of web3.js's Connection the sender uses (tests stub it). */
export interface SenderConnection {
  getLatestBlockhash(commitment?: Commitment): Promise<BlockhashWithExpiryBlockHeight>;
  simulateTransaction(tx: VersionedTransaction, config?: SimulateTransactionConfig): Promise<RpcResponseAndContext<SimulatedTransactionResponse>>;
  sendRawTransaction(raw: Buffer | Uint8Array | number[], options?: SendOptions): Promise<string>;
  confirmTransaction(strategy: BlockheightBasedTransactionConfirmationStrategy, commitment?: Commitment): Promise<RpcResponseAndContext<SignatureResult>>;
}

export const MAX_COMPUTE_UNITS = 1_400_000;
/** Used when the RPC does not report `unitsConsumed`. */
export const FALLBACK_COMPUTE_UNITS = 200_000;

/** Limit = consumed × 1.2 + 1,000, within [5,000, 1,400,000] (the simulation already includes the budget ixs). */
export function computeUnitLimit(consumed: number | undefined): number {
  if (consumed === undefined || !Number.isFinite(consumed) || consumed <= 0) return FALLBACK_COMPUTE_UNITS;
  return Math.min(MAX_COMPUTE_UNITS, Math.max(5_000, Math.ceil(consumed * 1.2) + 1_000));
}

const ANCHOR_LOG = /Error Code: (\w+)\. Error Number: (\d+)/;

/** The Anchor error name from simulation logs, or from a confirmed `{ InstructionError: [i, { Custom: n }] }`. */
export function anchorErrorCode(logs: readonly string[] | null | undefined, err: unknown, names: ReadonlyMap<number, string>): string | null {
  for (const line of logs ?? []) {
    const m = ANCHOR_LOG.exec(line);
    if (m) return m[1]!;
  }
  if (err && typeof err === 'object' && 'InstructionError' in err) {
    const ie = (err as { InstructionError: unknown }).InstructionError;
    if (Array.isArray(ie) && ie[1] && typeof ie[1] === 'object' && 'Custom' in ie[1]) {
      const n = Number((ie[1] as { Custom: unknown }).Custom);
      return names.get(n) ?? `Custom(${n})`;
    }
  }
  return null;
}

const describe = (err: unknown): string => (typeof err === 'string' ? err : JSON.stringify(err));

export interface RpcSenderOptions {
  priorityFeeMicroLamports: number;
  dryRun: boolean;
  log: Logger;
  /** IDL error code → name. */
  errorNames: ReadonlyMap<number, string>;
  /** Unix seconds. */
  now?: () => number;
  /** Upper bound on waiting for one confirmation. */
  confirmTimeoutMs?: number;
}

export class RpcSender implements Sender {
  readonly payer: PublicKey;
  private readonly now: () => number;
  private readonly confirmTimeoutMs: number;

  constructor(
    private readonly conn: SenderConnection,
    private readonly signer: Keypair,
    private readonly o: RpcSenderOptions,
  ) {
    this.payer = signer.publicKey;
    this.now = o.now ?? (() => Math.floor(Date.now() / 1000));
    this.confirmTimeoutMs = o.confirmTimeoutMs ?? 60_000;
  }

  private message(req: SendRequest, units: number, blockhash: string) {
    const budget = [ComputeBudgetProgram.setComputeUnitLimit({ units })];
    if (this.o.priorityFeeMicroLamports > 0) {
      budget.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: this.o.priorityFeeMicroLamports }));
    }
    const instructions = [...budget, ...(req.prefix ?? []), req.ix];
    return new TransactionMessage({ payerKey: this.payer, recentBlockhash: blockhash, instructions }).compileToV0Message();
  }

  async send(req: SendRequest): Promise<SendResult> {
    const ctx = { action: req.action, ...req.context };
    let latest: BlockhashWithExpiryBlockHeight;
    try {
      latest = await this.conn.getLatestBlockhash('confirmed');
    } catch (e) {
      return { ok: false, stage: 'simulate', error: `blockhash: ${(e as Error).message}`, code: null, signature: null };
    }

    let sim: SimulatedTransactionResponse;
    try {
      const probe = new VersionedTransaction(this.message(req, MAX_COMPUTE_UNITS, latest.blockhash));
      sim = (await this.conn.simulateTransaction(probe, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' })).value;
    } catch (e) {
      return { ok: false, stage: 'simulate', error: (e as Error).message, code: null, signature: null };
    }
    const code = sim.err ? anchorErrorCode(sim.logs, sim.err, this.o.errorNames) : null;
    if (this.o.dryRun) {
      const units = sim.err ? null : computeUnitLimit(sim.unitsConsumed);
      this.o.log.info('dry run: would send', {
        ...ctx,
        program: req.ix.programId,
        accounts: req.ix.keys.map((k) => `${k.pubkey.toBase58()}${k.isSigner ? ' (signer)' : ''}${k.isWritable ? ' (writable)' : ''}`),
        data: Buffer.from(req.ix.data).toString('hex'),
        ...(req.prefix?.length ? { before: req.prefix.map((ix) => ({ program: ix.programId, data: Buffer.from(ix.data).toString('hex') })) } : {}),
        computeUnitLimit: units,
        priorityFeeMicroLamports: this.o.priorityFeeMicroLamports,
        simulation: sim.err ? { error: describe(sim.err), code, logs: (sim.logs ?? []).slice(-8) } : { ok: true, unitsConsumed: sim.unitsConsumed },
      });
      return { ok: true, dryRun: true, computeUnitLimit: units, simulationError: sim.err ? (code ?? describe(sim.err)) : null };
    }
    if (sim.err) {
      this.o.log.warn('simulation failed, not sent', { ...ctx, error: describe(sim.err), code, logs: (sim.logs ?? []).slice(-8) });
      return { ok: false, stage: 'simulate', error: describe(sim.err), code, signature: null };
    }

    const units = computeUnitLimit(sim.unitsConsumed);
    const tx = new VersionedTransaction(this.message(req, units, latest.blockhash));
    tx.sign([this.signer]);
    let signature: string;
    try {
      // Simulated just above; the RPC node rebroadcasts until the blockhash expires.
      signature = await this.conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    } catch (e) {
      this.o.log.warn('send failed', { ...ctx, error: (e as Error).message });
      return { ok: false, stage: 'send', error: (e as Error).message, code: null, signature: null };
    }

    // Wait at most confirmTimeoutMs, and not much past the deadline (at least 5 s, so a just-sent settle can land).
    const margin = req.deadline === undefined ? this.confirmTimeoutMs : Math.max(5_000, (req.deadline - this.now() + 15) * 1_000);
    const timeoutMs = Math.min(this.confirmTimeoutMs, margin);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const res = await this.conn.confirmTransaction(
        { signature, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight, abortSignal: abort.signal },
        'confirmed',
      );
      if (res.value.err) {
        const failed = anchorErrorCode(null, res.value.err, this.o.errorNames);
        this.o.log.warn('transaction failed on chain', { ...ctx, signature, error: describe(res.value.err), code: failed });
        return { ok: false, stage: 'confirm', error: describe(res.value.err), code: failed, signature };
      }
    } catch (e) {
      const msg = abort.signal.aborted ? `not confirmed within ${Math.round(timeoutMs / 1000)} s` : (e as Error).message;
      this.o.log.warn('confirmation failed', { ...ctx, signature, error: msg });
      return { ok: false, stage: 'confirm', error: msg, code: null, signature };
    } finally {
      clearTimeout(timer);
    }
    this.o.log.info('confirmed', { ...ctx, signature, computeUnitLimit: units, unitsConsumed: sim.unitsConsumed ?? null });
    return { ok: true, dryRun: false, signature, computeUnitLimit: units };
  }
}

/** IDL error code → name, for messages. */
export function errorNames(idl: { errors?: Array<{ code: number; name: string }> }): Map<number, string> {
  return new Map((idl.errors ?? []).map((e) => [e.code, e.name]));
}
