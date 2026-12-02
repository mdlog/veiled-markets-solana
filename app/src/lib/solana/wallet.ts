// The wallet side of the store: balances, the shared wallet types, and a manager over the Solana wallet adapter.
//
// NEAR-origin: src/lib/wallet.ts. On NEAR this file held the Aleo adapters (Leo, Fox, Soter, Shield, Puzzle). On
// Solana the adapter is Wallet Standard (./wallet-bridge.tsx, ./wallet-store.ts), so only the balance reads and the
// manager the store calls are kept. Public balances are read from the Solana RPC for the pool's mUSDC.
import { Connection, PublicKey } from '@solana/web3.js';
import { RPC_URL, USDC_MINT } from './config';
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

const connection = () => new Connection(RPC_URL, 'confirmed');

/** Lamports per micro-SOL: the store keeps the native balance in 6-decimal micro units, as the NEAR UI did. */
export const LAMPORTS_PER_MICRO_SOL = 1000n;

/**
 * SOL balance in micro-SOL (lamports / 1000, truncated): the native balance the NEAR UI showed as "public", in the
 * 6-decimal unit its formatters (formatCredits) read.
 */
export async function fetchPublicBalance(address: string): Promise<bigint> {
  return BigInt(await connection().getBalance(new PublicKey(address))) / LAMPORTS_PER_MICRO_SOL;
}

/** mUSDC (the pool's collateral) held by the wallet, in micro units; 0 when it has no token account. */
export async function fetchUsdcxPublicBalance(address: string, mint: string = USDC_MINT): Promise<bigint> {
  try {
    const accounts = await connection().getParsedTokenAccountsByOwner(new PublicKey(address), { mint: new PublicKey(mint) });
    return accounts.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount as string), 0n);
  } catch {
    return 0n;
  }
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
