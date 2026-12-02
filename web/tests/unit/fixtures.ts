// Circuit fixtures from workstream A (circuits/fixtures/v2.json): the reference values the web must match.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const path = fileURLToPath(new URL('../../../circuits/fixtures/v2.json', import.meta.url))

interface FixtureWallet {
  pubkey: { base58: string; hex: string }
  signatureHex: string
  ed25519SeedHex: string
  sk: string
  pk: string
  memoKeyHex: string
  origin: string
}
interface FixtureDeposit {
  wallet: string
  amount: string
  index: number
  commitmentHex: string
  memoHex: string
}
interface FixtureTransact {
  wallet: string
  action: number
  side: number | null
  nf1Hex: string
  nf2Hex: string
  args: { change_memo: string; new_memo: string }
  minted: { kind: number; asset: string; sub: number; assumedAmount: string } | null
  insert: { index: number; left: string; right: string }
}
export interface Fixtures {
  encoding: { keyMessage: string }
  wallets: { alice: FixtureWallet; bob: FixtureWallet }
  deposits: Record<string, FixtureDeposit>
  transacts: Record<'BUY' | 'SELL' | 'REDEEM' | 'WITHDRAW' | 'WITHDRAW_BOB', FixtureTransact>
}

export const V2 = JSON.parse(readFileSync(path, 'utf8')) as Fixtures
