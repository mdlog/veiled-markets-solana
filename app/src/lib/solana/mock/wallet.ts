// The demo wallet's public balances (?source=mock): what GET /v1/wallet/:address/balances answers on devnet, simulated
// in this browser. Every demo wallet starts with 1,000 mUSDC and 2 SOL; a demo deposit moves mUSDC out (and pays the
// deposit fee in SOL), a demo withdrawal moves it back.
import { mockChain } from './chain';

/** A demo wallet's starting public balances. */
export const MOCK_WALLET_USDC = 1_000_000_000n;
export const MOCK_WALLET_LAMPORTS = 2_000_000_000n;
/** The demo deposit's network fee (the signature fee plus the compute-budget price, rounded). */
export const MOCK_DEPOSIT_FEE_LAMPORTS = 10_000n;

export function mockWalletBalances(address: string): { lamports: bigint; usdc: bigint; usdcAccount: boolean } {
  let usdc = MOCK_WALLET_USDC;
  let lamports = MOCK_WALLET_LAMPORTS;
  for (const e of mockChain.get().poolEvents) {
    if (e.wallet !== address) continue;
    if (e.kind === 'deposit') {
      usdc -= BigInt(e.amount);
      lamports -= MOCK_DEPOSIT_FEE_LAMPORTS;
    } else if (e.kind === 'withdraw') usdc += BigInt(e.amount);
  }
  return { lamports, usdc: usdc > 0n ? usdc : 0n, usdcAccount: true };
}
