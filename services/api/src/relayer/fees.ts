// The relayer's fee: what one private action costs it in SOL, priced in micro-USDC at `solUsd` (fixed, or Pyth's
// SOL/USD: sol-price.ts), plus a margin; never below the program's min_fee or the operator floor. The fee is bound in the proof (extDataHash), so the client asks
// /v1/quote first and proves with that fee; /v1/relay then requires fee >= the quote at relay time.

export const LAMPORTS_PER_SOL = 1_000_000_000;
/**
 * Rent-exempt minimum for an account of `size` bytes at the original rate (3480 lamports/byte-year, 2 years). Only a
 * fallback, and an upper bound: the relayer prices rent at what the cluster charges (getMinimumBalanceForRentExemption),
 * which is lower on devnet and mainnet since their rent cuts.
 */
export const rentExempt = (size: number) => (128 + size) * 3480 * 2;
/** Nullifier PDA: 8-byte Anchor discriminator, no data (§5.1). */
export const NULLIFIER_BYTES = 8;
export const TOKEN_ACCOUNT_BYTES = 165;
export const NULLIFIER_RENT = rentExempt(NULLIFIER_BYTES);
export const TOKEN_ACCOUNT_RENT = rentExempt(TOKEN_ACCOUNT_BYTES);

export interface FeePolicy {
  solUsd: number;
  marginBps: number;
  priorityMicroLamports: number;
  cuLimit: number;
  /** Operator floor (micro-USDC). */
  minFee: bigint;
  /** The cluster's rent for one nullifier PDA and one token account (lamports); the original rate when absent. */
  nullifierRentLamports?: number;
  tokenAccountRentLamports?: number;
}

export interface FeeQuote {
  fee: bigint;
  lamports: number;
  breakdown: { signature: number; priority: number; nullifierRent: number; ataRent: number; marketRent: number };
  /** Rent the action locks for good: 2 nullifier PDAs, plus any token account or venue Market created (lamports). */
  rentLamports: number;
  /** Transaction fees: signatures + priority (lamports). */
  txFeeLamports: number;
  /** All of the above priced at solUsd, before the margin (micro-USDC); part of `fee`. */
  networkUsdc: bigint;
  /** The SOL/USD price the lamports were priced at (the quote's `sol_usd`). */
  solUsd: number;
}

/**
 * Lamports the relayer spends on one transact, and the fee that covers it. `cuLimit` overrides the policy's limit for
 * actions with their own (the venue actions, sender.ts `cuLimitFor`); `marketRentLamports` is the rent of an account the
 * transaction creates on top (MKT_CREATE's Market, read from the cluster with getMinimumBalanceForRentExemption).
 */
export function quoteRelayFee(
  p: FeePolicy,
  opts: { onchainMinFee?: bigint; createAtas?: number; ed25519Signatures?: number; cuLimit?: number; marketRentLamports?: number } = {},
): FeeQuote {
  // Base fee: 5000 lamports per transaction signature and per precompile (Ed25519) signature verified.
  const signature = 5_000 * (1 + (opts.ed25519Signatures ?? 0));
  const priority = Math.ceil(((opts.cuLimit ?? p.cuLimit) * p.priorityMicroLamports) / 1_000_000);
  const nullifierRent = 2 * (p.nullifierRentLamports ?? NULLIFIER_RENT);
  const ataRent = (opts.createAtas ?? 0) * (p.tokenAccountRentLamports ?? TOKEN_ACCOUNT_RENT);
  const marketRent = opts.marketRentLamports ?? 0;
  const lamports = signature + priority + nullifierRent + ataRent + marketRent;
  const usd = (lamports / LAMPORTS_PER_SOL) * p.solUsd;
  const networkUsdc = BigInt(Math.ceil(usd * 1_000_000));
  let fee = BigInt(Math.ceil(usd * (1 + p.marginBps / 10_000) * 1_000_000));
  if (fee < p.minFee) fee = p.minFee;
  if (opts.onchainMinFee !== undefined && fee < opts.onchainMinFee) fee = opts.onchainMinFee;
  return {
    fee,
    lamports,
    breakdown: { signature, priority, nullifierRent, ataRent, marketRent },
    rentLamports: nullifierRent + ataRent + marketRent,
    txFeeLamports: signature + priority,
    networkUsdc: networkUsdc > fee ? fee : networkUsdc,
    solUsd: p.solUsd,
  };
}
