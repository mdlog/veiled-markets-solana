// The Share menu's text: the question and its odds (or a turbo symbol and its window, or a launch's opening odds and
// progress), within X's limit beside the link, cut cleanly when a question is long, and only ever public data.
import { describe, expect, it } from 'vitest'
import {
  SHARE_TEXT_MAX,
  X_LIMIT,
  X_URL_WEIGHT,
  fitShareText,
  launchShareText,
  marketShareText,
  telegramShareUrl,
  turboShareText,
  xIntentUrl,
  xLength,
} from './share'

const Q = 'Will SOL-USD close at or above $60 on Coinbase on 12 December?'
/** What X shows for the intent: the text, a space, the link (always 23). */
const posted = (text: string) => xLength(text) + 1 + X_URL_WEIGHT

describe('marketShareText', () => {
  it('the question and the first outcome price, then the site', () => {
    expect(marketShareText({ question: Q, outcomeLabels: ['Yes', 'No'], prices: [0.4761, 0.5239] })).toBe(
      'Will SOL-USD close at or above $60 on Coinbase on 12 December? Yes 47.6% on Veiled Markets, private prediction markets on Solana.',
    )
  })

  it('a multi-outcome market shows the outcome in the lead', () => {
    const t = marketShareText({ question: 'Who wins?', outcomeLabels: ['Ana', 'Ben', 'Cy'], prices: [0.2, 0.5, 0.3] })
    expect(t).toBe('Who wins? Ben 50.0% on Veiled Markets, private prediction markets on Solana.')
  })

  it('closed, resolved and cancelled markets say so; no prices, no odds', () => {
    expect(marketShareText({ question: Q, prices: [0.3, 0.7], state: 'closed' })).toContain('? Closed at Yes 30.0% on Veiled Markets')
    expect(marketShareText({ question: Q, prices: [0.3, 0.7], state: 'resolved', winnerLabel: 'No' })).toContain('? Resolved No on Veiled Markets')
    expect(marketShareText({ question: Q, prices: [0.3, 0.7], state: 'resolved' })).toContain('? Resolved on Veiled Markets')
    expect(marketShareText({ question: Q, prices: [0.3, 0.7], state: 'cancelled' })).toContain('? Cancelled on Veiled Markets')
    expect(marketShareText({ question: Q })).toBe(`${Q} On Veiled Markets, private prediction markets on Solana.`)
    expect(marketShareText({ question: Q, prices: [Number.NaN, 2] })).toBe(`${Q} On Veiled Markets, private prediction markets on Solana.`)
  })

  it('a question of the longest kind (300 characters) is cut at a word with an ellipsis, the odds kept whole', () => {
    const long = `Will ${'the committee of the very long question '.repeat(8)}resolve this market Yes?`.slice(0, 300)
    const t = marketShareText({ question: long, prices: [0.476, 0.524] })
    expect(xLength(t)).toBeLessThanOrEqual(SHARE_TEXT_MAX)
    expect(posted(t)).toBeLessThanOrEqual(X_LIMIT)
    expect(t).toMatch(/^Will the committee .*[a-z]… Yes 47\.6% on Veiled Markets, private prediction markets on Solana\.$/)
    // Cut between words, not inside one.
    const cut = t.slice(0, t.indexOf('…'))
    expect(long.startsWith(cut)).toBe(true)
    expect(long[cut.length]).toBe(' ')
  })

  it('weighs CJK, emoji and links as X does', () => {
    expect(xLength('abc')).toBe(3)
    expect(xLength('日本')).toBe(4)
    expect(xLength('…')).toBe(2)
    expect(xLength('see https://example.com/a/very/long/path/that/is/longer/than/23')).toBe(4 + 23)
    expect(xLength('on example.com.')).toBe(3 + 23 + 1)
    const cjk = '比特币'.repeat(100)
    const t = marketShareText({ question: cjk, prices: [0.5, 0.5] })
    expect(posted(t)).toBeLessThanOrEqual(X_LIMIT)
    expect(t).toMatch(/^[比特币]+… Yes 50\.0% on Veiled Markets/)
  })

  it('newlines and control characters in a question become single spaces', () => {
    expect(marketShareText({ question: 'Will it\n\nrain\u0007 today?', prices: [0.5, 0.5] })).toMatch(/^Will it rain today\? Yes 50\.0%/)
  })

  it('carries only the public fields it is given: no position, balance or wallet', () => {
    const withPrivate = {
      question: Q,
      outcomeLabels: ['Yes', 'No'],
      prices: [0.4761, 0.5239],
      position: '12.5 Yes shares',
      balance: '1234.56 USDC',
      wallet: 'DVss8NtavX2i5JPUYmjZqpHdvrHyGLE728vFBM6jQo3r',
    }
    const t = marketShareText(withPrivate)
    for (const secret of ['12.5', 'shares', '1234', 'USDC', 'DVss8', 'wallet', 'balance']) expect(t).not.toContain(secret)
  })
})

describe('turboShareText and launchShareText', () => {
  it('a turbo symbol and its window', () => {
    expect(turboShareText({ symbol: 'sol', name: 'Solana', minutes: 5 })).toBe(
      'Will Solana (SOL) go up or down in the next 5 minutes? Rolling rounds on Veiled Markets, private prediction markets on Solana.',
    )
    expect(turboShareText({ symbol: 'XYZ', minutes: 1 })).toContain('Will XYZ go up or down in the next 1 minute?')
  })

  it("a launch's opening odds and progress, or that nobody pledged yet", () => {
    const base = { question: Q, outcomeLabels: ['Yes', 'No'] }
    expect(launchShareText({ ...base, openYesBps: 6153, progressBps: 6500, state: 'funding' })).toBe(
      `${Q} Opens at Yes 61.5%, 65% funded. A crowd-seeded launch on Veiled Markets, private prediction markets on Solana.`,
    )
    expect(launchShareText({ ...base, openYesBps: null, progressBps: 0, state: 'funding' })).toBe(
      `${Q} No pledges yet. A crowd-seeded launch on Veiled Markets, private prediction markets on Solana.`,
    )
    expect(launchShareText({ ...base, openYesBps: 4761, progressBps: 10_000, state: 'graduated' })).toContain('Opened at Yes 47.6% after a crowd-seeded launch')
    expect(launchShareText({ ...base, openYesBps: 4761, progressBps: 2_000, state: 'closed' })).toBe(
      `${Q} A crowd-seeded launch on Veiled Markets, private prediction markets on Solana.`,
    )
  })
})

describe('share links', () => {
  const text = 'Will A&B hit 100%? Yes 47.6% on Veiled Markets #1'
  const url = 'https://veiledmarkets.xyz/market/5434802403434267666?x=1&y=2'

  it('X: the compose intent with text and url, each fully encoded', () => {
    const u = new URL(xIntentUrl(text, url))
    expect(u.origin + u.pathname).toBe('https://x.com/intent/post')
    expect(u.searchParams.get('text')).toBe(text)
    expect(u.searchParams.get('url')).toBe(url)
    expect(xIntentUrl(text, url)).not.toMatch(/[ #&]A|&B|#1/)
  })

  it('Telegram: the share sheet with url and text', () => {
    const u = new URL(telegramShareUrl(text, url))
    expect(u.origin + u.pathname).toBe('https://t.me/share/url')
    expect(u.searchParams.get('url')).toBe(url)
    expect(u.searchParams.get('text')).toBe(text)
  })
})

describe('fitShareText', () => {
  it('a single word longer than the room is cut by characters', () => {
    const t = fitShareText('x'.repeat(400), 'tail.', 50)
    expect(xLength(t)).toBeLessThanOrEqual(50)
    expect(t).toMatch(/^x+… tail\.$/)
  })
})
