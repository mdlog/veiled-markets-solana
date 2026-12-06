// What the Share menu posts: a line of public text (the question and its odds, a turbo symbol and its window, a launch's
// opening odds and progress) and the page's canonical URL. The builders take only public market data by type, so a
// position, a balance or a wallet address cannot reach a post.
//
// X counts a post's characters with weights (twitter-text v3): most Latin, Greek, Cyrillic and general punctuation weigh
// 1, everything else (CJK, emoji, the ellipsis) 2, and any link 23 whatever its length. The intent adds the page URL
// after the text, so the text keeps to 280 − 23 − 1 = 256.

export const X_LIMIT = 280
export const X_URL_WEIGHT = 23
/** The most the text may weigh beside the link: X joins them with a space. */
export const SHARE_TEXT_MAX = X_LIMIT - X_URL_WEIGHT - 1

const SITE = 'on Veiled Markets, private prediction markets on Solana.'
const ELLIPSIS = '…'

// twitter-text v3: code points in these ranges weigh 1, all others 2.
const LIGHT: ReadonlyArray<readonly [number, number]> = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]]
// A token X would link (a URL, or a bare domain such as example.com): it weighs 23. Erring towards a link only makes a
// text shorter, never too long.
const LINKISH = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/i

function charsWeight(s: string): number {
  let n = 0
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0
    n += LIGHT.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2
  }
  return n
}

/** A text's length as X counts it. */
export function xLength(text: string): number {
  let n = 0
  for (const token of text.split(/(\s+)/)) {
    const core = token.replace(/[)\]}>,.;:!?'"]+$/, '')
    n += core && LINKISH.test(core) ? X_URL_WEIGHT + charsWeight(token.slice(core.length)) : charsWeight(token)
  }
  return n
}

/** One line: control characters and runs of whitespace become single spaces. */
export function oneLine(s: string): string {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * `lead` then `tail`, within `max` as X counts it. The lead (a question) is cut at a word, with an ellipsis, when the
 * two do not fit; the tail (the odds and the site) is kept whole.
 */
export function fitShareText(lead: string, tail: string, max = SHARE_TEXT_MAX): string {
  const q = oneLine(lead)
  const t = oneLine(tail)
  const join = (a: string) => (a && t ? `${a} ${t}` : a || t)
  if (xLength(join(q)) <= max) return join(q)
  if (xLength(t) + 1 + charsWeight(ELLIPSIS) > max) return t ? fitShareText(t, '', max) : ''
  const words = q.split(' ')
  while (words.length > 1) {
    words.pop()
    const cut = words.join(' ').replace(/[\s,;:.\-–—(]+$/, '')
    const s = join(`${cut}${ELLIPSIS}`)
    if (cut && xLength(s) <= max) return s
  }
  // One word longer than the room: cut it by characters.
  const chars = [...q]
  while (chars.length > 1) {
    chars.pop()
    const s = join(`${chars.join('')}${ELLIPSIS}`)
    if (xLength(s) <= max) return s
  }
  return t
}

const pct = (p: number | undefined) => (typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1 ? `${(p * 100).toFixed(1)}%` : null)
const bpsPct = (b: number | null | undefined) => (typeof b === 'number' && Number.isFinite(b) && b >= 0 && b <= 10_000 ? `${(b / 100).toFixed(1)}%` : null)
const labelOr = (labels: readonly string[] | undefined, i: number, fallback: string) => oneLine(labels?.[i] ?? '') || fallback

export type MarketShareState = 'open' | 'closed' | 'resolved' | 'cancelled'

/** The public facts of a market a post may carry. */
export interface MarketShareInput {
  question: string
  outcomeLabels?: readonly string[]
  /** Each outcome's price, 0..1. */
  prices?: readonly number[]
  state?: MarketShareState
  /** The winning outcome's label, once resolved. */
  winnerLabel?: string
}

/**
 * "Will SOL-USD close at or above $60 on Coinbase on 12 December? Yes 47.6% on Veiled Markets, private prediction
 * markets on Solana." A two-outcome market shows its first outcome; more show the one in the lead.
 */
export function marketShareText({ question, outcomeLabels, prices = [], state = 'open', winnerLabel }: MarketShareInput): string {
  let odds: string | null = null
  if (prices.length >= 2) {
    const i = prices.length === 2 ? 0 : prices.reduce((best, p, k) => (p > prices[best] ? k : best), 0)
    const p = pct(prices[i])
    if (p) odds = `${labelOr(outcomeLabels, i, i === 0 ? 'Yes' : `Outcome ${i + 1}`)} ${p}`
  }
  let lead: string | null
  if (state === 'resolved') lead = winnerLabel && oneLine(winnerLabel) ? `Resolved ${oneLine(winnerLabel)}` : 'Resolved'
  else if (state === 'cancelled') lead = 'Cancelled'
  else if (state === 'closed') lead = odds ? `Closed at ${odds}` : 'Trading closed'
  else lead = odds
  return fitShareText(question, lead ? `${lead} ${SITE}` : `On ${SITE.slice(3)}`)
}

/** The public facts of a turbo symbol a post may carry. */
export interface TurboShareInput {
  symbol: string
  /** "Solana", when known. */
  name?: string
  /** The round's length. */
  minutes: number
}

/** "Will Solana (SOL) go up or down in the next 5 minutes? Rolling rounds on Veiled Markets, …" */
export function turboShareText({ symbol, name, minutes }: TurboShareInput): string {
  const sym = oneLine(symbol).toUpperCase()
  const who = name && oneLine(name) && oneLine(name).toUpperCase() !== sym ? `${oneLine(name)} (${sym})` : sym
  const m = Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 5
  return fitShareText(`Will ${who} go up or down in the next ${m} minute${m === 1 ? '' : 's'}?`, `Rolling rounds ${SITE}`)
}

export type LaunchShareState = 'funding' | 'graduated' | 'closed' | 'cancelled'

/** The public facts of a launch a post may carry (pledge totals are public aggregates; no single pledge is). */
export interface LaunchShareInput {
  question: string
  outcomeLabels?: readonly string[]
  /** The implied opening Yes odds in basis points; null before any pledge. */
  openYesBps: number | null
  /** Pledged / threshold in basis points. */
  progressBps: number
  state: LaunchShareState
}

/** "Will … ? Opens at Yes 61.5%, 65% funded. A crowd-seeded launch on Veiled Markets, …" */
export function launchShareText({ question, outcomeLabels, openYesBps, progressBps, state }: LaunchShareInput): string {
  const yes = labelOr(outcomeLabels, 0, 'Yes')
  const odds = bpsPct(openYesBps)
  const funded = `${Math.floor(Math.min(10_000, Math.max(0, Number(progressBps) || 0)) / 100)}% funded`
  const launch = `A crowd-seeded launch ${SITE}`
  let tail: string
  if (state === 'graduated') tail = odds ? `Opened at ${yes} ${odds} after a crowd-seeded launch ${SITE}` : launch
  else if (state === 'funding') tail = odds ? `Opens at ${yes} ${odds}, ${funded}. ${launch}` : `No pledges yet. ${launch}`
  else tail = launch
  return fitShareText(question, tail)
}

/** X's compose box, filled with the text and the link. */
export function xIntentUrl(text: string, url: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`
}

/** Telegram's share sheet (choose a chat), with the link and the text. */
export function telegramShareUrl(text: string, url: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`
}

const SITE_ORIGIN = 'https://veiledmarkets.xyz'

/** The absolute URL of an app path on the origin this page was opened at (the public site outside a browser). */
export function shareUrlFor(path: string): string {
  const origin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null' ? window.location.origin : SITE_ORIGIN
  return new URL(path, origin).href
}

/** Copies text: the async clipboard where allowed, else a hidden textarea and execCommand. False when neither works. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall back below */
  }
  if (typeof document === 'undefined') return false
  const ta = document.createElement('textarea')
  try {
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    ta.remove()
  }
}
