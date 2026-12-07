// Private actions end to end: the note keys, the notes found on chain, deposits (the one wallet-signed step) and
// withdrawals. This is the seam the NEAR pages' private panels call.
//
// NEAR-origin: src/lib/near/private.ts (the exported names the pages still import: PrivateStep, deposit, noteKeys,
// refreshNotes, privateBalance, privateBalances, requireAccount); withdrawals run through the vault (FundsDialogs).
// On NEAR the notes were read from the contract's tree and proved against spend.circom. On Solana the notes are the SDK's (packages/sdk, ARCHITECTURE §3),
// read from the indexer's tree through the services API, and proved with spend_v2 in a Web Worker:
//   - keys: one wallet signature over KEY_MESSAGE, checked for determinism, held in memory only (T-5);
//   - deposit: the wallet's one transaction: screening attestation + veiled deposit (web's deposit-tx.ts);
//   - withdraw / buy / sell / redeem: proof in the browser, transaction by the relayer.
import { deriveKeys, keyMessageBytes, origin as originOf, verifyKeySignature } from '@veiled/sdk/notes';
import type { OwnedNote as SdkOwnedNote, SpendingKeys } from '@veiled/sdk/wallet';
import { getEngine } from './engine';
import { TOKEN } from './config';
import { DataError } from './errors';
import { notifyNotesChanged } from './notes-store';
import { signMessage, walletStore } from './wallet-store';

export type PrivateStep = 'unlocking' | 'syncing' | 'merging' | 'proving' | 'relaying' | 'done';

export interface NoteKeys extends SpendingKeys {
  wallet: string;
  keyId: string;
}

/** The connected wallet (base58), or an error in words. */
export async function requireAccount(): Promise<string> {
  const publicKey = walletStore.get().publicKey;
  if (!publicKey) throw new DataError('wallet-declined', 'Connect a Solana wallet first.', 'Use the Connect button above.');
  return publicKey;
}

// Keys live in this module's memory for the session and are wiped on lock or a wallet change (never in storage).
let session: NoteKeys | null = null;
const deterministic = new Set<string>();

// What a later unlock in this browser compares its keys with, so it needs one signature instead of two: the key id
// (12 hex characters of a hash of the derived public key; never the key, the signature or the memo key), per wallet
// and per key message. 7 Dec 2026: every reload asked for two signatures, because the check lived only in memory.
const CHECK_PREFIX = 'veiled:key-check:v1:';

async function checkName(wallet: string, message: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', message as BufferSource));
  return `${CHECK_PREFIX}${wallet}:${Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function readCheck(name: string): string | null {
  try {
    return globalThis.localStorage?.getItem(name) ?? null;
  } catch {
    return null;
  }
}

function writeCheck(name: string, keyId: string): void {
  try {
    globalThis.localStorage?.setItem(name, keyId);
  } catch {
    // Storage full or blocked: the next unlock asks for the second signature again.
  }
}

/** Forgets the keys and zeroes the memo key (called on lock, disconnect and account change). */
export function lockKeys(): void {
  if (!session) return;
  session.memoKey.fill(0);
  session = null;
}

/** The keys already unlocked in this session, or null. */
export function cachedKeys(): NoteKeys | null {
  return session;
}

const refuse = (detail: string) =>
  new DataError('wallet-missing-feature', 'Your wallet returned a signature Veiled cannot use to recover your balance.', detail);

/**
 * Unlocks the note keys from one wallet signature. The first time for a wallet in this browser, a second signature
 * proves the wallet signs deterministically (a wallet that does not would derive different keys next time and lose the
 * balance), and the key id is kept; later unlocks, after a reload too, compare their key id with it instead of asking
 * again, and refuse when it differs.
 */
export async function unlockKeys(wallet: string, sign: (m: Uint8Array) => Promise<Uint8Array>): Promise<NoteKeys> {
  if (session && session.wallet === wallet) return session;
  lockKeys();
  const message = keyMessageBytes();
  const signature = await sign(message);
  if (signature.length !== 64 || !verifyKeySignature(wallet, signature)) {
    throw refuse('Use a wallet that signs plain messages (Phantom, Solflare, Backpack or MetaMask). Hardware wallets often cannot.');
  }
  const k = deriveKeys(signature);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`veiled-key-id:${k.pk.toString()}`)));
  const keyId = Array.from(digest.slice(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
  if (!deterministic.has(wallet)) {
    const name = await checkName(wallet, message);
    const kept = readCheck(name);
    try {
      if (kept !== null && kept !== keyId) {
        throw new DataError(
          'wallet-missing-feature',
          'This wallet signed the key message differently from the last time in this browser, so it would open a different private balance.',
          'Nothing was unlocked. A wallet that signs differently each time cannot recover a private balance; use Phantom, Solflare or Backpack. Some MPC or threshold wallets do not sign the same way twice.',
        );
      }
      if (kept === null) {
        const second = await sign(message);
        if (second.length !== 64 || !verifyKeySignature(wallet, second)) throw refuse('The second signature did not verify.');
        const same = signature.every((b, i) => b === second[i]);
        second.fill(0);
        if (!same) {
          throw new DataError(
            'wallet-missing-feature',
            'This wallet signs the same message differently each time, so a private balance made with it could not be recovered later.',
            'Nothing was unlocked. Use Phantom, Solflare or Backpack, which sign deterministically. Some MPC or threshold wallets do not.',
          );
        }
        writeCheck(name, keyId);
      }
    } catch (e) {
      signature.fill(0);
      k.memoKey.fill(0);
      throw e;
    }
    deterministic.add(wallet);
  }
  signature.fill(0);
  session = { sk: k.sk, pk: k.pk, memoKey: k.memoKey, origin: originOf(wallet), wallet, keyId };
  return session;
}

/** Note keys for the connected account, asking the wallet to sign the key message on first use. */
export async function noteKeys(): Promise<NoteKeys> {
  const wallet = await requireAccount();
  if (session && session.wallet === wallet) return session;
  return unlockKeys(wallet, signMessage);
}

/** A note the UI can show: the SDK's note plus its tree and the market it belongs to. */
export interface Note extends SdkOwnedNote {
  tree: number;
  market: string | null;
}

/** Up-to-date notes of the connected account (empty when keys are not unlocked yet and `unlock` is false). */
export async function refreshNotes(unlock = false): Promise<Note[]> {
  const wallet = await requireAccount().catch(() => null);
  if (!wallet) return [];
  const keys = unlock ? await noteKeys() : cachedKeys();
  if (!keys) return [];
  const engine = await getEngine();
  const snap = await engine.sync(keys, wallet);
  notifyNotesChanged();
  return snap.notes as Note[];
}

/** Private USDC balance in micro-USDC (0 until the keys are unlocked). */
export async function privateBalance(_token: number = TOKEN.USDCX): Promise<bigint> {
  if (!session) return 0n;
  const engine = await getEngine();
  const snap = await engine.sync(session, session.wallet);
  return snap.balance;
}

/** The wallet store's private balance fields. Solana has one collateral, USDC, so two of the three slots are 0. */
export async function privateBalances(): Promise<{ private: bigint; usdcxPrivate: bigint; usadPrivate: bigint }> {
  const usdc = await privateBalance(TOKEN.USDCX).catch(() => 0n);
  return { private: 0n, usdcxPrivate: usdc, usadPrivate: 0n };
}

/** Moves `micro` USDC from the wallet into the private balance. The deposit itself is public (wallet and amount). */
export async function deposit(_token: number, micro: bigint): Promise<{ txHash: string }> {
  const wallet = await requireAccount();
  const keys = await noteKeys();
  const engine = await getEngine();
  const r = await engine.deposit({ keys, wallet, amount: micro }, () => undefined);
  return { txHash: r.signature };
}
