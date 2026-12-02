/**
 * A deposit the wallet cannot pay for stops before anything is signed, with a message that names the cause
 * (found on devnet: a wallet with no mUSDC account got the wallet's generic "reverted during simulation").
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PublicKey } from '@solana/web3.js'
import { screenMessage } from '@veiled/sdk/program/index'
import { MOCK_CONFIG } from '@/data/mock/fixtures'
import { DataError, type ApiConfig } from '@/data/types'
import { explainError } from '@/lib/errors'
import { toBase64, toHex } from '@/lib/hex'
import type { HttpPoolGateway } from '@/data/http'
import {
  checkWalletFunds,
  ERR_BAD_TOKEN_ACCOUNT,
  explainSimulation,
  requestTestUsdc,
  usdcAccountOf,
  walletFunds,
  type WalletFunds,
} from '@/private/deposit-tx'
import { unlockKeys } from '@/private/keys'
import { SdkEngine } from '@/private/sdk-engine'
import { fromHex } from '@/lib/hex'
import { V2 } from './fixtures'

const USDC = 1_000_000n
const alice = V2.wallets.alice
const SIGNER = new PublicKey(new Uint8Array(32).fill(7)).toBase58()
const cfg: ApiConfig = { ...MOCK_CONFIG, cluster: 'devnet', clusterCode: 1, activeTree: 0, screeningSigner: SIGNER }
const funds = (over: Partial<WalletFunds> = {}): WalletFunds => ({ usdcAccount: 'ata', usdcExists: true, usdc: 10n * USDC, lamports: 5_000_000_000, ...over })

function caught(f: () => unknown): DataError {
  try {
    f()
  } catch (e) {
    if (e instanceof DataError) return e
    throw e
  }
  throw new Error('did not throw')
}

describe('the wallet funds check', () => {
  it('names a wallet with no mUSDC account', () => {
    const e = caught(() => checkWalletFunds(funds({ usdcExists: false, usdc: 0n }), 5n * USDC, 'devnet'))
    expect(e.code).toBe('wallet-no-usdc')
    expect(e.message).toBe('Your wallet holds 0 mUSDC on devnet.')
    expect(explainError(e).next).toMatch(/Get test mUSDC.*Nothing was signed\./)
  })

  it('names a wallet with less mUSDC than the deposit', () => {
    const e = caught(() => checkWalletFunds(funds({ usdc: 2n * USDC }), 5n * USDC, 'devnet'))
    expect(e.code).toBe('wallet-low-usdc')
    expect(e.message).toBe('Your wallet holds 2.00 mUSDC on devnet; this deposit needs 5.00.')
  })

  it('names a wallet with no SOL for the fee', () => {
    const e = caught(() => checkWalletFunds(funds({ lamports: 0 }), 5n * USDC, 'devnet'))
    expect(e.code).toBe('wallet-no-sol')
    expect(e.message).toMatch(/devnet SOL/)
  })

  it('lets a funded wallet through, and says USDC on mainnet', () => {
    expect(() => checkWalletFunds(funds(), 5n * USDC, 'devnet')).not.toThrow()
    expect(caught(() => checkWalletFunds(funds({ usdcExists: false }), USDC, 'mainnet-beta')).message).toBe('Your wallet holds 0 USDC.')
  })

  it('reads the ATA of the pool mint, and treats another mint or no account as none', async () => {
    const ata = await usdcAccountOf(alice.pubkey.base58, cfg.usdcMint)
    const calls: { method: string; params: unknown[] }[] = []
    const stub = (value: unknown) =>
      vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => {
        const { id, method, params } = JSON.parse(init.body) as { id: number; method: string; params: unknown[] }
        calls.push({ method, params })
        const result = method === 'getBalance' ? { value: 7 } : { value }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
    stub({ data: { parsed: { info: { mint: cfg.usdcMint, tokenAmount: { amount: '1000000000' } } } } })
    expect(await walletFunds('http://rpc.test', alice.pubkey.base58, cfg.usdcMint)).toEqual({ usdcAccount: ata, usdcExists: true, usdc: 1000n * USDC, lamports: 7 })
    expect(calls.find((c) => c.method === 'getAccountInfo')!.params[0]).toBe(ata)
    stub(null)
    expect(await walletFunds('http://rpc.test', alice.pubkey.base58, cfg.usdcMint)).toMatchObject({ usdcExists: false, usdc: 0n })
    stub({ data: { parsed: { info: { mint: SIGNER, tokenAmount: { amount: '5' } } } } })
    expect(await walletFunds('http://rpc.test', alice.pubkey.base58, cfg.usdcMint)).toMatchObject({ usdcExists: false, usdc: 0n })
    vi.unstubAllGlobals()
  })
})

describe('simulation errors, in words', () => {
  const ix = (custom: number) => ({ InstructionError: [2, { Custom: custom }] })
  it('passes a clean simulation', () => {
    expect(explainSimulation({ err: null, logs: [] }, 'devnet')).toBeNull()
  })
  it('6037 BadTokenAccount: no mUSDC account', () => {
    const e = explainSimulation({ err: ix(ERR_BAD_TOKEN_ACCOUNT), logs: ['Program log: AnchorError ... BadTokenAccount'] }, 'devnet')!
    expect(e.code).toBe('wallet-no-usdc')
    expect(e.message).toBe('Your wallet has no mUSDC account on devnet.')
  })
  it('a token transfer short of funds: not enough mUSDC', () => {
    const e = explainSimulation({ err: { InstructionError: [2, { Custom: 1 }] }, logs: ['Program log: Error: insufficient funds'] }, 'devnet')!
    expect(e.code).toBe('wallet-low-usdc')
    expect(e.message).toMatch(/not hold enough mUSDC/)
  })
  it('no SOL for the fee or the rent: needs a little devnet SOL', () => {
    expect(explainSimulation({ err: 'InsufficientFundsForFee', logs: null }, 'devnet')!.message).toBe('Your wallet needs a little devnet SOL for the network fee.')
    expect(explainSimulation({ err: 'AccountNotFound', logs: null }, 'devnet')!.code).toBe('wallet-no-sol')
    expect(explainSimulation({ err: ix(0x1), logs: ['Transfer: insufficient lamports 0, need 1461600'] }, 'devnet')!.code).toBe('wallet-no-sol')
  })
  it('any other program error by its IDL message; anything else as unknown with the raw error', () => {
    const e = explainSimulation({ err: ix(6007), logs: [] }, 'devnet', [{ code: 6007, name: 'DepositsPaused', msg: 'deposits are paused' }])!
    expect(e.code).toBe('deposit-refused')
    expect(e.message).toBe('The program would refuse this deposit: deposits are paused.')
    const u = explainSimulation({ err: { InstructionError: [0, 'ProgramFailedToComplete'] }, logs: [] }, 'devnet')!
    expect(u.code).toBe('unknown')
    expect(u.detail).toContain('ProgramFailedToComplete')
  })
})

describe('SDK engine deposit stops before the wallet signs', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function run(answer: (method: string) => unknown) {
    const methods: string[] = []
    vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => {
      const { id, method } = JSON.parse(init.body) as { id: number; method: string }
      methods.push(method)
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: answer(method) }))
    })
    const now = Math.floor(Date.now() / 1000)
    const gateway = {
      config: async () => cfg,
      screen: async (address: string) => ({
        address,
        expiresAt: now + 300,
        signature: toBase64(new Uint8Array(64).fill(9)),
        signer: SIGNER,
        cluster: 1,
        message: toHex(screenMessage(address, BigInt(now + 300), 1, cfg.programId)),
      }),
      treeRoot: async () => ({ root: '00', nextIndex: 0, recentRoots: [], tree: 0, activeTree: 0 }),
    } as unknown as HttpPoolGateway
    const sign = vi.fn(async () => 'never')
    const engine = new SdkEngine(undefined, gateway, sign, 'http://rpc.test')
    const keys = await unlockKeys(alice.pubkey.base58, fromHex(alice.signatureHex))
    const err = await engine.deposit({ keys, wallet: alice.pubkey.base58, amount: 5n * USDC }, () => {}).then(
      () => null,
      (e: unknown) => e,
    )
    return { err: err as DataError, sign, methods }
  }

  it('a wallet with no mUSDC account: typed error, no screening, nothing signed', async () => {
    const r = await run((m) => (m === 'getBalance' ? { value: 5_000_000_000 } : { value: null }))
    expect(r.err).toBeInstanceOf(DataError)
    expect(r.err.code).toBe('wallet-no-usdc')
    expect(r.err.message).toBe('Your wallet holds 0 mUSDC on devnet.')
    expect(r.sign).not.toHaveBeenCalled()
    expect(r.methods).not.toContain('simulateTransaction')
  })

  it('a deposit the program would refuse: the simulation names it and the wallet is never asked', async () => {
    const r = await run((m) =>
      m === 'getBalance'
        ? { value: 5_000_000_000 }
        : m === 'getAccountInfo'
          ? { value: { data: { parsed: { info: { mint: cfg.usdcMint, tokenAmount: { amount: '9000000' } } } } } }
          : m === 'getLatestBlockhash'
            ? { value: { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 9 } }
            : { value: { err: { InstructionError: [2, { Custom: ERR_BAD_TOKEN_ACCOUNT }] }, logs: [] } },
    )
    expect(r.err.code).toBe('wallet-no-usdc')
    expect(r.methods).toContain('simulateTransaction')
    expect(r.sign).not.toHaveBeenCalled()
  })
})

describe('devnet test mUSDC', () => {
  it('asks the pm-AMM faucet for the wallet and returns its signature', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true, signature: 'faucet-sig', amount: 1000 })))
    expect(await requestTestUsdc('W', f as unknown as typeof fetch)).toEqual({ signature: 'faucet-sig', amount: 1000 })
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://pm-amm-devnet.vercel.app/api/faucet')
    expect(JSON.parse(init.body as string)).toEqual({ wallet: 'W' })
  })
  it('a faucet refusal is a typed error', async () => {
    const f = async () => new Response(JSON.stringify({ ok: false, error: 'rate limited' }), { status: 429 })
    await expect(requestTestUsdc('W', f as unknown as typeof fetch)).rejects.toMatchObject({ code: 'network', message: 'The faucet said: rate limited' })
  })
})
