import { CheckCircle2, FileUp, XCircle } from 'lucide-react'
import { useState } from 'react'
import type { NoteReceipt, ViewingKeyExport } from '@veiled/sdk/wallet'
import { Address } from '@/components/Address'
import { Page, PageHeader } from '@/components/AppShell'
import { Button, Notice, RecordPanel, VisibilityTag } from '@/components/primitives'
import { useMarkets } from '@/data/hooks'
import { allTreeLeaves, treeLeafAt } from '@/data/tree'
import { encodeBase58 } from '@/lib/base58'
import { formatShares, formatUsdc } from '@/lib/format'
import { fromBase64, fromHex } from '@/lib/hex'

type Outcome =
  | { kind: 'receipt'; ok: boolean; receipt: NoteReceipt; reason?: string }
  | { kind: 'history'; notes: { tree: number; index: number; kind: number; asset: string; sub: number; amount: bigint }[]; scanned: number }
  | { kind: 'error'; title: string; next: string }

/** The tree a receipt's leaf is in: receipts gained `tree` when trees started rolling over (F-02); absent means 0. */
export function receiptTree(r: NoteReceipt): number {
  const t = (r as NoteReceipt & { tree?: unknown }).tree
  return typeof t === 'number' && Number.isInteger(t) && t >= 0 ? t : 0
}

function parse(text: string): NoteReceipt | ViewingKeyExport | null {
  try {
    const j = JSON.parse(text) as Record<string, unknown>
    if (j.version !== 1) return null
    if (typeof j.commitment === 'string' && typeof j.inner === 'string' && typeof j.wallet === 'string') return j as unknown as NoteReceipt
    if (typeof j.memoKey === 'string' && typeof j.pk === 'string' && typeof j.origin === 'string') return j as unknown as ViewingKeyExport
    return null
  } catch {
    return null
  }
}

export default function Verify() {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [out, setOut] = useState<Outcome | null>(null)
  const { data: markets } = useMarkets()
  const marketName = (id: string) => markets?.find((m) => m.marketId === id)?.name

  const check = async (raw = text) => {
    setBusy(true)
    setOut(null)
    try {
      const doc = parse(raw)
      if (!doc) {
        setOut({ kind: 'error', title: 'This is not a Veiled receipt or history file.', next: 'Paste the JSON file exactly as it was downloaded from a Portfolio.' })
        return
      }
      const sdk = await import('@veiled/sdk/wallet')
      if ('commitment' in doc) {
        // Receipts name their tree since trees roll over (F-02); one without `tree` is from the first tree.
        const tree = receiptTree(doc)
        const leaf = await treeLeafAt(doc.index, tree)
        if (!leaf) {
          setOut({ kind: 'receipt', ok: false, receipt: doc, reason: `There is no leaf ${doc.index} in tree ${tree} on this cluster.` })
          return
        }
        const ok = sdk.verifyNoteReceipt(doc, BigInt('0x' + leaf.commitment))
        setOut({ kind: 'receipt', ok, receipt: doc, reason: ok ? undefined : 'The opening does not rebuild the commitment stored at that leaf. The file was changed, or it is for another cluster.' })
      } else {
        const vk = sdk.importViewingKey(doc)
        const leaves = await allTreeLeaves()
        const notes = sdk.scanNotes(
          vk,
          leaves.map((l) => ({
            tree: l.tree ?? 0,
            index: l.index,
            commitment: BigInt('0x' + l.commitment),
            memo: l.memo ? fromBase64(l.memo) : new Uint8Array(),
            mintedAmount: l.mintedAmount > 0 ? BigInt(l.mintedAmount) : null,
          })),
        )
        setOut({
          kind: 'history',
          scanned: leaves.length,
          notes: notes.filter((n) => n.amount > 0n).map((n) => ({ tree: n.tree ?? 0, index: n.index, kind: n.kind, asset: n.asset.toString(), sub: n.sub, amount: n.amount })),
        })
      }
    } catch (e) {
      setOut({ kind: 'error', title: 'Could not check this file.', next: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }

  const onFile = async (f: File | undefined) => {
    if (!f) return
    const t = await f.text()
    setText(t)
    void check(t)
  }

  return (
    <Page>
      <PageHeader overline="Selective disclosure" title="Verify a disclosure" actions={<VisibilityTag kind="public" />}>
        Someone sent you a Veiled receipt or a history file. Check it against the chain here. Nothing you paste leaves
        this page.
      </PageHeader>
      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <div className="space-y-3">
          <label htmlFor="disclosure" className="text-body-sm text-ivory">Receipt or history file (JSON)</label>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              void onFile(e.dataTransfer.files[0])
            }}
          >
            <textarea
              id="disclosure"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={12}
              spellCheck={false}
              placeholder={'{\n  "version": 1,\n  "index": 0,\n  "commitment": "…",\n  …\n}'}
              className="w-full rounded-panel border border-line-strong bg-ink-1 p-4 font-mono text-ledger text-ivory placeholder:text-faint focus:border-day/50 focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="day" onClick={() => void check()} disabled={!text.trim() || busy}>
              {busy ? 'Checking…' : 'Check against chain'}
            </Button>
            <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-ctl border border-line-strong px-4 text-body-sm font-semibold text-ivory hover:bg-white/[0.04] sm:h-10">
              <FileUp aria-hidden className="h-4 w-4" /> Open file
              <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
            </label>
          </div>
        </div>

        <div aria-live="polite">
          {!out ? (
            <RecordPanel title="What a receipt proves" tag={false}>
              <ul className="list-disc space-y-1.5 pl-5 text-body-sm text-text">
                <li>That a note of a stated amount and kind sits at a stated leaf of the Veiled tree.</li>
                <li>That it came from the stated wallet: the wallet is part of the note&apos;s owner field.</li>
              </ul>
              <p className="mt-4 text-body-sm text-ivory">What it does not prove</p>
              <ul className="mt-1.5 list-disc space-y-1.5 pl-5 text-body-sm text-text">
                <li>Whether the note is still unspent.</li>
                <li>Anything about the sender&apos;s other notes.</li>
              </ul>
            </RecordPanel>
          ) : out.kind === 'error' ? (
            <Notice tone="error" title={out.title}>{out.next}</Notice>
          ) : out.kind === 'receipt' ? (
            <RecordPanel title={out.ok ? 'Verified against chain' : 'Does not verify'}>
              <div className="mb-4 flex items-center gap-2">
                {out.ok ? <CheckCircle2 aria-hidden className="h-5 w-5 text-yes" /> : <XCircle aria-hidden className="h-5 w-5 text-no" />}
                <p className="text-body text-ivory">
                  {out.ok ? 'This note exists on chain and came from this wallet.' : out.reason}
                </p>
              </div>
              <dl className="space-y-3 text-body-sm">
                <div>
                  <dt className="text-caption text-muted">Note</dt>
                  <dd className="font-serif text-[1.5rem] text-ivory">
                    {out.receipt.kind === 1
                      ? formatUsdc(BigInt(out.receipt.amount))
                      : `${formatShares(BigInt(out.receipt.amount))} ${out.receipt.sub === 2 ? 'NO' : 'YES'}`}
                  </dd>
                  {out.receipt.kind === 2 && <dd className="text-caption text-muted">{marketName(out.receipt.asset) ?? `market #${out.receipt.asset}`}</dd>}
                </div>
                <div>
                  <dt className="text-caption text-muted">From wallet</dt>
                  <dd><Address value={encodeBase58(fromHex(out.receipt.wallet))} full /></dd>
                </div>
                <div>
                  <dt className="text-caption text-muted">Leaf</dt>
                  <dd className="font-mono text-ledger text-ivory">
                    tree {receiptTree(out.receipt)} · leaf {out.receipt.index}
                  </dd>
                </div>
              </dl>
              {out.ok && <p className="mt-4 text-caption text-muted">Not shown by a receipt: whether the note has been spent since.</p>}
            </RecordPanel>
          ) : (
            <RecordPanel title="History file">
              <p className="mb-4 text-body-sm text-text">
                This viewing key opens {out.notes.length} notes among {out.scanned} leaves on chain. It can read; it cannot
                spend, and it cannot tell which notes are already spent.
              </p>
              {out.notes.length > 0 ? (
                <ul className="divide-y divide-line/60 font-mono text-ledger">
                  {out.notes.map((n) => (
                    <li key={`${n.tree}:${n.index}`} className="flex justify-between gap-3 py-2">
                      <span className="text-ivory">
                        {n.kind === 1 ? formatUsdc(n.amount) : `${formatShares(n.amount)} ${n.sub === 2 ? 'NO' : 'YES'}`}
                        {n.kind === 2 && <span className="ml-2 font-sans text-caption text-muted">{marketName(n.asset) ?? `market #${n.asset}`}</span>}
                      </span>
                      <span className="text-muted">tree {n.tree} · leaf {n.index}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-caption text-muted">No notes on this cluster open with this key.</p>
              )}
            </RecordPanel>
          )}
        </div>
      </div>
    </Page>
  )
}
