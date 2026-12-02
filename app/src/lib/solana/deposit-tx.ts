// The deposit: the one transaction the wallet ever signs (ARCHITECTURE §5.2, §7 A1, §12).
//
//   [0] Compute budget: deposit inserts two leaves into the Poseidon tree, which needs more than the 200k default
//   [1] Ed25519 program: the screening attestation for the depositor (GET /v1/screen), 89-byte message
//       "veiled-screen-v1" || program || depositor || expires_at || cluster
//   [2] veiled deposit(amount, inner, memo) into Config.active_tree
//
// NEAR-origin: web/src/private/deposit-tx.ts, with the app's own config and API types. The wallet's public funds are
// checked before anything is signed, and the unsigned transaction is simulated so a failure is named in words.
import type { Transaction } from '@solana/web3.js';
import { bytesToHex } from '@veiled/sdk/bytes';
import type { ApiConfig, ApiScreenAttestation } from './api';
import { DataError } from './errors';

const toHex = (b: Uint8Array): string => bytesToHex(b);
const toBase64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));
const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The limits a deposit is checked against before anything is signed (the program checks them again). */
export function checkDeposit(cfg: ApiConfig, amount: bigint) {
  if (cfg.depositsPaused) throw new DataError('deposits-paused', 'Deposits are paused by the guardian.', 'Trades and withdrawals still work.');
  const n = Number(amount);
  if (n <= 0) throw new DataError('unknown', 'Enter an amount above zero.');
  if (n < cfg.minDeposit) throw new DataError('cap-exceeded', `One deposit must be at least ${usdc(cfg.minDeposit)}.`);
  if (cfg.maxDeposit > 0 && n > cfg.maxDeposit) throw new DataError('cap-exceeded', `One deposit can be at most ${usdc(cfg.maxDeposit)}.`);
  if (cfg.tvlCap > 0 && cfg.tvl + n > cfg.tvlCap) throw new DataError('cap-exceeded', 'The pool is at its total deposit cap.');
}

const usdc = (micro: number, unit = true) => `${(micro / 1_000_000).toFixed(2)}${unit ? ' USDC' : ''}`;

export interface DepositTxParams {
  depositor: string;
  programId: string;
  usdcMint: string;
  cluster: number;
  activeTree: number;
  amount: bigint;
  inner: Uint8Array;
  memo: Uint8Array;
  attestation: ApiScreenAttestation;
  screeningSigner?: string;
  recentBlockhash: string;
  nowSec?: number;
}

/** Seconds an attestation must still be valid for when the wallet is asked to sign. */
export const ATTESTATION_MARGIN_SEC = 30;
/** Compute units for a deposit (two Poseidon tree inserts plus the Ed25519 check). */
export const DEPOSIT_COMPUTE_UNITS = 400_000;

export async function depositTransaction(p: DepositTxParams): Promise<Transaction> {
  const [{ ComputeBudgetProgram, PublicKey, Transaction }, program] = await Promise.all([import('@solana/web3.js'), loadProgram()]);
  const a = p.attestation;
  const now = p.nowSec ?? Math.floor(Date.now() / 1000);
  if (a.address !== p.depositor) throw new DataError('screening-refused', 'The screening attestation is for another wallet.', 'Nothing was signed. Try again.');
  if (a.expiresAt <= now + ATTESTATION_MARGIN_SEC) throw new DataError('screening-refused', 'The screening attestation has expired.', 'Nothing was signed. Try again for a fresh one.');
  const signer = a.signer ?? p.screeningSigner;
  if (!signer) throw new DataError('relayer-down', 'The screening service did not name its key.', 'Nothing was signed. Try again later.');
  const cluster = a.cluster ?? p.cluster;
  const expiresAt = BigInt(a.expiresAt);
  // The message the program will verify; if the service signed anything else, the deposit would only fail on chain.
  const message = program.screenMessage(p.depositor, expiresAt, cluster, p.programId);
  if (a.message && toHex(message) !== a.message.toLowerCase()) {
    throw new DataError('screening-refused', 'The screening attestation is for another program or cluster.', 'Nothing was signed.');
  }
  const screening = program.screeningInstruction({
    signer,
    signature: fromBase64(a.signature),
    subject: p.depositor,
    expiresAt,
    cluster,
    programId: p.programId,
  });
  const deposit = program.ix.deposit({ programId: p.programId, depositor: p.depositor, usdcMint: p.usdcMint, activeTree: p.activeTree, amount: p.amount, inner: p.inner, memo: p.memo });
  const tx = new Transaction({ feePayer: new PublicKey(p.depositor), recentBlockhash: p.recentBlockhash });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: DEPOSIT_COMPUTE_UNITS }), screening, deposit);
  return tx;
}

export async function latestBlockhash(rpcUrl: string): Promise<string> {
  const r = await rpc<{ value: { blockhash: string } }>({ url: rpcUrl, retries: 2 }, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
  return r.value.blockhash;
}

/** Waits until the signature is confirmed; throws if it failed on chain or did not land in time. */
export async function confirmSignature(rpcUrl: string, signature: string, timeoutMs = 90_000, pollMs = 1_500): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>({ url: rpcUrl, retries: 2 }, 'getSignatureStatuses', [
      [signature],
      { searchTransactionHistory: false },
    ]);
    const st = r.value[0];
    if (st?.err) throw new DataError('unknown', 'The deposit failed on chain, so nothing moved.', JSON.stringify(st.err));
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return;
    if (Date.now() > until) throw new DataError('network', 'The deposit was sent but not confirmed in time.', `Check ${signature} in an explorer before trying again.`);
    await new Promise((res) => setTimeout(res, pollMs));
  }
}

// ---------------------------------------------------------------- the wallet's public funds, checked before signing

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
/** The transaction fee with room to spare; the simulation catches a first deposit's state-account rent. */
export const DEPOSIT_MIN_LAMPORTS = 10_000;
/** BadTokenAccount: the depositor's USDC account is not a token account of the pool's mint. */
export const ERR_BAD_TOKEN_ACCOUNT = 6037;

/** The pool's collateral by name: on devnet the pm-AMM test token, mUSDC. */
export const usdcName = (cluster: string) => (cluster === 'devnet' || cluster === 'localnet' ? 'mUSDC' : 'USDC');

export interface WalletFunds {
  usdcAccount: string;
  usdcExists: boolean;
  usdc: bigint;
  lamports: number;
}

export async function usdcAccountOf(owner: string, mint: string): Promise<string> {
  const { PublicKey } = await import('@solana/web3.js');
  const [ata] = PublicKey.findProgramAddressSync(
    [new PublicKey(owner).toBytes(), new PublicKey(TOKEN_PROGRAM).toBytes(), new PublicKey(mint).toBytes()],
    new PublicKey(ATA_PROGRAM),
  );
  return ata.toBase58();
}

/** The wallet's public USDC (its ATA) and SOL, read from the RPC. */
export async function walletFunds(rpcUrl: string, owner: string, mint: string): Promise<WalletFunds> {
  const usdcAccount = await usdcAccountOf(owner, mint);
  const opts = { url: rpcUrl, retries: 3 };
  const [acc, bal] = await Promise.all([
    rpc<{ value: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string } } } } } | null }>(opts, 'getAccountInfo', [
      usdcAccount,
      { encoding: 'jsonParsed', commitment: 'confirmed' },
    ]),
    rpc<{ value: number }>(opts, 'getBalance', [owner, { commitment: 'confirmed' }]),
  ]);
  const info = acc.value?.data?.parsed?.info;
  const exists = !!info && info.mint === mint;
  return { usdcAccount, usdcExists: exists, usdc: exists ? BigInt(info?.tokenAmount?.amount ?? '0') : 0n, lamports: bal.value };
}

/** Stops a deposit the wallet cannot pay for, before anything is built or signed. */
export function checkWalletFunds(f: WalletFunds, amount: bigint, cluster: string) {
  const name = usdcName(cluster);
  const where = cluster === 'devnet' ? ' on devnet' : '';
  const faucet = cluster === 'devnet' ? 'Use "Get test mUSDC", then deposit. Nothing was signed.' : `Add ${name} to this wallet first. Nothing was signed.`;
  if (!f.usdcExists) throw new DataError('wallet-no-usdc', `Your wallet holds 0 ${name}${where}.`, faucet);
  if (f.usdc < amount) {
    throw new DataError('wallet-low-usdc', `Your wallet holds ${usdc(Number(f.usdc), false)} ${name}${where}; this deposit needs ${usdc(Number(amount), false)}.`, 'Deposit a smaller amount. Nothing was signed.');
  }
  if (f.lamports < DEPOSIT_MIN_LAMPORTS) {
    throw new DataError('wallet-no-sol', `Your wallet needs a little ${cluster === 'devnet' ? 'devnet ' : ''}SOL for the network fee.`, 'About 0.002 SOL is enough. Nothing was signed.');
  }
}

export interface Simulation {
  err: unknown;
  logs: string[] | null;
}

/** What a failed simulation means, in words, or null when it passed. */
export function explainSimulation(sim: Simulation, cluster: string, errors: readonly { code: number; msg?: string; name: string }[] = []): DataError | null {
  if (!sim.err) return null;
  const name = usdcName(cluster);
  const logs = (sim.logs ?? []).join('\n');
  const sol = cluster === 'devnet' ? 'devnet SOL' : 'SOL';
  const noSol = () => new DataError('wallet-no-sol', `Your wallet needs a little ${sol} for the network fee.`, 'About 0.002 SOL is enough. Nothing was signed.');
  if (sim.err === 'InsufficientFundsForFee' || sim.err === 'AccountNotFound' || sim.err === 'InsufficientFundsForRent') return noSol();
  const ie = (sim.err as { InstructionError?: [number, unknown] }).InstructionError;
  const custom = ie && typeof ie[1] === 'object' && ie[1] !== null ? (ie[1] as { Custom?: number }).Custom : undefined;
  if (custom === ERR_BAD_TOKEN_ACCOUNT) {
    return new DataError('wallet-no-usdc', `Your wallet has no ${name} account${cluster === 'devnet' ? ' on devnet' : ''}.`, `Get ${name} into this wallet first. Nothing was signed.`);
  }
  if (/insufficient funds/i.test(logs)) return new DataError('wallet-low-usdc', `Your wallet does not hold enough ${name} for this deposit.`, 'Deposit a smaller amount. Nothing was signed.');
  if (/insufficient lamports/i.test(logs)) return noSol();
  if (custom !== undefined) {
    const known = errors.find((e) => e.code === custom);
    if (known) return new DataError('deposit-refused', `The program would refuse this deposit: ${known.msg ?? known.name}.`, 'Nothing was signed.');
  }
  return new DataError('unknown', 'This deposit would fail on chain, so nothing was signed.', JSON.stringify(sim.err));
}

/** Simulates the unsigned deposit (signature checks off, fresh blockhash) and throws a readable error if it fails. */
export async function simulateDeposit(rpcUrl: string, tx: Transaction, cluster: string, _mint?: string): Promise<void> {
  const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const r = await rpc<{ value: Simulation }>({ url: rpcUrl, retries: 3 }, 'simulateTransaction', [
    toBase64(new Uint8Array(raw)),
    { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' },
  ]);
  const program = await loadProgram();
  const failure = explainSimulation(r.value, cluster, program.IDL.errors);
  if (failure) throw failure;
}

// ---------------------------------------------------------------- devnet test tokens

export const DEVNET_FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
export const DEVNET_FAUCET_APP = 'https://pm-amm-devnet.vercel.app';

/** Asks the pm-AMM devnet faucet for test mUSDC (1,000 per call). Throws if the browser cannot reach it. */
export async function requestTestUsdc(wallet: string, fetchImpl: typeof fetch = fetch): Promise<{ signature: string; amount: number }> {
  const r = await fetchImpl(DEVNET_FAUCET, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet }) });
  const j = (await r.json().catch(() => ({}))) as { ok?: boolean; signature?: string; amount?: number; error?: string };
  if (!r.ok || !j.ok || !j.signature) throw new DataError('network', j.error ? `The faucet said: ${j.error}` : `The faucet answered ${r.status}.`, 'Try again in a minute.');
  return { signature: j.signature, amount: j.amount ?? 0 };
}

// ---------------------------------------------------------------- RPC and the program client

export interface RpcOptions {
  url: string;
  retries?: number;
}

/** A JSON-RPC call to the Solana node, retried on transport errors. */
export async function rpc<T>(opts: RpcOptions, method: string, params: unknown[]): Promise<T> {
  let last: unknown = null;
  for (let attempt = 0; attempt <= (opts.retries ?? 0); attempt++) {
    try {
      const res = await fetch(opts.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const body = (await res.json()) as { result?: T; error?: { message?: string; code?: number } };
      if (body.error) throw new Error(`${method}: ${body.error.message ?? 'RPC error'} (${body.error.code ?? ''})`);
      return body.result as T;
    } catch (e) {
      last = e;
      if (attempt < (opts.retries ?? 0)) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new Error('RPC failed');
}

export type ProgramModule = typeof import('@veiled/sdk/program/index');
let programPromise: Promise<ProgramModule> | null = null;

/** The SDK's Veiled program client (instruction builders, PDAs, IDL), loaded once. */
export function loadProgram(): Promise<ProgramModule> {
  programPromise ??= import('@veiled/sdk/program/index');
  return programPromise;
}
