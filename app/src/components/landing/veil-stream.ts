// The hero's veil stream, without the drawing: the trades it shows and the rule for when one crosses the veil.
//
// What it says is Veiled's privacy model (PrivacyModel.tsx): a trade's market, outcome and amount are public on Solana,
// with the Veiled pool as trader; who placed it never reaches the chain. Above the veil a trade is as the trader's
// browser knows it, wallet included. Crossing the veil, only the wallet dissolves, and the chain's view of the trader,
// the Veiled pool, takes its place. Markets and prices are the live ones; wallets and amounts are examples, and the
// page says so.
import type { Market } from '@/lib/store'
import { getMarketOutcomeSummaries } from '@/lib/market-outcomes'
import type { Theme } from '@/lib/theme'

export interface TradeSample {
  question: string
  /** The outcome bought, as the market labels it. */
  outcome: string
  /** Its price now, in cents (1–99). */
  cents: number
  /** 0 for the first outcome (Yes), 1 for the second (No), 2 for any other: the colour it is drawn in. */
  tone: 0 | 1 | 2
  /** An example amount in USDC. */
  amount: number
  /** An example wallet, shortened as the app shortens addresses: 'Ab3d…x9Kq'. */
  wallet: string
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const AMOUNTS = [5, 10, 12, 20, 25, 40, 50, 75, 100, 150, 250]

/**
 * Questions for when no market is open, so the stream still shows how the veil works. They read as examples; the
 * stage's caption says the trades are examples either way.
 */
export const EXAMPLE_QUESTIONS = [
  'Will SOL close above $250 on Friday?',
  'Will the Fed cut rates at its next meeting?',
  'Will a new open-weights model top the leaderboard this month?',
  'Will BTC be up or down in five minutes?',
]

/** A small seeded generator, so a visit's stream is the same from one render to the next. */
export function seeded(seed: number): () => number {
  let s = seed
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function exampleWallet(rnd: () => number): string {
  const pick = (n: number) => Array.from({ length: n }, () => BASE58[Math.floor(rnd() * BASE58.length)]).join('')
  return `${pick(4)}…${pick(4)}`
}

const clampCents = (pct: number) => Math.min(99, Math.max(1, Math.round(pct)))

/**
 * `count` trades for the stream: each on one of the open markets (in turn), buying one of its outcomes at its live
 * price, from an example wallet for an example amount. With no market open, the example questions stand in.
 */
export function tradeSamples(markets: Market[], count = 24, seed = 7): TradeSample[] {
  const rnd = seeded(seed)
  const out: TradeSample[] = []
  for (let i = 0; i < count; i++) {
    const market = markets.length ? markets[i % markets.length] : null
    const wallet = exampleWallet(rnd)
    const amount = AMOUNTS[Math.floor(rnd() * AMOUNTS.length)]
    if (market) {
      const outcomes = getMarketOutcomeSummaries(market)
      const o = outcomes[Math.floor(rnd() * outcomes.length)] ?? outcomes[0]
      if (o) {
        out.push({
          question: market.question,
          outcome: o.label,
          cents: clampCents(o.percentage),
          tone: o.index === 0 ? 0 : o.index === 1 ? 1 : 2,
          amount,
          wallet,
        })
        continue
      }
    }
    const yes = rnd() < 0.5
    const cents = clampCents(20 + rnd() * 60)
    out.push({
      question: EXAMPLE_QUESTIONS[i % EXAMPLE_QUESTIONS.length],
      outcome: yes ? 'Yes' : 'No',
      cents: yes ? cents : 100 - cents,
      tone: yes ? 0 : 1,
      amount,
      wallet,
    })
  }
  return out
}

/** True when the wallet chip, whose top was at `prevTop` and is now at `top` (height `h`), has just reached the veil. */
export function crossesVeil(prevTop: number, top: number, h: number, veilY: number): boolean {
  const mid = (y: number) => y + h / 2
  return mid(prevTop) < veilY && mid(top) >= veilY
}

/** Characters a decoding text cycles through: the base58 of addresses and a few symbols. */
export const SCRAMBLE_CHARS = BASE58 + '#%*+=<>/'

/** A small integer hash, so a scrambled frame is the same for the same inputs. */
function mix(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/**
 * `from` decoding into `to`: at `p` 0 every character is a random one, as long as `from`; the length moves to `to`'s
 * over the first half, and the characters of `to` settle one by one, left to right, until at `p` 1 it reads `to`.
 * `tick` picks the random characters (it moves a few times a second), `id` keeps two texts from scrambling alike.
 */
export function scrambled(from: string, to: string, p: number, tick: number, id: number): string {
  if (p >= 1) return to
  const k = Math.max(0, p)
  const n = Math.round(from.length + (to.length - from.length) * Math.min(1, k * 2))
  let out = ''
  for (let i = 0; i < n; i++) {
    const settle = 0.2 + 0.75 * (to.length > 1 ? i / (to.length - 1) : 0)
    if (i < to.length && k >= settle) out += to[i]
    else if (to[i] === ' ' && k >= settle - 0.1) out += ' '
    else out += SCRAMBLE_CHARS[mix(id * 7919 + i * 131 + tick * 31) % SCRAMBLE_CHARS.length]
  }
  return out
}

/** The stream's colours in one theme. */
export interface StreamInk {
  question: string
  muted: string
  card: string
  cardLine: string
  chip: string
  wallet: string
  gold: string
  /** The dissolving wallet's grains. */
  grain: string
  /** Yes, No and other outcomes. */
  tones: readonly [string, string, string]
  /** The page behind the stage, for the labels' backing. */
  page: string
}

/**
 * Dark: the landing page's ivory, panels and bright gold. Light: dark ink on white cards, a deeper gold, and the
 * darker outcome colours the light theme uses for text (theme-palette.js).
 */
export const STREAM_INK: Record<Theme, StreamInk> = {
  dark: {
    question: '#f3efe6',
    muted: '#8b919e',
    card: 'rgba(12, 14, 19, 0.86)',
    cardLine: 'rgba(255, 255, 255, 0.09)',
    chip: 'rgba(255, 255, 255, 0.07)',
    wallet: '#c4c8d0',
    gold: '#e7bf63',
    grain: '#e7bf63',
    tones: ['#00dc82', '#ff4757', '#a78bfa'],
    page: '#07080b',
  },
  light: {
    question: '#15171c',
    muted: '#5c6370',
    card: 'rgba(255, 255, 255, 0.94)',
    cardLine: 'rgba(17, 24, 39, 0.12)',
    chip: 'rgba(17, 24, 39, 0.06)',
    wallet: '#374151',
    gold: '#9a7424',
    grain: '#b8922e',
    tones: ['#047857', '#be123c', '#6d28d9'],
    page: '#f4f5f7',
  },
}
