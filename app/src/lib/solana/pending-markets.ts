// Markets whose creation this tab sent but whose id it has not seen yet.
//
// NEAR-origin: the pending-market bookkeeping of src/lib/aleo-client.ts (kept whole: it is local storage and the
// market registry, not chain calls). Creating a market is a venue feature this deployment does not serve yet, so
// nothing is pending in practice and the dashboard shows no banner. The one chain step (finding the market a
// transaction created) is Solana's: a market's page is its address, and the executor's createdMarketFor knows the
// ones this tab made.
import { devLog, devWarn } from '../logger';
import { createdMarketFor } from './executor';

const STORAGE_KEY = 'veiled_markets_pending';
const MAX_PENDING_RETRIES = 10;
const MAX_PENDING_RETRIES_BEFORE_REMOVE = 15;
/** A pending entry older than this is dropped. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PendingMarket {
  questionHash: string;
  questionText: string;
  /** Wallet event id or Solana signature */
  transactionId: string;
  programId?: string;
  tokenType?: 'NEAR' | 'USDCX' | 'USAD';
  createdAt: number;
  retryCount?: number;
  status?: 'pending' | 'scanning' | 'likely_failed';
}

export interface PendingMarketInfo {
  count: number;
  questions: string[];
  statuses: Array<'pending' | 'scanning' | 'likely_failed'>;
  retryCounts: number[];
}

const read = (): PendingMarket[] => {
  if (typeof window === 'undefined') return [];
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? (JSON.parse(saved) as PendingMarket[]) : [];
  } catch {
    return [];
  }
};
const write = (list: PendingMarket[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked */
  }
};

export function savePendingMarket(pending: PendingMarket): void {
  if (typeof window === 'undefined') return;
  const list = read();
  const i = list.findIndex((p) => p.questionHash === pending.questionHash);
  const entry: PendingMarket = { ...pending, retryCount: 0, status: 'pending' };
  if (i >= 0) list[i] = entry;
  else list.push(entry);
  write(list);
  devLog('[Pending] Saved pending market:', pending.questionHash.slice(0, 20) + '...');
}

export function removePendingMarket(questionHash: string): void {
  write(read().filter((p) => p.questionHash !== questionHash));
}

/** Updates a pending market's transaction id once the wallet resolves the real signature. */
export function updatePendingMarketTxId(questionHash: string, resolvedTxId: string): void {
  const list = read();
  const entry = list.find((p) => p.questionHash === questionHash);
  if (!entry || entry.transactionId === resolvedTxId) return;
  entry.transactionId = resolvedTxId;
  write(list);
}

export function clearPendingMarkets(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(STORAGE_KEY);
}

export function hasPendingMarkets(): boolean {
  return read().length > 0;
}

export function getPendingMarketsInfo(): PendingMarketInfo {
  const list = read();
  return {
    count: list.length,
    questions: list.map((p) => p.questionText),
    statuses: list.map((p) => p.status ?? 'pending'),
    retryCounts: list.map((p) => p.retryCount ?? 0),
  };
}

/**
 * Resolves pending markets: an entry the executor knows the market of is dropped and its id returned; entries older
 * than a day, or retried too often, are removed. Returns the resolved market ids.
 */
export async function resolvePendingMarkets(): Promise<string[]> {
  const list = read();
  if (list.length === 0) return [];
  const cutoff = Date.now() - MAX_AGE_MS;
  const active = list.filter((p) => {
    if (p.createdAt < cutoff) return false;
    return (p.retryCount ?? 0) < MAX_PENDING_RETRIES_BEFORE_REMOVE;
  });
  const resolved: string[] = [];
  for (const p of active) {
    const marketId = createdMarketFor(p.questionHash);
    if (marketId) {
      resolved.push(marketId);
      continue;
    }
    p.retryCount = (p.retryCount ?? 0) + 1;
    if (p.retryCount >= MAX_PENDING_RETRIES) p.status = 'likely_failed';
  }
  write(active.filter((p) => !resolved.includes(createdMarketFor(p.questionHash) ?? '')));
  if (active.length !== list.length) devWarn('[Pending] Dropped expired or exhausted entries');
  return resolved;
}
