// Verify: someone sent you a Veiled receipt or a history file; check it against the chain here. Nothing you paste
// leaves this page.
//
// NEAR-origin: web/src/pages/Verify.tsx, re-skinned in this app's design system (the app's DashboardHeader and
// Footer instead of web's AppShell).
import { CheckCircle2, FileUp, XCircle } from 'lucide-react';
import { PAGE_CONTAINER } from '@/lib/layout'
import { useState } from 'react';
import type { NoteReceipt, ViewingKeyExport } from '@veiled/sdk/wallet';
import { Address } from '@/components/solana/Address';
import { Button, Notice, RecordPanel } from '@/components/solana/primitives';
import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { useMarkets } from '@/lib/solana/market-hooks';
import { allTreeLeaves, treeLeafAt } from '@/lib/solana/tree';
import { encodeBase58 } from '@/lib/solana/base58';
import { formatShares, formatUsdc } from '@/lib/solana/format';
import { fromHex } from '@/lib/solana/hex';
import { KIND, LP_CLASS } from '@/lib/solana/config';
import { isLaunchNote } from '@/lib/solana/launch-notes';

/**
 * A note in words, by its kind (lib/solana/config KIND): its amount, and what it is a position in. `launch`: a kind-4
 * note its leaf ties to a Launch (lib/solana/launch-notes), a pledge rather than a turbo stake.
 */
function noteLabel(kind: number, amount: bigint, sub: number, launch = false): string {
  if (launch) return `${formatUsdc(amount)} launch pledge on ${sub === 2 ? 'No' : 'Yes'}`;
  switch (kind) {
    case KIND.BALANCE: return formatUsdc(amount);
    case KIND.SHARE: return `${formatShares(amount)} ${sub === 2 ? 'NO' : 'YES'}`;
    case KIND.LP: return `${formatShares(amount)} ${sub === LP_CLASS.FOUNDER ? 'Creator LP' : 'LP'} units`;
    case KIND.TURBO: return `${formatUsdc(amount)} turbo stake on ${sub === 2 ? 'DOWN' : 'UP'}`;
    case KIND.PARLAY: return 'Parlay ticket';
    case KIND.VENUE_SHARE: return `${formatShares(amount)} ${sub === 1 ? 'Yes' : sub === 2 ? 'No' : `outcome ${sub}`} shares`;
    case KIND.EVIDENCE: return `${formatUsdc(amount)} evidence stake`;
    default: return `${formatShares(amount)} (note kind ${kind})`;
  }
}

/** What the note's asset id names: a market, a turbo round, a launch, a parlay ticket or an evidence item. */
function assetLabel(kind: number, asset: string | number | bigint, launch = false): string | null {
  if (launch) return `launch #${asset}`;
  switch (kind) {
    case KIND.LP: case KIND.VENUE_SHARE: return `market #${asset}`;
    case KIND.TURBO: return `round #${asset}`;
    case KIND.PARLAY: return `ticket #${asset}`;
    case KIND.EVIDENCE: return `item #${asset}`;
    default: return null;
  }
}

type Outcome =
  | { kind: 'receipt'; ok: boolean; receipt: NoteReceipt; reason?: string; launch?: boolean }
  | { kind: 'history'; notes: { tree: number; index: number; kind: number; asset: string; sub: number; amount: bigint; launch: boolean }[]; scanned: number }
  | { kind: 'error'; title: string; next: string };

/** The tree a receipt's leaf is in: receipts gained `tree` when trees started rolling over (F-02); absent means 0. */
export function receiptTree(r: NoteReceipt): number {
  const t = (r as NoteReceipt & { tree?: unknown }).tree;
  return typeof t === 'number' && Number.isInteger(t) && t >= 0 ? t : 0;
}

function parse(text: string): NoteReceipt | ViewingKeyExport | null {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j.version !== 1) return null;
    if (typeof j.commitment === 'string' && typeof j.inner === 'string' && typeof j.wallet === 'string') return j as unknown as NoteReceipt;
    if (typeof j.memoKey === 'string' && typeof j.pk === 'string' && typeof j.origin === 'string') return j as unknown as ViewingKeyExport;
    return null;
  } catch {
    return null;
  }
}

export function Verify() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<Outcome | null>(null);
  const { markets } = useMarkets();
  const marketName = (id: string) => markets?.find((m) => m.marketId === id)?.name;

  const check = async (raw = text) => {
    setBusy(true);
    setOut(null);
    try {
      const doc = parse(raw);
      if (!doc) {
        setOut({ kind: 'error', title: 'This is not a Veiled receipt or history file.', next: 'Paste the JSON file exactly as it was downloaded from a Portfolio.' });
        return;
      }
      const sdk = await import('@veiled/sdk/wallet');
      if ('commitment' in doc) {
        const tree = receiptTree(doc);
        const leaf = await treeLeafAt(doc.index, tree);
        if (!leaf) {
          setOut({ kind: 'receipt', ok: false, receipt: doc, reason: `There is no leaf ${doc.index} in tree ${tree} on this cluster.` });
          return;
        }
        const ok = sdk.verifyNoteReceipt(doc, BigInt('0x' + leaf.commitment));
        const launch = ok && doc.kind === KIND.TURBO && isLaunchNote({ kind: doc.kind, asset: BigInt(doc.asset), market: leaf.market });
        setOut({ kind: 'receipt', ok, receipt: doc, launch, reason: ok ? undefined : 'The opening does not rebuild the commitment stored at that leaf. The file was changed, or it is for another cluster.' });
      } else {
        const vk = sdk.importViewingKey(doc);
        const leaves = await allTreeLeaves();
        const marketAt = new Map(leaves.map((l) => [`${l.tree ?? 0}:${l.index}`, l.market]));
        const notes = sdk.scanNotes(
          vk,
          leaves.map((l) => ({
            tree: l.tree ?? 0,
            index: l.index,
            commitment: BigInt('0x' + l.commitment),
            memo: l.memo ? fromHex(l.memo) : new Uint8Array(),
            mintedAmount: l.mintedAmount > 0 ? BigInt(l.mintedAmount) : null,
          })),
        );
        setOut({
          kind: 'history',
          scanned: leaves.length,
          notes: notes.filter((n) => n.amount > 0n).map((n) => ({
            tree: n.tree ?? 0, index: n.index, kind: n.kind, asset: n.asset.toString(), sub: n.sub, amount: n.amount,
            launch: isLaunchNote({ kind: n.kind, asset: n.asset, market: marketAt.get(`${n.tree ?? 0}:${n.index}`) ?? null }),
          })),
        });
      }
    } catch (e) {
      setOut({ kind: 'error', title: 'Could not check this file.', next: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    const t = await f.text();
    setText(t);
    void check(t);
  };

  return (
    <div className="min-h-screen bg-surface-950 flex flex-col">
      <DashboardHeader />
      <main className="flex-1 pt-20 pb-20 md:pb-0">
        <div className={`${PAGE_CONTAINER} w-full pt-8`} data-testid="page-body">
          <header className="mb-8 max-w-3xl">
            <p className="mb-3 font-mono text-xs uppercase tracking-wider text-surface-400">Selective disclosure</p>
            <h1 className="font-display text-4xl text-white">Verify a disclosure</h1>
            <p className="mt-4 text-base text-surface-200">
              Someone sent you a Veiled receipt or a history file. Check it against the chain here. Nothing you paste leaves this page.
            </p>
          </header>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-3">
              <label htmlFor="disclosure" className="text-sm text-white">Receipt or history file (JSON)</label>
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void onFile(e.dataTransfer.files[0]);
                }}
              >
                <textarea
                  id="disclosure"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  rows={12}
                  spellCheck={false}
                  placeholder={'{\n  "version": 1,\n  "index": 0,\n  "commitment": "…",\n  …\n}'}
                  className="w-full rounded-xl border border-white/15 bg-surface-900 p-4 font-mono text-xs text-white placeholder:text-surface-600 focus:border-sky-400/50 focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="day" onClick={() => void check()} disabled={!text.trim() || busy}>
                  {busy ? 'Checking…' : 'Check against chain'}
                </Button>
                <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-lg border border-white/15 px-4 text-sm font-semibold text-white hover:bg-white/[0.04] sm:h-10">
                  <FileUp aria-hidden className="h-4 w-4" /> Open file
                  <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
                </label>
              </div>
            </div>

            <div aria-live="polite">
              {!out ? (
                <RecordPanel title="What a receipt proves" tag={false}>
                  <ul className="list-disc space-y-1.5 pl-5 text-sm text-surface-200">
                    <li>That a note of a stated amount and kind sits at a stated leaf of the Veiled tree.</li>
                    <li>That it came from the stated wallet: the wallet is part of the note&apos;s owner field.</li>
                  </ul>
                  <p className="mt-4 text-sm text-white">What it does not prove</p>
                  <ul className="mt-1.5 list-disc space-y-1.5 pl-5 text-sm text-surface-200">
                    <li>Whether the note is still unspent.</li>
                    <li>Anything about the sender&apos;s other notes.</li>
                  </ul>
                  <p className="mt-4 text-xs text-surface-400">
                    Checking a turbo round instead? Each round&apos;s opening and closing prices (Chainlink, or Pyth before 6 Dec 2026) are on its own page,{' '}
                    <span className="font-mono">/verify/turbo/&lt;round&gt;</span>, linked from the round.
                  </p>
                </RecordPanel>
              ) : out.kind === 'error' ? (
                <Notice tone="error" title={out.title}>{out.next}</Notice>
              ) : out.kind === 'receipt' ? (
                <RecordPanel title={out.ok ? 'Verified against chain' : 'Does not verify'}>
                  <div className="mb-4 flex items-center gap-2">
                    {out.ok ? <CheckCircle2 aria-hidden className="h-5 w-5 text-yes-400" /> : <XCircle aria-hidden className="h-5 w-5 text-no-400" />}
                    <p className="text-base text-white">{out.ok ? 'This note exists on chain and came from this wallet.' : out.reason}</p>
                  </div>
                  <dl className="space-y-3 text-sm">
                    <div>
                      <dt className="text-xs text-surface-400">Note</dt>
                      <dd className="font-display text-2xl text-white">
                        {noteLabel(out.receipt.kind, BigInt(out.receipt.amount), out.receipt.sub, out.launch)}
                      </dd>
                      {out.receipt.kind === 2 && <dd className="text-xs text-surface-400">{marketName(out.receipt.asset) ?? `market #${out.receipt.asset}`} (pm-AMM)</dd>}
                      {assetLabel(out.receipt.kind, out.receipt.asset, out.launch) && <dd className="text-xs text-surface-400">{assetLabel(out.receipt.kind, out.receipt.asset, out.launch)}</dd>}
                    </div>
                    <div>
                      <dt className="text-xs text-surface-400">From wallet</dt>
                      <dd><Address value={encodeBase58(fromHex(out.receipt.wallet))} full /></dd>
                    </div>
                    <div>
                      <dt className="text-xs text-surface-400">Leaf</dt>
                      <dd className="font-mono text-xs text-white">tree {receiptTree(out.receipt)} · leaf {out.receipt.index}</dd>
                    </div>
                  </dl>
                  {out.ok && <p className="mt-4 text-xs text-surface-400">Not shown by a receipt: whether the note has been spent since.</p>}
                </RecordPanel>
              ) : (
                <RecordPanel title="History file">
                  <p className="mb-4 text-sm text-surface-200">
                    This viewing key opens {out.notes.length} notes among {out.scanned} leaves on chain. It can read; it cannot spend, and it cannot tell which notes are already spent.
                  </p>
                  {out.notes.length > 0 ? (
                    <ul className="divide-y divide-white/5 font-mono text-xs">
                      {out.notes.map((n) => (
                        <li key={`${n.tree}:${n.index}`} className="flex justify-between gap-3 py-2">
                          <span className="text-white">
                            {noteLabel(n.kind, n.amount, n.sub, n.launch)}
                            {n.kind === 2 && <span className="ml-2 font-sans text-xs text-surface-400">{marketName(n.asset) ?? `market #${n.asset}`}</span>}
                            {assetLabel(n.kind, n.asset, n.launch) && <span className="ml-2 font-sans text-xs text-surface-400">{assetLabel(n.kind, n.asset, n.launch)}</span>}
                          </span>
                          <span className="text-surface-400">tree {n.tree} · leaf {n.index}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-surface-400">No notes on this cluster open with this key.</p>
                  )}
                </RecordPanel>
              )}
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
