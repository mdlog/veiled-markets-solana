/**
 * Network costs of one private action, mirroring services/api/src/relayer/fees.ts: every action creates two nullifier
 * accounts whose rent is not recovered (ARCHITECTURE decisions, 2 Dec). The relayer pays it in SOL and charges it
 * back in USDC inside its fee.
 */
export const LAMPORTS_PER_SOL = 1_000_000_000
/** Rent-exempt minimum for an account of `size` bytes. */
export const rentExempt = (size: number) => (128 + size) * 3480 * 2
/** Nullifier PDA: an 8-byte discriminator and no data. */
export const NULLIFIER_RENT_LAMPORTS = rentExempt(8)
/** Two nullifier accounts per action, about 0.0019 SOL. */
export const ACTION_RENT_LAMPORTS = 2 * NULLIFIER_RENT_LAMPORTS

/** The relayer's default policy (services/api .env.example), used to price fees in the demo pool. */
const DEMO_POLICY = { solUsd: 150, marginBps: 2_000, signatureLamports: 5_000, priorityLamports: 28_000 }

/** Demo relayer fee, micro-USDC: total (bound as `fee`), and the part that repays rent and transaction fees. */
export function demoRelayerFee(): { fee: number; networkFee: number; txLamports: number } {
  const usd = (lamports: number) => (lamports / LAMPORTS_PER_SOL) * DEMO_POLICY.solUsd
  const txLamports = DEMO_POLICY.signatureLamports + DEMO_POLICY.priorityLamports
  const lamports = txLamports + ACTION_RENT_LAMPORTS
  return {
    fee: Math.ceil(usd(lamports) * (1 + DEMO_POLICY.marginBps / 10_000) * 1_000_000),
    networkFee: Math.ceil(usd(lamports) * 1_000_000),
    txLamports,
  }
}

/** 0.0019 SOL; small amounts keep their significant digits (0.000033 SOL). */
export function formatSol(lamports: number): string {
  const sol = lamports / LAMPORTS_PER_SOL
  const digits = sol >= 0.001 || sol === 0 ? 4 : 6
  return `${sol.toFixed(digits)} SOL`
}

/**
 * How one action's relayer fee splits, once capped (F-01). The relayer's network costs (rent and transaction fees,
 * paid in SOL) can exceed the capped fee on devnet's cheap markets; the part above the cap is not charged.
 */
export function feeParts(networkCost: number, fee: number): { charged: number; margin: number; uncharged: number } {
  const charged = Math.min(Math.max(networkCost, 0), fee)
  return { charged, margin: fee - charged, uncharged: Math.max(networkCost - fee, 0) }
}
