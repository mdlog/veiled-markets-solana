// The wallet side of the store: balances, the shared wallet types, and a manager over the Solana wallet adapter.
//
// NEAR-origin: src/lib/wallet.ts. On NEAR this file held the Aleo adapters (Leo, Fox, Soter, Shield, Puzzle). On
// Solana the adapter is Wallet Standard (./wallet-bridge.tsx, ./wallet-store.ts), so only the balance reads and the
// manager the store calls are kept. Public balances (SOL and the pool's mUSDC) are read from the services API,
// GET /v1/wallet/:address/balances (the only route a wallet address is sent to besides the deposit screening); in demo
// mode (?source=mock) from the demo wallet (mock/wallet.ts).
import { createApi, toDataError } from './api';
import { USDC_MINT } from './config';
import { isMockData } from './mode';
import { mockWalletBalances } from './mock/wallet';
import { cachedView, invalidateViews } from './rpc';
import { walletStore } from './wallet-store';

export type NetworkType = 'devnet' | 'mainnet' | 'testnet';

/** The wallet kinds the store names. On Solana a wallet is identified by its adapter's name (./wallet-store). */
export type WalletType = 'solana' | 'phantom' | 'solflare' | 'backpack' | 'metamask';

export interface WalletAccount {
  address: string;
  network: NetworkType;
}

/** The balance slots the NEAR UI reads. Solana has one collateral, USDC: it fills the USDC slot. */
export interface WalletBalance {
  public: bigint;
  private: bigint;
  usdcxPublic: bigint;
  usdcxPrivate: bigint;
  usadPublic: bigint;
  usadPrivate: bigint;
}

export const EMPTY_BALANCE: WalletBalance = { public: 0n, private: 0n, usdcxPublic: 0n, usdcxPrivate: 0n, usadPublic: 0n, usadPrivate: 0n };

const api = createApi();

/** The wallet's public balances as the API reads them (cached 10 s there, 5 s here). */
export interface PublicBalances {
  /** Lamports. */
  lamports: bigint;
  /** mUSDC (the pool's collateral), micro units, over all the wallet's token accounts of the mint. */
  usdc: bigint;
  /** False when the wallet has no token account for the mint yet. */
  usdcAccount: boolean;
}

export function readPublicBalances(address: string): Promise<PublicBalances> {
  if (isMockData()) return Promise.resolve(mockWalletBalances(address));
  return cachedView(`wallet:${address}`, 5000, async () => {
    try {
      const b = await api.walletBalances(address);
      return { lamports: BigInt(b.sol), usdc: BigInt(b.usdc), usdcAccount: b.usdc_account };
    } catch (e) {
      throw toDataError(e, `/v1/wallet/${address}/balances`);
    }
  });
}

/** Forget a wallet's cached public balances (after a deposit or a withdrawal). */
export function invalidatePublicBalances(address?: string): void {
  invalidateViews(address ? `wallet:${address}` : 'wallet:');
}

/** Lamports per micro-SOL: the store keeps the native balance in 6-decimal micro units, as the NEAR UI did. */
export const LAMPORTS_PER_MICRO_SOL = 1000n;

/**
 * SOL balance in micro-SOL (lamports / 1000, truncated): the native balance the NEAR UI showed as "public", in the
 * 6-decimal unit its formatters (formatCredits) read.
 */
export async function fetchPublicBalance(address: string): Promise<bigint> {
  return (await readPublicBalances(address)).lamports / LAMPORTS_PER_MICRO_SOL;
}

/** mUSDC (the pool's collateral) held by the wallet, in micro units; 0 when it has no token account (or another mint). */
export async function fetchUsdcxPublicBalance(address: string, mint: string = USDC_MINT): Promise<bigint> {
  // Solana has one collateral: the NEAR store also asks for its USAD slot, which has no mint here.
  if (mint !== USDC_MINT) return 0n;
  return (await readPublicBalances(address)).usdc;
}

/**
 * The manager the wallet store calls. The Solana adapter holds the real connection state (./wallet-store); this
 * reads through it so the pages keep one entry point.
 */
export class WalletManager {
  /** Balances of the connected wallet (its SOL and its mUSDC). */
  async getBalance(): Promise<WalletBalance> {
    const address = walletStore.get().publicKey;
    if (!address) throw new Error('Wallet not connected');
    const [sol, usdc] = await Promise.all([fetchPublicBalance(address), fetchUsdcxPublicBalance(address)]);
    return { ...EMPTY_BALANCE, public: sol, usdcxPublic: usdc };
  }

  getAccount(): WalletAccount | null {
    const address = walletStore.get().publicKey;
    return address ? { address, network: 'devnet' } : null;
  }

  getWalletType(): string | null {
    return walletStore.get().selected;
  }

  isConnected(): boolean {
    return !!walletStore.get().publicKey;
  }
}

export const walletManager = new WalletManager();
