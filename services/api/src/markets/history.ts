// Price history from indexed swaps: the market account's recent signatures, each transaction's pm-AMM `swap`
// instructions (outer or CPI), and the trader's token balance deltas for the fill. A fill gives the trade's average
// price (fee-adjusted), plotted next to the index's price snapshots. Synced on demand per market, incrementally.
import bs58 from 'bs58';
import { PublicKey, type Connection, type VersionedTransactionResponse } from '@solana/web3.js';
import type { Repository, SwapRow } from '../db/repository.js';
import { decodeSwapInstruction, PM_AMM_PROGRAM_ID, SWAP_ACCOUNTS, SWAP_FEE_BPS, type SwapDirection } from '../sdk.js';

type Rpc = Pick<Connection, 'getSignaturesForAddress' | 'getTransaction'>;

export interface ParsedSwap extends Omit<SwapRow, 'slot' | 'blockTime' | 'signature'> {}

const FEE = 1 - SWAP_FEE_BPS / 10_000;

/** YES price implied by a fill; null for YES<->NO swaps or empty fills. */
export function impliedYesPrice(direction: SwapDirection, amountIn: bigint, amountOut: bigint): number | null {
  if (amountIn <= 0n || amountOut <= 0n) return null;
  const inN = Number(amountIn);
  const outN = Number(amountOut);
  let p: number;
  switch (direction) {
    case 'usdcToYes':
      p = (inN * FEE) / outN;
      break;
    case 'usdcToNo':
      p = 1 - (inN * FEE) / outN;
      break;
    case 'yesToUsdc':
      p = outN / FEE / inN;
      break;
    case 'noToUsdc':
      p = 1 - outN / FEE / inN;
      break;
    default:
      return null;
  }
  return Math.min(1, Math.max(0, Math.round(p * 1e6) / 1e6));
}

/** Every pm-AMM swap in a confirmed transaction, outer or inner (CPI, e.g. a Veiled private trade). */
export function extractSwaps(tx: VersionedTransactionResponse, pmAmm: string = PM_AMM_PROGRAM_ID): ParsedSwap[] {
  if (!tx.meta || tx.meta.err) return [];
  const msg = tx.transaction.message;
  const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
  const key = (i: number) => keys.get(i)?.toBase58() ?? '';
  const pre = new Map<number, bigint>();
  const post = new Map<number, bigint>();
  for (const b of tx.meta.preTokenBalances ?? []) pre.set(b.accountIndex, BigInt(b.uiTokenAmount.amount));
  for (const b of tx.meta.postTokenBalances ?? []) post.set(b.accountIndex, BigInt(b.uiTokenAmount.amount));
  const delta = (i: number) => (post.get(i) ?? 0n) - (pre.get(i) ?? 0n);

  const ixs: { programIdIndex: number; accounts: number[]; data: Uint8Array }[] = [];
  for (const c of msg.compiledInstructions) ixs.push({ programIdIndex: c.programIdIndex, accounts: c.accountKeyIndexes, data: c.data });
  for (const inner of tx.meta.innerInstructions ?? []) {
    for (const c of inner.instructions) ixs.push({ programIdIndex: c.programIdIndex, accounts: c.accounts, data: bs58.decode(c.data) });
  }

  const out: ParsedSwap[] = [];
  ixs.forEach((ix, n) => {
    if (key(ix.programIdIndex) !== pmAmm) return;
    const swap = decodeSwapInstruction(ix.data);
    if (!swap || ix.accounts.length < 9) return;
    const acct = (k: keyof typeof SWAP_ACCOUNTS) => ix.accounts[SWAP_ACCOUNTS[k]];
    const recv: Record<SwapDirection, number> = {
      usdcToYes: acct('userYes'),
      usdcToNo: acct('userNo'),
      yesToUsdc: acct('userCollateral'),
      noToUsdc: acct('userCollateral'),
      yesToNo: acct('userNo'),
      noToYes: acct('userYes'),
    };
    const got = delta(recv[swap.direction]);
    const amountOut = got > 0n ? got : 0n;
    out.push({
      ix: n,
      market: key(acct('market')),
      trader: key(acct('signer')),
      direction: swap.direction,
      amountIn: swap.amountIn.toString(),
      amountOut: amountOut.toString(),
      priceYes: impliedYesPrice(swap.direction, swap.amountIn, amountOut),
    });
  });
  return out;
}

export interface SwapHistoryOptions {
  cluster: string;
  rpc: Rpc;
  repo: Repository;
  maxTx: number;
  minIntervalMs?: number;
  log?: { warn(o: object, msg: string): void };
}

export class SwapHistory {
  private inflight = new Map<string, Promise<void>>();
  private lastSync = new Map<string, number>();

  constructor(private readonly opts: SwapHistoryOptions) {}

  /** Pulls new swaps of `market` since the last sync (at most `maxTx` transactions per call). */
  sync(market: string): Promise<void> {
    const running = this.inflight.get(market);
    if (running) return running;
    const last = this.lastSync.get(market) ?? 0;
    if (Date.now() - last < (this.opts.minIntervalMs ?? 15_000) || this.opts.maxTx === 0) return Promise.resolve();
    const p = this.doSync(market).finally(() => {
      this.inflight.delete(market);
      this.lastSync.set(market, Date.now());
    });
    this.inflight.set(market, p);
    return p;
  }

  private async doSync(market: string): Promise<void> {
    const cursorName = `swaps:${this.opts.cluster}:${market}`;
    const until = (await this.opts.repo.getCursor(cursorName)) ?? undefined;
    const sigs = await this.opts.rpc.getSignaturesForAddress(new PublicKey(market), { limit: this.opts.maxTx, until }, 'confirmed');
    const ok = sigs.filter((s) => !s.err);
    if (!sigs.length) return;
    const rows: SwapRow[] = [];
    // Single getTransaction calls, 4 at a time: public RPCs throttle JSON-RPC batches far harder than single calls.
    let failed = 0;
    let next = 0;
    const worker = async () => {
      while (next < ok.length) {
        const s = ok[next++];
        try {
          const tx = await this.opts.rpc.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
          if (!tx) continue;
          for (const w of extractSwaps(tx)) {
            if (w.market === market) rows.push({ ...w, signature: s.signature, slot: tx.slot, blockTime: tx.blockTime ?? null });
          }
        } catch {
          failed++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, ok.length) }, worker));
    await this.opts.repo.insertSwaps(this.opts.cluster, rows);
    // The cursor only moves when every transaction was read, so a throttled sync is retried next time.
    if (failed === 0) await this.opts.repo.setCursor(cursorName, sigs[0].signature);
    else this.opts.log?.warn({ market, failed, of: ok.length }, 'swap history partially synced (RPC errors)');
  }
}
