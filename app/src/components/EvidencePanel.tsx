// "AI forecast and evidence" on a venue market's page (EVIDENCE-DESIGN §5, App): the AI judge's forecast path next to
// the market price, the evidence queue with each item's verdict and forecast move, and "Send evidence" while the
// pot is open. Sending is a private action (EVIDENCE_COMMIT): the stake and the relayer fee come from the private
// balance, the wallet signs nothing, and the text stays hidden until the pot's cutoff. An item is a note of up to 6,000
// characters, up to 2 links and up to 2 attached files (CSV, text, JSON, PDF, PNG or JPEG, 1 MiB each); from the cutoff
// each file opens from the API in a new tab.
//
// Colours follow the rest of the app: the market's public price is "day" blue (as on the price chart), the AI's
// forecast is the brand gold, moves toward an outcome are yes-green and away from it no-red.
//
// Type follows the market page: the section title as "Market Sentiment" (text-lg), the pot as the page's stat tiles,
// figures in the sans face with tabular numbers (mono only for a model name), and secondary text in surface-300 or
// lighter, the shades that read on both themes (surface-500 and 600 sink into the dark theme's background).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { forecastTickGap, forecastTickLabel } from '@/lib/forecast-axis'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Clock, Coins, ExternalLink, FileText, Loader2, Paperclip, Send, Wallet, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useThemeInk } from '@/lib/theme-colors'
import { useLiveCountdown } from '@/hooks/useGlobalTicker'
import { OUTCOME_STYLE_TOKENS } from '@/lib/market-outcomes'
import { explorerTx } from '@/lib/solana/explorer'
import { formatUsdc, formatUsdcChange } from '@/lib/solana/format'
import { explainError } from '@/lib/solana/errors'
import { chainPriceHistory, type PricePoint } from '@/lib/solana/history'
import { usePrivateConfig } from '@/lib/solana/mode'
import type { PrivateStep } from '@/lib/solana/private'
import { useVault } from '@/lib/solana/vault'
import { useOneActionFunding } from '@/lib/solana/funding'
import {
  EVIDENCE_FILE_ACCEPT,
  EVIDENCE_FILES_MAX,
  EVIDENCE_LINKS_MAX,
  EVIDENCE_NOTE_MAX,
  VERDICT_HELP,
  VERDICT_LABEL,
  authorLabel,
  checkEvidenceFileList,
  checkEvidenceInput,
  duplicateOfReceipt,
  judgeSupport,
  evidenceFileHref,
  evidenceFileLabel,
  evidenceFileName,
  evidenceOpen,
  evidenceReceiptUrl,
  formatFileSize,
  isEvidenceImage,
  itemGains,
  ownEvidence,
  ownEvidenceStatus,
  ownItemIds,
  readEvidenceFee,
  readEvidenceFiles,
  readEvidenceReceipt,
  sendEvidence,
  useEvidence,
  type EvidenceFileInfo,
  type EvidenceItem,
  type EvidencePot,
  type EvidenceReceipt,
  type JudgeSupport,
  type EvidenceView,
  type SentEvidence,
} from '@/lib/solana/evidence'
import { FundingNotice } from '@/components/solana/FundingNotice'
import { UnlockGate } from '@/components/solana/UnlockGate'

// The AI forecast in gold, the market price in day blue: theme variables for HTML, themeInk() values for the chart.
const AI_COLOR = 'rgb(var(--lamp-dim))'
const MARKET_COLOR = 'rgb(var(--day))'

const pct = (bps: number) => `${Math.round(bps / 100)}%`
const nowSec = () => Math.floor(Date.now() / 1000)

function ago(t: number): string {
  const d = nowSec() - t
  if (d < 60) return 'just now'
  if (d < 3_600) return `${Math.floor(d / 60)} min ago`
  if (d < 86_400) return `${Math.floor(d / 3_600)} h ago`
  return `${Math.floor(d / 86_400)} d ago`
}

const SEND_STEP: Record<PrivateStep, string> = {
  unlocking: 'Unlocking your notes…',
  syncing: 'Reading your notes…',
  merging: 'Merging notes…',
  proving: 'Proving in this browser…',
  relaying: 'Relaying (the wallet signs nothing)…',
  done: 'Sent.',
}

/** The verdict's colour: new information in gold, refusals quiet, a pending item amber. */
/** The outcome buttons sit in one row of 2, 3 or 4 (two rows of two on a phone for 4). */
const OUTCOME_COLUMNS: Record<number, string> = { 2: 'grid-cols-2', 3: 'grid-cols-1 sm:grid-cols-3', 4: 'grid-cols-2 sm:grid-cols-4' }

const VERDICT_TONE: Record<number, string> = {
  0: 'border-amber-400/25 bg-amber-400/10 text-amber-200',
  1: 'border-brand-400/30 bg-brand-400/10 text-brand-200',
  2: 'border-white/[0.08] bg-white/[0.03] text-surface-300',
  3: 'border-orange-400/25 bg-orange-400/10 text-orange-200',
  4: 'border-white/[0.08] bg-white/[0.03] text-surface-300',
}

// ------------------------------------------------------------------ the chart

interface Row {
  t: number
  ai?: number
  market?: number
}

function chartRows(view: EvidenceView, prices: PricePoint[] | null, outcome: number, end: number): Row[] {
  const rows: Row[] = []
  // A point the API has no block time for yet (t null) is left out; the pot's current forecast still ends the line.
  for (const f of view.forecast) if (f.t !== null && f.p.length > outcome) rows.push({ t: f.t, ai: (f.p[outcome] ?? 0) / 100 })
  const from = rows[0]?.t ?? 0
  for (const p of prices ?? []) {
    const t = Math.floor(p.t / 1000)
    if (t >= from - 3_600 && p.p.length > outcome) rows.push({ t, market: (p.p[outcome] ?? 0) * 100 })
  }
  rows.sort((a, b) => a.t - b.t)
  // Each line holds its last value to the right edge (now, or the close once the market closed).
  const now = view.pot?.forecast[outcome]
  const lastAi = now !== undefined && rows.some((r) => r.ai !== undefined) ? now / 100 : [...rows].reverse().find((r) => r.ai !== undefined)?.ai
  const lastMarket = [...rows].reverse().find((r) => r.market !== undefined)?.market
  const right = Math.max(end, rows[rows.length - 1]?.t ?? end)
  if (rows.length) rows.push({ t: right, ...(lastAi !== undefined ? { ai: lastAi } : {}), ...(lastMarket !== undefined ? { market: lastMarket } : {}) })
  return rows
}

function ForecastChart({ rows, label }: { rows: Row[]; label: string }) {
  const from = rows[0]?.t ?? 0
  const to = rows[rows.length - 1]?.t ?? 0
  const { ink, panel, day, lampDim } = useThemeInk()
  // The time alone within one day; the day too once the chart crosses midnight; the day alone over three days.
  const tick = (t: number) => forecastTickLabel(t, from, to)
  return (
    <figure className="m-0">
      <div className="h-[220px] w-full" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          {/* Axes, grid and tooltip as on the price chart (ProbabilityChart), so the two charts read alike. */}
          <LineChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: -14 }}>
            <CartesianGrid stroke={ink(0.04)} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="t" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={tick} tick={{ fontSize: 10, fill: ink(0.35) }} stroke={ink(0.15)} tickLine={false} minTickGap={forecastTickGap(from, to)} />
            <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} tick={{ fontSize: 10, fill: ink(0.35) }} axisLine={false} tickLine={false} />
            <Tooltip
              contentStyle={{ backgroundColor: panel('15, 15, 25', 0.95), border: `1px solid ${ink(0.1)}`, borderRadius: '8px', fontSize: '12px', backdropFilter: 'blur(8px)' }}
              labelFormatter={(t) => new Date(Number(t) * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              formatter={(v, name) => [`${Number(v).toFixed(1)}%`, name === 'ai' ? 'AI forecast' : 'Market price']}
            />
            <Line type="stepAfter" dataKey="market" stroke={day} strokeWidth={1.5} strokeDasharray="4 3" dot={false} connectNulls isAnimationActive={false} />
            <Line type="stepAfter" dataKey="ai" stroke={lampDim} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="sr-only">The AI forecast and the market price for {label} over time.</figcaption>
    </figure>
  )
}

// ------------------------------------------------------------------ one item

/** Where the forecast for the chosen outcome was before the item and where the item left it. */
function MoveBar({ before, after }: { before: number; after: number }) {
  const lo = Math.min(before, after) / 100
  const hi = Math.max(before, after) / 100
  const up = after > before
  const flat = after === before
  return (
    <div className="relative h-1.5 w-24 shrink-0 rounded-full bg-white/[0.06]" aria-hidden>
      {!flat && <div className={cn('absolute inset-y-0 rounded-full', up ? 'bg-yes-500/70' : 'bg-no-500/70')} style={{ left: `${lo}%`, width: `${Math.max(hi - lo, 1.5)}%` }} />}
      <div className="absolute top-1/2 h-2.5 w-0.5 -translate-y-1/2 rounded bg-surface-300" style={{ left: `calc(${after / 100}% - 1px)` }} />
    </div>
  )
}

/**
 * What a judged item gains or loses on its stake for each result, as the pot stands now (before a claim's relayer
 * fee): what the program would pay it if that outcome won. Every verdict but "New information" pays the stake back.
 */
function ItemPayout({ item, pot, labels }: { item: EvidenceItem; pot: EvidencePot; labels: string[] }) {
  const gains = itemGains(item, pot)
  if (!gains) return null
  const flat = gains.every((g) => g === 0n)
  return (
    <>
      <p
        className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs text-surface-300"
        data-testid="evidence-payout"
        title={`What this item gains or loses on its ${formatUsdc(item.stake)} stake if each outcome wins, as the pot stands now, before the claim's relayer fee`}
      >
        {flat
          ? <span>Stake back whatever the result</span>
          : gains.map((g, i) => (
              <span key={i}>
                If {labels[i] ?? `Outcome ${i + 1}`} wins{' '}
                <span className={cn('font-semibold tabular-nums', g > 0n ? 'text-yes-400' : g < 0n ? 'text-no-400' : 'text-surface-200')}>{formatUsdcChange(g, { unit: false })}</span>
              </span>
            ))}
      </p>
      {item.prepaid > 0n && (
        <p className="mt-0.5 text-xs text-surface-300" data-testid="evidence-advance" title="Paid out of the pot before the result: part of the payout above, never more than its worst case">
          {formatUsdc(item.prepaid)} of it paid early as an advance
        </p>
      )}
    </>
  )
}

/**
 * An item's attached files by name, type and size. Once public (from the cutoff) each opens from the API in a new tab,
 * an image with a small thumbnail; this browser's own item before the cutoff lists them without links.
 */
function ItemFiles({ files }: { files: EvidenceFileInfo[] }) {
  return (
    <ul className="mt-2.5 space-y-1.5" aria-label="Attached files" data-testid="evidence-files">
      {files.map((f) => {
        const href = evidenceFileHref(f)
        const inner = (
          <>
            {href && isEvidenceImage(f.type) ? (
              <img src={href} alt="" loading="lazy" className="h-8 w-8 shrink-0 rounded-md border border-white/[0.06] object-cover" />
            ) : (
              <FileText aria-hidden className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="break-all">{f.name}</span>
            <span className="shrink-0 tabular-nums text-surface-300">{evidenceFileLabel(f.type)} · {formatFileSize(f.bytes)}</span>
            {href && <ExternalLink aria-hidden className="h-3 w-3 shrink-0" />}
          </>
        )
        return (
          <li key={`${f.sha256}:${f.name}`} data-testid="evidence-file">
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-xs text-brand-400 hover:text-brand-300" title={`sha256 ${f.sha256}`}>
                {inner}
              </a>
            ) : (
              <span className="inline-flex items-center gap-2 text-xs text-surface-200" title={`sha256 ${f.sha256}`}>{inner}</span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

export interface EvidenceItemRowProps {
  item: EvidenceItem
  pot: EvidencePot
  labels: string[]
  outcome: number
  label: string
  mine: boolean
  revealed: boolean
}

/** A note longer than this shows its start, with a button for the rest (notes run to 6,000 characters). */
export const NOTE_PREVIEW_CHARS = 600

/** An item's note: whole when short; otherwise its first lines, cut at a line or word end, and "Show the whole note". */
export function EvidenceNote({ note }: { note: string }) {
  const [open, setOpen] = useState(false)
  const long = note.length > NOTE_PREVIEW_CHARS + 100
  let shown = note
  if (long && !open) {
    const cut = note.slice(0, NOTE_PREVIEW_CHARS)
    const end = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '))
    shown = `${(end > NOTE_PREVIEW_CHARS / 2 ? cut.slice(0, end) : cut).trimEnd()}…`
  }
  return (
    <>
      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-surface-200" data-testid="evidence-note">{shown}</p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mt-1.5 rounded text-xs font-medium text-brand-400 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400/60"
          data-testid="evidence-note-toggle"
        >
          {open ? 'Show less' : `Show the whole note (${note.length.toLocaleString('en-US')} characters)`}
        </button>
      )}
    </>
  )
}

/** Under an accepted item, once receipts are public: the page that holds its claim and the characters the judge found there. */
export function JudgeSupportLine({ support }: { support: JudgeSupport }) {
  return (
    <p className="mt-2 text-xs leading-relaxed text-surface-300" data-testid="evidence-support">
      The judge found it in{' '}
      <a href={support.url} target="_blank" rel="noopener noreferrer" className="font-medium text-surface-200 hover:text-white">{support.host}</a>
      : <q className="text-surface-200">{support.quote}</q>
    </p>
  )
}

export function EvidenceItemRow({ item, pot, labels, outcome, label, mine, revealed }: EvidenceItemRowProps) {
  const own = mine ? ownEvidence(item.itemId) : null
  const content = item.content ?? own
  // This browser's own content the API has not stored: it is sent again on the next visit, unless its files are gone.
  const status = mine && !item.content && !item.judged ? ownEvidenceStatus(item.itemId) : null
  const before = item.pRefresh?.[outcome]
  const after = item.pAfter?.[outcome]
  const moved = before !== undefined && after !== undefined
  // A duplicate of an earlier item names it (in its receipt, at any time): the chain's commit order is what proves who
  // was first. From the cutoff the whole receipt is public: an accepted item's shows the page that holds its claim.
  const [receipt, setReceipt] = useState<EvidenceReceipt | null>(null)
  const wanted = item.receiptHash && (item.verdict === 2 || (revealed && item.verdict === 1)) ? item.receiptHash : null
  useEffect(() => {
    if (!wanted) return
    let live = true
    readEvidenceReceipt(wanted)
      .then((r) => { if (live) setReceipt(r) })
      .catch(() => {})
    return () => { live = false }
  }, [wanted])
  const firstIndex = item.verdict === 2 ? duplicateOfReceipt(receipt) : null
  const support = item.verdict === 1 ? judgeSupport(receipt) : null
  return (
    // Two columns: the item's number, then everything about it, so every line under the verdict starts at one edge.
    <li className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3 py-4" data-testid="evidence-item" data-index={item.index} data-verdict={item.verdict}>
      <span className="pt-0.5 text-sm font-medium tabular-nums text-surface-300">#{item.index}</span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium', VERDICT_TONE[item.verdict])} title={VERDICT_HELP[item.verdict]}>
            {item.verdict === 0 && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-300" aria-hidden />}
            {VERDICT_LABEL[item.verdict]}
          </span>
          {firstIndex !== null && (
            <span className="text-xs text-surface-300" data-testid="evidence-duplicate-of" title="The earlier item was committed on chain first: its slot is the proof">
              #{firstIndex} was first
            </span>
          )}
          {mine && <span className="rounded-full border border-white/[0.08] px-2.5 py-0.5 text-xs font-medium text-surface-200">Yours</span>}
          <span className="ml-auto flex items-center gap-3">
            {moved ? (
              <span className="flex items-center gap-2.5" title={`${label}: ${pct(before)} before, ${pct(after)} after`}>
                <MoveBar before={before} after={after} />
                <span className="text-sm tabular-nums text-surface-200" data-testid="evidence-move">
                  {pct(before)} <span className="text-surface-300">to</span>{' '}
                  <span className={cn('font-semibold', after > before ? 'text-yes-400' : after < before ? 'text-no-400' : 'text-surface-200')}>{pct(after)}</span>
                </span>
              </span>
            ) : (
              <span className="text-xs text-surface-300">{item.judged ? 'No forecast change' : 'Not read yet'}</span>
            )}
          </span>
        </div>
        {item.judged && item.verdict > 1 && (
          <p className="mt-2 text-xs leading-relaxed text-surface-300" data-testid="evidence-verdict-help">{VERDICT_HELP[item.verdict]}</p>
        )}
        {support && <JudgeSupportLine support={support} />}
        <ItemPayout item={item} pot={pot} labels={labels} />
        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-surface-300">
          <span>
            Sent {ago(item.committedAt)}
            {item.content && (
              item.content.author ? (
                <> by <Link to={`/leaderboard?handle=${encodeURIComponent(item.content.author.key)}`} className="font-medium text-surface-200 hover:text-brand-300" data-testid="evidence-author">{authorLabel(item.content.author)}</Link></>
              ) : (
                <span data-testid="evidence-author"> by an anonymous sender</span>
              )
            )}
            {item.content?.declared && (
              <span data-testid="evidence-declared" title="Declared by the sender: committed with the item, not verified">
                {' '}(declared model <span className="font-mono text-surface-200">{item.content.declared.model}</span>
                {item.content.declared.agent && <>, {item.content.declared.agent}</>})
              </span>
            )}
          </span>
          {item.tx && (
            <a href={explorerTx(item.tx)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-white">
              Transaction <ExternalLink aria-hidden className="h-3 w-3" />
            </a>
          )}
          {item.receiptHash && (
            <a href={evidenceReceiptUrl(item.receiptHash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-400 hover:text-brand-300" data-testid="evidence-receipt">
              Judge’s receipt <ExternalLink aria-hidden className="h-3 w-3" />
            </a>
          )}
        </div>
        {content ? (
          <div className="mt-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3" data-testid="evidence-content">
            {!item.content && <p className="mb-1.5 text-xs font-medium text-surface-300">Only you see this until the cutoff.</p>}
            <EvidenceNote note={content.note} />
            {content.links.length > 0 && (
              <ul className="mt-2.5 space-y-1">
                {content.links.map((l) => (
                  <li key={l}>
                    <a href={l} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 break-all text-xs text-brand-400 hover:text-brand-300">
                      {l} <ExternalLink aria-hidden className="h-3 w-3 shrink-0" />
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {content.files && content.files.length > 0 && <ItemFiles files={content.files} />}
          </div>
        ) : (
          !revealed && <p className="mt-1.5 text-xs text-surface-300">The text is hidden until the cutoff.</p>
        )}
        {(status === 'pending' || status === 'files-lost') && (
          <p className="mt-2 text-xs text-amber-200" data-testid="evidence-content-status" data-status={status}>
            {status === 'files-lost'
              ? 'Content not stored: this browser no longer has the attached files, so it cannot send them. Content that never reaches the judge is ruled “could not be checked” and the stake comes back.'
              : 'Content not stored yet: this browser sends it again when you come back to this market. Content that never arrives gets the stake back.'}
          </p>
        )}
      </div>
    </li>
  )
}

// ------------------------------------------------------------------ sending

export interface EvidenceSendFormProps {
  marketId: string
  stake: bigint
  onSent: (r: SentEvidence) => void
  /** The form's starting note and files (the server-rendered tests set them). */
  initial?: { note?: string; files?: File[] }
}

export function EvidenceSendForm({ marketId, stake, onSent, initial }: EvidenceSendFormProps) {
  const vault = useVault()
  const cfg = usePrivateConfig()
  const [note, setNote] = useState(initial?.note ?? '')
  const [links, setLinks] = useState<string[]>(['', ''])
  const [files, setFiles] = useState<File[]>(initial?.files ?? [])
  const [fileError, setFileError] = useState<string | null>(null)
  const [fee, setFee] = useState<bigint | null>(null)
  const [feeError, setFeeError] = useState<string | null>(null)
  const [feeTry, setFeeTry] = useState(0)
  const [step, setStep] = useState<PrivateStep | null>(null)
  const [error, setError] = useState<string | null>(null)
  const attach = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let live = true
    setFeeError(null)
    // The relayer's quote prices the send; without one there is no send.
    void readEvidenceFee(marketId, stake).then(
      (f) => live && setFee(f),
      (e) => live && setFeeError(explainError(e).title),
    )
    return () => { live = false }
  }, [marketId, stake, feeTry])
  // The bytes are read as soon as files are picked, so a file the API would refuse is named before the send.
  useEffect(() => {
    setFileError(null)
    if (!files.length || checkEvidenceFileList(files)) return
    let live = true
    readEvidenceFiles(files).then(
      () => undefined,
      (e) => live && setFileError(explainError(e).title),
    )
    return () => { live = false }
  }, [files])
  const need = fee === null ? 0n : stake + fee
  const funding = useOneActionFunding(need, vault.snapshot, vault.wallet, BigInt(cfg?.minDeposit ?? 0))
  const short = funding !== null && funding.status !== 'ok'
  const filled = links.map((l) => l.trim()).filter(Boolean)
  const problem = (note.trim() ? checkEvidenceInput({ note, links: filled }) : null) ?? checkEvidenceFileList(files) ?? fileError
  const ready = vault.status === 'ready'

  const send = async () => {
    setError(null)
    setStep('unlocking')
    try {
      const r = await sendEvidence({ marketId, note, links: filled, files, onStep: setStep })
      setNote('')
      setLinks(['', ''])
      setFiles([])
      void vault.refresh()
      onSent(r)
    } catch (e) {
      const x = explainError(e)
      setError([x.title, x.next].filter(Boolean).join(' '))
    } finally {
      setStep(null)
    }
  }

  const remove = (i: number) => {
    setFiles((prev) => prev.filter((_, j) => j !== i))
    // The remove button goes with its row: keyboard focus moves on to the picker.
    requestAnimationFrame(() => attach.current?.focus())
  }

  return (
    <form
      className="space-y-4 rounded-xl border border-white/[0.06] bg-white/[0.02] p-4 lg:p-5"
      aria-label="Send evidence"
      onSubmit={(e) => {
        e.preventDefault()
        if (!problem && note.trim() && !short && step === null) void send()
      }}
    >
      <div>
        <label htmlFor="evidence-note" className="mb-1.5 block text-sm font-medium text-white">What did you find?</label>
        <textarea
          id="evidence-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={EVIDENCE_NOTE_MAX}
          rows={6}
          placeholder="Dated facts the forecast may not know yet, where each comes from, and your own arithmetic."
          className="input-field min-h-[96px] resize-y text-sm"
          aria-describedby="evidence-note-count"
          disabled={step !== null}
        />
        <p id="evidence-note-count" className="mt-1 text-right text-xs tabular-nums text-surface-300" data-testid="evidence-note-count">
          {note.length.toLocaleString('en-US')} / {EVIDENCE_NOTE_MAX.toLocaleString('en-US')}
          <span className="sr-only"> characters</span>
        </p>
      </div>
      <div className="space-y-2">
        {Array.from({ length: EVIDENCE_LINKS_MAX }, (_, i) => (
          <div key={i}>
            <label htmlFor={`evidence-link-${i}`} className="sr-only">Source link {i + 1} (optional)</label>
            <input
              id={`evidence-link-${i}`}
              type="url"
              inputMode="url"
              value={links[i] ?? ''}
              onChange={(e) => setLinks((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
              placeholder={`Source link ${i + 1} (optional, https://…)`}
              className="input-field text-sm"
              disabled={step !== null}
            />
          </div>
        ))}
      </div>
      <div data-testid="evidence-attach">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium text-white">Files <span className="font-normal text-surface-300">(optional)</span></p>
          <p className="text-xs tabular-nums text-surface-300" data-testid="evidence-file-count">
            {files.length} / {EVIDENCE_FILES_MAX}
            <span className="sr-only"> files</span>
          </p>
        </div>
        <p id="evidence-files-help" className="mt-1 text-xs leading-relaxed text-surface-300">
          Up to {EVIDENCE_FILES_MAX} files of 1 MiB each: CSV, text, JSON, PDF, PNG or JPEG. The judge reads them as your
          own material and checks them against your links and the public record. Hidden until the cutoff, like the note.
        </p>
        {files.length > 0 && (
          <ul className="mt-2 space-y-1.5" aria-label="Files to attach" data-testid="evidence-file-list">
            {files.map((f, i) => (
              <li key={`${i}:${f.name}`} className="flex items-center gap-2 rounded-lg border border-white/[0.04] bg-white/[0.02] px-3 py-1.5 text-xs" data-testid="evidence-file">
                <FileText aria-hidden className="h-3.5 w-3.5 shrink-0 text-surface-300" />
                <span className="min-w-0 flex-1 truncate text-surface-200" title={f.name}>{evidenceFileName(f.name)}</span>
                <span className="shrink-0 tabular-nums text-surface-300">{formatFileSize(f.size)}</span>
                <button
                  type="button"
                  onClick={() => remove(i)}
                  disabled={step !== null}
                  aria-label={`Remove ${f.name}`}
                  className="shrink-0 rounded p-0.5 text-surface-300 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400/40 disabled:opacity-50"
                >
                  <X aria-hidden className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {files.length < EVIDENCE_FILES_MAX && (
          <label
            className={cn(
              'mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-1.5 text-xs font-medium text-surface-200 transition-colors hover:bg-white/[0.04] hover:text-white focus-within:ring-2 focus-within:ring-brand-400/40',
              step !== null && 'pointer-events-none opacity-50',
            )}
          >
            <Paperclip aria-hidden className="h-3.5 w-3.5" /> Attach files
            <input
              ref={attach}
              type="file"
              multiple
              accept={EVIDENCE_FILE_ACCEPT}
              className="sr-only"
              aria-describedby="evidence-files-help"
              disabled={step !== null}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? [])
                if (picked.length) setFiles((prev) => [...prev, ...picked])
                // Cleared, so the same file can be picked again after it is removed.
                e.target.value = ''
              }}
            />
          </label>
        )}
      </div>

      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm" data-testid="evidence-cost">
        <dt className="text-surface-300">Your stake</dt>
        <dd className="text-right tabular-nums text-white">{formatUsdc(stake)}</dd>
        <dt className="text-surface-300">Relayer fee</dt>
        <dd className="text-right tabular-nums text-white">{fee === null ? '…' : formatUsdc(fee)}</dd>
        {/* One rule across both columns over the total. */}
        <div className="col-span-2 mt-0.5 grid grid-cols-[1fr_auto] gap-x-4 border-t border-white/[0.06] pt-2">
          <dt className="font-medium text-surface-200">From your private balance</dt>
          <dd className="text-right font-semibold tabular-nums text-white">{fee === null ? '…' : formatUsdc(need)}</dd>
        </div>
      </dl>
      <p className="text-xs leading-relaxed text-surface-300">
        If your evidence moves the forecast toward the outcome that wins, you get your stake back plus a share of the pot. If
        it moves it the wrong way, you lose part of the stake. Evidence the judge finds already known, off topic or
        impossible to check gets the stake back.
      </p>

      {ready ? <FundingNotice funding={funding} what="sending this evidence" /> : <UnlockGate compact />}
      {problem && <p role="alert" className="text-xs text-no-400">{problem}</p>}
      {feeError && fee === null && (
        <p role="alert" className="text-xs text-no-400">
          The relayer could not price this send: {feeError}{' '}
          <button type="button" onClick={() => setFeeTry((n) => n + 1)} className="text-brand-400 hover:text-brand-300">Try again</button>
        </p>
      )}
      {error && <p role="alert" className="text-xs text-no-400">{error}</p>}
      {ready && (
        <button
          type="submit"
          disabled={!note.trim() || problem !== null || short || fee === null || step !== null}
          className="btn-primary flex w-full items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {step ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Send aria-hidden className="h-4 w-4" />}
          {step ? SEND_STEP[step] : 'Send evidence'}
        </button>
      )}
    </form>
  )
}

// ------------------------------------------------------------------ the panel

export function EvidencePanel({ marketId, labels, prices }: { marketId: string; labels: string[]; prices: number[] }) {
  const { data: view, isLoading, error, refetch } = useEvidence(marketId)
  const [history, setHistory] = useState<PricePoint[] | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState<SentEvidence | null>(null)
  const [, setClock] = useState(0)

  useEffect(() => {
    let live = true
    const read = () => void chainPriceHistory(marketId).then((h) => live && setHistory(h)).catch(() => undefined)
    read()
    const t = setInterval(read, 30_000)
    return () => { live = false; clearInterval(t) }
  }, [marketId])
  // The cutoff countdown, and the moment the send form must go away.
  useEffect(() => {
    const t = setInterval(() => setClock((c) => c + 1), 1_000)
    return () => clearInterval(t)
  }, [])

  const pot = view?.pot ?? null
  const n = pot?.n ?? labels.length
  const leading = pot ? pot.forecast.indexOf(Math.max(...pot.forecast)) : 0
  const outcome = picked ?? Math.max(0, leading)
  const open = evidenceOpen(pot)
  // The lines run to now, moved on every 15 s so the chart is not redrawn every second.
  const end = Math.floor(nowSec() / 15) * 15
  const rows = useMemo(() => (view ? chartRows(view, history, outcome, end) : []), [view, history, outcome, end])
  const mine = useMemo(() => ownItemIds(marketId), [marketId, view])
  const revealed = !!pot && nowSec() >= pot.cutoff
  const label = labels[outcome] ?? `Outcome ${outcome + 1}`
  // The time left to send evidence, written as the page's "Ends In" (2d 18h 32m).
  const cutoffLeft = useLiveCountdown(pot ? pot.cutoff * 1000 : undefined)

  // Most venue markets have no pot: show nothing until the read says there is one, rather than a placeholder that vanishes.
  if (isLoading) return null
  if (error && !view) {
    return (
      <section className="glass-card p-5 text-sm text-surface-300 lg:p-6" aria-label="AI forecast and evidence">
        The AI forecast could not be read just now. <button type="button" onClick={refetch} className="font-medium text-brand-400 hover:text-brand-300">Try again</button>
      </section>
    )
  }
  if (!pot || !view) return null

  const items = [...view.items].reverse()
  return (
    <section className="glass-card overflow-hidden" aria-labelledby="evidence-title" data-testid="evidence-panel">
      <div className="p-5 lg:p-6">
        <h2 id="evidence-title" className="text-lg font-semibold text-white">AI forecast and evidence</h2>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-surface-300">
          An AI judge reads the evidence people send, in order, and updates its forecast. Evidence that moves it toward
          the right answer is paid from the pot.
        </p>

        {/* The pot, as the page's stat tiles (Volume, Liquidity, Ends In): two columns on a phone, three from sm */}
        <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="evidence-pot">
          <div className="rounded-xl bg-white/[0.02] p-4">
            <dt className="mb-1 flex items-center gap-2 text-sm text-surface-400"><Coins aria-hidden className="h-4 w-4" />Stake per item</dt>
            <dd className="text-lg font-bold tabular-nums text-white">{formatUsdc(pot.stake)}</dd>
          </div>
          <div className="rounded-xl bg-white/[0.02] p-4">
            <dt className="mb-1 flex items-center gap-2 text-sm text-surface-400"><Wallet aria-hidden className="h-4 w-4" />Reward pot</dt>
            <dd className="text-lg font-bold tabular-nums text-white">{formatUsdc(pot.subsidy)}</dd>
          </div>
          <div className="col-span-2 rounded-xl bg-white/[0.02] p-4 sm:col-span-1">
            <dt className="mb-1 flex items-center gap-2 text-sm text-surface-400"><Clock aria-hidden className="h-4 w-4" />Evidence closes</dt>
            <dd className="text-lg font-bold tabular-nums text-white" data-testid="evidence-cutoff">{open ? cutoffLeft : 'Closed'}</dd>
          </div>
        </dl>

        <div className={cn('mt-5 grid gap-2', OUTCOME_COLUMNS[n] ?? 'grid-cols-2')} role="radiogroup" aria-label="Outcome shown">
          {Array.from({ length: n }, (_, i) => {
            const on = i === outcome
            const ai = pot.forecast[i] ?? 0
            const market = prices[i]
            const name = labels[i] ?? `Outcome ${i + 1}`
            return (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setPicked(i)}
                className={cn(
                  'min-w-0 rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400/40',
                  on ? 'border-white/[0.18] bg-white/[0.05]' : 'border-white/[0.06] hover:border-white/[0.12] hover:bg-white/[0.03]',
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium text-white">
                  <span className={cn('h-2 w-2 shrink-0 rounded-full', OUTCOME_STYLE_TOKENS[i]?.dot ?? 'bg-surface-300')} aria-hidden />
                  <span className="truncate" title={name}>{name}</span>
                </span>
                <span className="mt-1 flex flex-wrap items-baseline gap-x-3 text-xs text-surface-300">
                  <span data-testid={`evidence-ai-${i}`}>AI <span className="font-semibold tabular-nums" style={{ color: AI_COLOR }}>{pct(ai)}</span></span>
                  {market !== undefined && <span>Market <span className="font-semibold tabular-nums" style={{ color: MARKET_COLOR }}>{Math.round(market * 100)}%</span></span>}
                </span>
              </button>
            )
          })}
        </div>

        <div className="mt-5">
          {rows.length > 1 ? <ForecastChart rows={rows} label={label} /> : <p className="py-8 text-center text-sm text-surface-300">The forecast path starts with the first judged item.</p>}
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-surface-300" aria-hidden>
            <span className="flex items-center gap-2"><span className="h-0.5 w-5 rounded" style={{ background: AI_COLOR }} />AI forecast for {label}</span>
            <span className="flex items-center gap-2"><span className="h-0 w-5 border-t-[1.5px] border-dashed" style={{ borderColor: MARKET_COLOR }} />Market price for {label}</span>
          </div>
        </div>
      </div>

      <div className="border-t border-white/[0.06] p-5 lg:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-base font-semibold text-white">
            Evidence
            <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-xs font-medium tabular-nums text-surface-200">{view.items.length}</span>
          </h3>
          {open ? (
            !sending && (
              <button type="button" onClick={() => { setSending(true); setSent(null) }} className="btn-primary inline-flex items-center gap-2 !rounded-lg !px-4 !py-2 text-sm">
                <Send aria-hidden className="h-4 w-4" /> Send evidence
              </button>
            )
          ) : (
            <p className="text-sm text-surface-300" data-testid="evidence-closed">Evidence closed at the cutoff{revealed ? '; every text is public now.' : '.'}</p>
          )}
        </div>

        {sent && (
          <div role="status" className="mt-3 rounded-lg border border-yes-500/20 bg-yes-500/[0.06] px-3 py-2.5 text-sm text-yes-300" data-testid="evidence-sent">
            <p>
              Sent{sent.index >= 0 ? ` as #${sent.index}` : ''}. The AI judge reads evidence in order, usually within minutes. Your
              stake is a private note in Portfolio.
            </p>
            {!sent.contentSent && (
              <p className="mt-1 text-xs text-amber-200">
                The text has not reached the judge yet. This browser sends it again when you come back to this market; text
                that never arrives gets the stake back.
                {!sent.filesKept && ' This browser could not save the attached files for later, so only this tab can send them again: keep it open.'}
              </p>
            )}
          </div>
        )}

        {open && sending && (
          <div className="mt-4">
            <EvidenceSendForm
              marketId={marketId}
              stake={pot.stake}
              onSent={(r) => {
                setSent(r)
                setSending(false)
                refetch()
              }}
            />
            <button type="button" onClick={() => setSending(false)} className="mt-3 text-sm text-surface-300 hover:text-white">Cancel</button>
          </div>
        )}

        {items.length > 0 ? (
          <ol className="mt-2 divide-y divide-white/[0.06]" aria-label="Evidence, newest first">
            {items.map((it) => (
              <EvidenceItemRow key={it.index} item={it} pot={pot} labels={labels} outcome={outcome} label={label} mine={mine.has(it.itemId)} revealed={revealed} />
            ))}
          </ol>
        ) : (
          <p className="mt-3 text-sm text-surface-300">No evidence yet. {open ? 'Be the first to send some.' : ''}</p>
        )}
      </div>
    </section>
  )
}
