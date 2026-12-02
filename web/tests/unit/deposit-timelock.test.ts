/** The deposit transaction (screening attestation + deposit into the active tree) and the public timelock (F-04). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PublicKey, type Transaction } from '@solana/web3.js'
import { screenMessage, treePda, ED25519_PROGRAM_ID } from '@veiled/sdk/program/index'
import { MOCK_CONFIG } from '@/data/mock/fixtures'
import { describeChange, scheduledFromConfig, whenChange } from '@/data/scheduled'
import { DataError, type ApiConfig, type ScreenAttestation } from '@/data/types'
import { fromHex, toBase64, toHex } from '@/lib/hex'
import type { HttpPoolGateway } from '@/data/http'
import { checkDeposit, depositTransaction } from '@/private/deposit-tx'
import { unlockKeys } from '@/private/keys'
import { SdkEngine } from '@/private/sdk-engine'
import { V2 } from './fixtures'

const USDC = 1_000_000n
const alice = V2.wallets.alice
const NOW = 1_800_000_000
const SIGNER = new PublicKey(new Uint8Array(32).fill(7)).toBase58()
const cfg: ApiConfig = { ...MOCK_CONFIG, clusterCode: 1, activeTree: 0, screeningSigner: SIGNER }

function attestation(over: Partial<ScreenAttestation> = {}): ScreenAttestation {
  const expiresAt = NOW + 300
  return {
    address: alice.pubkey.base58,
    expiresAt,
    signature: toBase64(new Uint8Array(64).fill(9)),
    signer: SIGNER,
    cluster: 1,
    message: toHex(screenMessage(alice.pubkey.base58, BigInt(expiresAt), 1, cfg.programId)),
    ...over,
  }
}

const base = {
  depositor: alice.pubkey.base58,
  programId: cfg.programId,
  usdcMint: cfg.usdcMint,
  cluster: 1,
  amount: 5n * USDC,
  inner: new Uint8Array(32).fill(3),
  memo: new Uint8Array(96).fill(4),
  recentBlockhash: new PublicKey(new Uint8Array(32).fill(1)).toBase58(),
  nowSec: NOW,
}

describe('deposit transaction', () => {
  it('puts the 89-byte screening attestation right before deposit, into the active tree', async () => {
    const tx = await depositTransaction({ ...base, activeTree: 3, attestation: attestation() })
    expect(tx.instructions).toHaveLength(3)
    const [budget, ed, dep] = tx.instructions
    expect(budget!.programId.toBase58()).toBe('ComputeBudget111111111111111111111111111111')
    expect(ed!.programId.toBase58()).toBe(ED25519_PROGRAM_ID)
    const msg = screenMessage(alice.pubkey.base58, BigInt(NOW + 300), 1, cfg.programId)
    expect(msg.length).toBe(89)
    expect(toHex(new Uint8Array(ed!.data.subarray(ed!.data.length - 89)))).toBe(toHex(msg))
    expect(dep!.programId.toBase58()).toBe(cfg.programId)
    const tree3 = treePda(3, cfg.programId).toBase58()
    expect(dep!.keys.map((k) => k.pubkey.toBase58())).toContain(tree3)
    expect(dep!.keys.find((k) => k.isSigner)?.pubkey.toBase58()).toBe(alice.pubkey.base58)
    expect(tx.feePayer?.toBase58()).toBe(alice.pubkey.base58)
  })

  it('refuses an attestation for another wallet, program or cluster, or one about to expire', async () => {
    const other = new PublicKey(new Uint8Array(32).fill(5)).toBase58()
    await expect(depositTransaction({ ...base, activeTree: 0, attestation: attestation({ address: other }) })).rejects.toMatchObject({ code: 'screening-refused' })
    await expect(
      depositTransaction({ ...base, activeTree: 0, attestation: attestation({ message: toHex(screenMessage(alice.pubkey.base58, BigInt(NOW + 300), 2, cfg.programId)) }) }),
    ).rejects.toThrow(/another program or cluster/)
    await expect(depositTransaction({ ...base, activeTree: 0, attestation: attestation({ expiresAt: NOW + 10 }) })).rejects.toThrow(/expired/)
  })

  it('checks the minimum deposit, the per-deposit cap and the pause before anything is signed', () => {
    expect(() => checkDeposit(cfg, 999_999n)).toThrow(/at least 1.00 USDC/)
    expect(() => checkDeposit(cfg, BigInt(cfg.maxDeposit) + 1n)).toThrow(/at most/)
    expect(() => checkDeposit({ ...cfg, depositsPaused: true }, USDC)).toThrow(DataError)
    expect(() => checkDeposit(cfg, USDC)).not.toThrow()
  })
})

describe('SDK engine deposit', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('screens, reads the active tree, has the wallet sign one transaction and waits for confirmation', async () => {
    const rpcCalls: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const { id, method } = JSON.parse(init.body) as { id: number; method: string }
      rpcCalls.push(method)
      const result =
        method === 'getAccountInfo'
          ? { context: { slot: 1 }, value: { data: { parsed: { info: { mint: cfg.usdcMint, tokenAmount: { amount: '9000000' } } } } } }
          : method === 'getBalance'
            ? { context: { slot: 1 }, value: 5_000_000 }
            : method === 'simulateTransaction'
              ? { context: { slot: 1 }, value: { err: null, logs: [] } }
              : method === 'getLatestBlockhash'
                ? { context: { slot: 1 }, value: { blockhash: base.recentBlockhash, lastValidBlockHeight: 100 } }
                : { context: { slot: 2 }, value: [{ err: null, confirmationStatus: 'confirmed' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: { 'content-type': 'application/json' } })
    })
    const now = Math.floor(Date.now() / 1000)
    const gateway = {
      config: async () => cfg,
      screen: async (address: string) =>
        attestation({ address, expiresAt: now + 300, message: toHex(screenMessage(address, BigInt(now + 300), 1, cfg.programId)) }),
      treeRoot: async () => ({ root: '00', nextIndex: 4, recentRoots: [], tree: 2, activeTree: 2 }),
    } as unknown as HttpPoolGateway
    const sent: Transaction[] = []
    const engine = new SdkEngine(undefined, gateway, async (tx) => {
      sent.push(tx)
      return 'sig-1'
    }, 'http://rpc.test')
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const steps: string[] = []
    const r = await engine.deposit({ keys, wallet: alice.pubkey.base58, amount: 5n * USDC }, (e) => steps.push(e.step))
    expect(r).toMatchObject({ signature: 'sig-1', signer: alice.pubkey.base58, simulated: false })
    expect(steps).toEqual(['screen', 'sign', 'confirm'])
    // The wallet's funds are read and the deposit simulated before the wallet is asked to sign.
    expect(rpcCalls.slice(0, 2).sort()).toEqual(['getAccountInfo', 'getBalance'])
    expect(rpcCalls.slice(2)).toEqual(['getLatestBlockhash', 'simulateTransaction', 'getSignatureStatuses'])
    expect(sent).toHaveLength(1)
    const [, ed, dep] = sent[0]!.instructions
    expect(ed!.programId.toBase58()).toBe(ED25519_PROGRAM_ID)
    expect(dep!.keys.map((k) => k.pubkey.toBase58())).toContain(treePda(2, cfg.programId).toBase58())
  })
})

describe('F-04 public timelock', () => {
  it('reads Config.pending and says what changes and when', () => {
    expect(scheduledFromConfig({ pendingEta: 0n, pending: {} })).toBeNull()
    const change = scheduledFromConfig({ pendingEta: BigInt(NOW + 600), pending: { maxFee: 500_000n } })
    expect(change).toEqual({ eta: NOW + 600, maxFee: 500_000 })
    expect(describeChange(change!, { minFee: 50_000, maxFee: 1_000_000 })).toEqual(['relayer fee cap 1.00 USDC → 0.50 USDC'])
    expect(whenChange(change!, NOW)).toMatch(/^takes effect at .* UTC at the earliest \(in 10 minutes\)$/)
    expect(whenChange(change!, NOW + 601)).toMatch(/the admin can apply it now/)
  })
})
