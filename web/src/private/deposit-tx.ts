/**
 * The deposit: the one transaction the wallet ever signs (ARCHITECTURE 5.2, §7 A1, §12).
 *
 *   [0] Ed25519 program: the screening attestation for the depositor (GET /v1/screen), 89-byte message
 *       "veiled-screen-v1" || program || depositor || expires_at || cluster
 *   [1] veiled deposit(amount, inner, memo) into Config.active_tree
 *
 * The program requires the attestation immediately before deposit. A deposit is public by design: the wallet and
 * the amount are visible; what the money is later used for is not.
 */
import type { Transaction } from '@solana/web3.js'
import { formatUsdc } from '@/lib/format'
import { fromBase64, toHex } from '@/lib/hex'
import { DataError, type ApiConfig, type ScreenAttestation } from '@/data/types'
import { rpc } from '@/data/rpc/pmamm'

/** The limits a deposit is checked against before anything is signed (the program checks them again). */
export function checkDeposit(cfg: ApiConfig, amount: bigint) {
  if (cfg.depositsPaused) {
    throw new DataError('deposits-paused', 'Deposits are paused by the guardian.', 'Trades and withdrawals still work.')
  }
  const n = Number(amount)
  if (n <= 0) throw new DataError('unknown', 'Enter an amount above zero.')
  if (n < cfg.minDeposit) throw new DataError('cap-exceeded', `One deposit must be at least ${formatUsdc(cfg.minDeposit)}.`)
  if (cfg.maxDeposit > 0 && n > cfg.maxDeposit) {
    throw new DataError('cap-exceeded', `One deposit can be at most ${formatUsdc(cfg.maxDeposit)}.`)
  }
  if (cfg.tvlCap > 0 && cfg.tvl + n > cfg.tvlCap) throw new DataError('cap-exceeded', 'The pool is at its total deposit cap.')
}

export interface DepositTxParams {
  depositor: string
  programId: string
  usdcMint: string
  /** Cluster code bound into the attestation (1 devnet, 2 mainnet, 3 localnet). */
  cluster: number
  /** Config.active_tree (GET /v1/tree/root or decodeConfig). */
  activeTree: number
  amount: bigint
  /** inner = P(pk, blinding), 32 bytes (prepareDeposit). */
  inner: Uint8Array
  memo: Uint8Array
  attestation: ScreenAttestation
  /** Config.screening_signer, when the attestation does not name its signer. */
  screeningSigner?: string
  recentBlockhash: string
  nowSec?: number
}

/** Seconds an attestation must still be valid for when the wallet is asked to sign. */
export const ATTESTATION_MARGIN_SEC = 30

export async function depositTransaction(p: DepositTxParams): Promise<Transaction> {
  const [{ PublicKey, Transaction }, program] = await Promise.all([import('@solana/web3.js'), import('@veiled/sdk/program/index')])
  const a = p.attestation
  const now = p.nowSec ?? Math.floor(Date.now() / 1000)
  if (a.address !== p.depositor) {
    throw new DataError('screening-refused', 'The screening attestation is for another wallet.', 'Nothing was signed. Try again.')
  }
  if (a.expiresAt <= now + ATTESTATION_MARGIN_SEC) {
    throw new DataError('screening-refused', 'The screening attestation has expired.', 'Nothing was signed. Try again for a fresh one.')
  }
  const signer = a.signer ?? p.screeningSigner
  if (!signer) throw new DataError('relayer-down', 'The screening service did not name its key.', 'Nothing was signed. Try again later.')
  const cluster = a.cluster ?? p.cluster
  const expiresAt = BigInt(a.expiresAt)
  // The message the program will verify; if the service signed anything else, the deposit would only fail on chain.
  const message = program.screenMessage(p.depositor, expiresAt, cluster, p.programId)
  if (a.message && toHex(message) !== a.message.toLowerCase()) {
    throw new DataError('screening-refused', 'The screening attestation is for another program or cluster.', 'Nothing was signed.')
  }
  const screening = program.screeningInstruction({
    signer,
    signature: fromBase64(a.signature),
    subject: p.depositor,
    expiresAt,
    cluster,
    programId: p.programId,
  })
  const deposit = program.ix.deposit({
    programId: p.programId,
    depositor: p.depositor,
    usdcMint: p.usdcMint,
    activeTree: p.activeTree,
    amount: p.amount,
    inner: p.inner,
    memo: p.memo,
  })
  const tx = new Transaction({ feePayer: new PublicKey(p.depositor), recentBlockhash: p.recentBlockhash })
  tx.add(screening, deposit)
  return tx
}

export async function latestBlockhash(rpcUrl: string): Promise<string> {
  const r = await rpc<{ value: { blockhash: string } }>({ url: rpcUrl, retries: 2 }, 'getLatestBlockhash', [{ commitment: 'confirmed' }])
  return r.value.blockhash
}

/** Waits until the signature is confirmed; throws if it failed on chain or did not land in time. */
export async function confirmSignature(rpcUrl: string, signature: string, timeoutMs = 90_000, pollMs = 1_500): Promise<void> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const r = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>({ url: rpcUrl, retries: 2 }, 'getSignatureStatuses', [
      [signature],
      { searchTransactionHistory: false },
    ])
    const st = r.value[0]
    if (st?.err) {
      throw new DataError('unknown', 'The deposit failed on chain, so nothing moved.', JSON.stringify(st.err))
    }
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return
    if (Date.now() > until) {
      throw new DataError('network', 'The deposit was sent but not confirmed in time.', `Check ${signature} in an explorer before trying again.`)
    }
    await new Promise((r) => setTimeout(r, pollMs))
  }
}
