// Read-only RPC helpers for pm-AMM markets and outcome-token holders. They take a structural subset of web3.js
// `Connection`, so any copy of web3.js (or a test double) works.
import { PublicKey, type AccountInfo, type Commitment, type GetProgramAccountsFilter } from '@solana/web3.js';
import {
  MARKET_ACCOUNT_SIZE,
  MARKET_DISCRIMINATOR,
  MARKET_OFFSETS,
  PM_AMM_PROGRAM_ID,
  PM_AMM_SEEDS,
  TOKEN_PROGRAM_ID,
} from './constants.js';
import { decodeMarket, isMarketAccount, type PmAmmMarket } from './layout.js';

export interface RpcLike {
  getProgramAccounts(
    programId: PublicKey,
    config?: { commitment?: Commitment; filters?: GetProgramAccountsFilter[]; dataSlice?: { offset: number; length: number } },
  ): Promise<readonly { pubkey: PublicKey; account: AccountInfo<Buffer> }[]>;
  getMultipleAccountsInfo(keys: PublicKey[], commitment?: Commitment): Promise<(AccountInfo<Buffer> | null)[]>;
}

type Key = PublicKey | string;
const pk = (k: Key): PublicKey => (typeof k === 'string' ? new PublicKey(k) : k);

// Minimal base58 for memcmp filters (avoids a bs58 dependency here).
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes: Uint8Array): string {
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

export interface ListMarketsOptions {
  programId?: Key;
  /** Only markets with this collateral mint (e.g. the cluster's USDC). */
  collateralMint?: Key;
  /** Include legs of multi-outcome groups (each leg is itself a binary market). Default true. */
  includeGroupLegs?: boolean;
  commitment?: Commitment;
}

/** Every current-layout pm-AMM market on the cluster (one getProgramAccounts call). */
export async function listMarkets(conn: RpcLike, opts: ListMarketsOptions = {}): Promise<PmAmmMarket[]> {
  const filters: GetProgramAccountsFilter[] = [
    { dataSize: MARKET_ACCOUNT_SIZE },
    { memcmp: { offset: 0, bytes: base58(MARKET_DISCRIMINATOR) } },
  ];
  if (opts.collateralMint) {
    filters.push({ memcmp: { offset: MARKET_OFFSETS.collateralMint, bytes: pk(opts.collateralMint).toBase58() } });
  }
  const res = await conn.getProgramAccounts(pk(opts.programId ?? PM_AMM_PROGRAM_ID), {
    commitment: opts.commitment ?? 'confirmed',
    filters,
  });
  const out: PmAmmMarket[] = [];
  for (const { pubkey, account } of res) {
    if (!isMarketAccount(account.data)) continue;
    const m = decodeMarket(pubkey.toBase58(), account.data);
    if (opts.includeGroupLegs === false && m.group) continue;
    out.push(m);
  }
  return out;
}

/** One market, or null when the account does not exist or is not a current-layout market. */
export async function readMarket(conn: RpcLike, market: Key, opts: { programId?: Key; commitment?: Commitment } = {}) {
  const [m] = await readMarkets(conn, [market], opts);
  return m;
}

/** Many markets in batches of 100 accounts per RPC call; null for addresses that are not pm-AMM markets. */
export async function readMarkets(
  conn: RpcLike,
  markets: Key[],
  opts: { programId?: Key; commitment?: Commitment } = {},
): Promise<(PmAmmMarket | null)[]> {
  const owner = pk(opts.programId ?? PM_AMM_PROGRAM_ID);
  const keys = markets.map(pk);
  const out: (PmAmmMarket | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const batch = keys.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(batch, opts.commitment ?? 'confirmed');
    infos.forEach((info, j) => {
      out.push(info && info.owner.equals(owner) && isMarketAccount(info.data) ? decodeMarket(batch[j].toBase58(), info.data) : null);
    });
  }
  return out;
}

export interface TokenHolder {
  /** Token account address. */
  account: string;
  /** Wallet (or program PDA) that owns the token account. */
  owner: string;
  /** Raw amount (outcome tokens have 6 decimals). */
  amount: bigint;
}

/** Decodes the SPL token account fields we need: mint (0..32), owner (32..64), amount (64..72). */
export function decodeTokenAccount(data: Uint8Array): { mint: string; owner: string; amount: bigint } {
  if (data.length < 72) throw new Error('not a token account');
  return {
    mint: new PublicKey(data.subarray(0, 32)).toBase58(),
    owner: new PublicKey(data.subarray(32, 64)).toBase58(),
    amount: new DataView(data.buffer, data.byteOffset + 64, 8).getBigUint64(0, true),
  };
}

/**
 * All non-empty token accounts of `mint` (getProgramAccounts on the Token program, filtered by mint, sliced to
 * owner + amount). Sorted by amount, largest first.
 */
export async function tokenHolders(conn: RpcLike, mint: Key, commitment: Commitment = 'confirmed'): Promise<TokenHolder[]> {
  const res = await conn.getProgramAccounts(new PublicKey(TOKEN_PROGRAM_ID), {
    commitment,
    filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: pk(mint).toBase58() } }],
    dataSlice: { offset: 32, length: 40 },
  });
  const out: TokenHolder[] = [];
  for (const { pubkey, account } of res) {
    const d = account.data;
    if (d.length < 40) continue;
    const amount = new DataView(d.buffer, d.byteOffset + 32, 8).getBigUint64(0, true);
    if (amount === 0n) continue;
    out.push({ account: pubkey.toBase58(), owner: new PublicKey(d.subarray(0, 32)).toBase58(), amount });
  }
  return out.sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
}

// ---- PDAs (pm-AMM IDL seeds) ----

const seed = (s: string) => new TextEncoder().encode(s);

export function deriveMarketPda(marketId: bigint | number, programId: Key = PM_AMM_PROGRAM_ID): string {
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, BigInt(marketId), true);
  return PublicKey.findProgramAddressSync([seed(PM_AMM_SEEDS.market), id], pk(programId))[0].toBase58();
}

function marketChild(s: string, market: Key, programId: Key): string {
  return PublicKey.findProgramAddressSync([seed(s), pk(market).toBytes()], pk(programId))[0].toBase58();
}
export const deriveYesMint = (market: Key, programId: Key = PM_AMM_PROGRAM_ID) => marketChild(PM_AMM_SEEDS.yesMint, market, programId);
export const deriveNoMint = (market: Key, programId: Key = PM_AMM_PROGRAM_ID) => marketChild(PM_AMM_SEEDS.noMint, market, programId);
export const deriveMarketVault = (market: Key, programId: Key = PM_AMM_PROGRAM_ID) => marketChild(PM_AMM_SEEDS.vault, market, programId);
