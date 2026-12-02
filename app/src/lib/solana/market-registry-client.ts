// The market registry the create page and the dashboard keep in this browser: question text, outcome labels,
// transaction ids, thumbnails and IPFS CIDs, plus the helpers that read a market from the services API.
//
// NEAR-origin: the registry half of src/lib/aleo-client.ts (registerQuestionText, registerMarketTransaction,
// registerOutcomeLabels, setMarketThumbnailUrl, saveIPFSCid, getMarket, getCurrentBlockHeight, hashToField,
// getMappingValue, waitForMarketCreation, getTransactionUrl). On Solana markets are served by the services API, so
// the registry is only the local display data (the API carries each market's name).
import { devLog, devWarn } from '../logger';
import { invalidateViews } from './rpc';
import { getNearHeight, getNearMarket } from './chain';
import { txUrl } from './config';
import type { MarketData } from './market-client-types';
import { readConfig } from './api';

type Registry = Record<string, string | string[]>;

function localMap(key: string): Registry {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Registry) : {};
  } catch {
    return {};
  }
}

function persist(key: string, value: Registry) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    devWarn(`Failed to save ${key} to localStorage:`, e);
  }
}

const QUESTION_KEY = 'veiled_markets_questions';
const TX_KEY = 'veiled_markets_txs';
const LABELS_KEY = 'veiled_markets_outcome_labels';
const THUMB_KEY = 'veiled_markets_thumbnails';
const CID_KEY = 'veiled_markets_ipfs_cids';

let QUESTION_TEXT_MAP: Registry = localMap(QUESTION_KEY);
let MARKET_TX_MAP: Registry = localMap(TX_KEY);
let OUTCOME_LABELS_MAP: Registry = localMap(LABELS_KEY);
let MARKET_THUMBNAIL_MAP: Registry = localMap(THUMB_KEY);
let IPFS_CID_MAP: Registry = localMap(CID_KEY);

export function registerQuestionText(key: string, questionText: string): void {
  QUESTION_TEXT_MAP[key] = questionText;
  persist(QUESTION_KEY, QUESTION_TEXT_MAP);
}

export function getQuestionText(questionHash: string): string {
  const v = QUESTION_TEXT_MAP[questionHash];
  return typeof v === 'string' ? v : `Market with hash ${questionHash.slice(0, 12)}...`;
}

export function registerMarketTransaction(marketId: string, transactionId: string): void {
  MARKET_TX_MAP[marketId] = transactionId;
  persist(TX_KEY, MARKET_TX_MAP);
}

export function getMarketTransactionId(marketId: string): string | null {
  const v = MARKET_TX_MAP[marketId];
  return typeof v === 'string' ? v : null;
}

export function registerOutcomeLabels(key: string, labels: string[]): void {
  const filtered = labels.filter((l) => l.trim().length > 0);
  if (filtered.length === 0) return;
  OUTCOME_LABELS_MAP[key] = filtered;
  persist(LABELS_KEY, OUTCOME_LABELS_MAP);
}

export function getOutcomeLabels(key: string): string[] | null {
  const v = OUTCOME_LABELS_MAP[key];
  return Array.isArray(v) ? v : null;
}

export function setMarketThumbnailUrl(marketId: string, url: string): void {
  MARKET_THUMBNAIL_MAP[marketId] = url;
  persist(THUMB_KEY, MARKET_THUMBNAIL_MAP);
}

export function getMarketThumbnailUrl(marketId: string): string | null {
  const v = MARKET_THUMBNAIL_MAP[marketId];
  return typeof v === 'string' ? v : null;
}

export function saveIPFSCid(key: string, cid: string): void {
  IPFS_CID_MAP[key] = cid;
  persist(CID_KEY, IPFS_CID_MAP);
}

export function getIPFSCid(key: string): string | null {
  const v = IPFS_CID_MAP[key];
  return typeof v === 'string' ? v : null;
}

/** Every market on the cluster, with its metadata registered. */
export async function initializeMarketIds(): Promise<void> {
  const { listNearMarkets } = await import('./chain');
  const markets = await listNearMarkets().catch((err) => {
    devWarn('[Markets] Market list unavailable, keeping the cached ids:', err);
    return [];
  });
  for (const m of markets) {
    QUESTION_TEXT_MAP[m.id] = (JSON.parse(m.metadata) as { q?: string }).q ?? m.id;
    MARKET_TX_MAP[m.id] = m.question_hash;
  }
  persist(QUESTION_KEY, QUESTION_TEXT_MAP);
  persist(TX_KEY, MARKET_TX_MAP);
  devLog(`[Markets] Initialized ${markets.length} markets`);
}

/** The chain's clock as a tick (unix seconds / 4). */
export const getCurrentBlockHeight = getNearHeight;

/** A transaction's explorer page (Solana Explorer, this cluster). */
export const getTransactionUrl = (transactionId: string): string => txUrl(transactionId);

/** A question's hash: a stable field element of its text (the registry key). */
export async function hashToField(input: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
  let n = 0n;
  for (const b of digest) n = (n << 8n) | BigInt(b);
  return (n % 21888242871839275222246405745257275088548364400416034343698204186575808495617n).toString();
}

/** A named value of the program's config, in the shape the pages ask for. */
export async function getMappingValue<T>(name: string, key: string, _programId?: string): Promise<T | null> {
  const cfg = await readConfig().catch(() => null);
  if (!cfg) return null;
  if (name === 'governance_values' || name === 'balances') return null;
  void key;
  return null as T | null;
}

/** A market by id, from the API. */
export async function getMarket(marketId: string): Promise<MarketData | null> {
  const m = await getNearMarket(marketId).catch(() => null);
  if (!m) return null;
  return {
    id: m.id,
    creator: m.creator,
    resolver: m.resolver,
    question_hash: m.question_hash,
    category: m.category,
    num_outcomes: m.num_outcomes,
    deadline: BigInt(m.deadline),
    resolution_deadline: BigInt(m.resolution_deadline),
    status: m.status,
    created_at: BigInt(m.created_at),
    token_type: m.token_type,
    parlay_leg: m.parlay_leg === true,
  };
}

/** Waits for the market a creation transaction made. Creation is a venue feature here: nothing is found. */
export async function waitForMarketCreation(
  _txId: string | 'scan',
  _questionHash: string,
  _question: string,
  _attempts?: number,
  _delayMs?: number,
  _programId?: string,
): Promise<{ marketId: string; transactionId: string } | null> {
  return null;
}

/** Forget the cached market reads (after a market changes). */
export function invalidateMarketReads(): void {
  invalidateViews('market:');
}
