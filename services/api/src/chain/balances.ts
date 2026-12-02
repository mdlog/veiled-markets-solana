// GET /v1/wallet/:address/balances: SOL and the cluster's USDC (mUSDC on devnet) of one wallet, through the server's
// RPC so browsers do not hit the public devnet RPC's rate limits. Two reads per address (getBalance and the wallet's
// token accounts of that mint), cached for a few seconds, deduplicated while in flight, and bounded in entries. The
// address is public chain data; it is never logged (request logs carry the route pattern only).
import { PublicKey, type Connection } from '@solana/web3.js';

type Rpc = Pick<Connection, 'getBalance' | 'getTokenAccountsByOwner'>;

export interface WalletBalance {
  address: string;
  /** Lamports. */
  lamports: bigint;
  /** Raw units of `mint` over every token account the wallet owns for it (an ATA or others). */
  usdc: bigint;
  /** How many token accounts of the mint the wallet owns (0 = none yet). */
  usdcAccounts: number;
  mint: string;
  /** Unix seconds of the RPC read (cached answers keep it). */
  readAt: number;
}

/** SPL token account layout: mint (32) ‖ owner (32) ‖ amount u64 LE at 64. */
const AMOUNT_OFFSET = 64;

export class WalletBalances {
  private readonly cache = new Map<string, { at: number; v: WalletBalance }>();
  private readonly inflight = new Map<string, Promise<WalletBalance>>();

  constructor(
    private readonly rpc: Rpc,
    private readonly mint: PublicKey,
    private readonly opts: { ttlMs?: number; maxEntries?: number; now?: () => number } = {},
  ) {}

  private get ttl(): number {
    return this.opts.ttlMs ?? 10_000;
  }
  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  async get(owner: PublicKey): Promise<WalletBalance> {
    const key = owner.toBase58();
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < this.ttl) return hit.v;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.read(owner)
      .then((v) => {
        this.cache.delete(key);
        // Bounded: the oldest entry goes first (Map keeps insertion order).
        while (this.cache.size >= (this.opts.maxEntries ?? 10_000)) this.cache.delete(this.cache.keys().next().value as string);
        this.cache.set(key, { at: this.now(), v });
        return v;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async read(owner: PublicKey): Promise<WalletBalance> {
    const [lamports, tokens] = await Promise.all([
      this.rpc.getBalance(owner, 'confirmed'),
      this.rpc.getTokenAccountsByOwner(owner, { mint: this.mint }, 'confirmed'),
    ]);
    let usdc = 0n;
    for (const t of tokens.value) {
      const data = Buffer.from(t.account.data);
      if (data.length >= AMOUNT_OFFSET + 8) usdc += data.readBigUInt64LE(AMOUNT_OFFSET);
    }
    return {
      address: owner.toBase58(),
      lamports: BigInt(lamports),
      usdc,
      usdcAccounts: tokens.value.length,
      mint: this.mint.toBase58(),
      readAt: Math.floor(this.now() / 1000),
    };
  }
}
