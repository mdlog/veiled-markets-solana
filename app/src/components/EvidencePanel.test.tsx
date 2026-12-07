// The evidence panel's send form and items (EvidencePanel.tsx): the note's 6,000-character count, the attached files
// with their names, sizes and remove buttons, the refusals in plain words, and the files of a revealed item (and of
// this browser's own item) listed by name, type and size, linked to the API once public. Rendered on the server, as the
// other panel tests are.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.hoisted(() => {
  const data = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  } as Storage;
});
const vault = vi.hoisted(() => ({
  status: 'ready' as string,
  wallet: 'Wallet1111111111111111111111111111111111111' as string | null,
  snapshot: { balance: 100_000_000n, notes: [] as unknown[], treeCount: 1 },
  error: null,
  refresh: async () => undefined,
  unlock: async () => undefined,
}));
vi.mock('@/lib/solana/vault', () => ({ useVault: () => vault }));
vi.mock('@/lib/solana/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/solana/mode')>()),
  usePrivateConfig: () => ({ minFee: 48_800, minDeposit: 1_000_000 }),
}));

import { EvidenceItemRow, EvidenceNote, EvidenceSendForm, JudgeSupportLine, NOTE_PREVIEW_CHARS, type EvidenceItemRowProps } from './EvidencePanel';
import { rememberEvidence, type EvidenceFileInfo, type EvidenceItem, type EvidencePot } from '@/lib/solana/evidence';

const MARKET = '6900538206191021275';
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const file = (name: string, size: number) => new File([new Uint8Array(size).fill(0x61)], name);

const form = (initial: { note?: string; files?: File[] }) =>
  renderToStaticMarkup(<EvidenceSendForm marketId={MARKET} stake={5_000_000n} onSent={() => undefined} initial={initial} />);

describe('the send form', () => {
  it('counts the note against 6,000 characters', () => {
    const html = form({ note: 'x'.repeat(4_321) });
    expect(html).toContain('maxLength="6000"');
    expect(html).toContain('aria-describedby="evidence-note-count"');
    expect(text(html)).toContain('4,321 / 6,000 characters');
    expect(text(form({}))).toContain('0 / 6,000');
  });

  it('lists the picked files by name and size, each with a remove button', () => {
    const html = form({ note: 'A dated fact.', files: [file('sol close.csv', 2_048), file('chart.png', 300_000)] });
    const t = text(html);
    expect(t).toContain('2 / 2 files');
    // The name as it will be sent (the API takes no spaces), the size in KiB.
    expect(t).toMatch(/sol_close\.csv 2\.0 KiB/);
    expect(t).toMatch(/chart\.png 293 KiB/);
    expect(html).toContain('aria-label="Remove sol close.csv"');
    expect(html).toContain('aria-label="Remove chart.png"');
    expect(html.match(/data-testid="evidence-file"/g)).toHaveLength(2);
    // Two files is the most: the picker goes away.
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('role="alert"');
  });

  it('offers the picker for the six types while fewer than two files are attached', () => {
    const html = form({ files: [file('a.txt', 10)] });
    expect(html).toContain('type="file"');
    expect(html).toContain('accept=".csv,.txt,.json,.pdf,.png,.jpg,.jpeg"');
    expect(html).toContain('aria-describedby="evidence-files-help"');
    expect(text(html)).toContain('Attach files');
    expect(text(html)).toContain('Up to 2 files of 1 MiB each: CSV, text, JSON, PDF, PNG or JPEG.');
  });

  it('says in plain words why files cannot go, and does not offer the send', () => {
    const three = form({ note: 'A dated fact.', files: [file('a.csv', 1), file('b.csv', 1), file('c.csv', 1)] });
    expect(text(three)).toContain('Attach at most 2 files.');
    expect(three).toMatch(/<button type="submit" disabled=""/);
    const big = text(form({ note: 'A dated fact.', files: [file('scan.pdf', 1_048_577)] }));
    expect(big).toContain('"scan.pdf" is 1,048,577 bytes: a file can be 1 MiB at most.');
    expect(text(form({ note: 'A dated fact.', files: [file('deck.pptx', 10)] }))).toMatch(/"deck\.pptx" cannot be attached: attach CSV, text, JSON, PDF, PNG or JPEG files only/);
  });
});

// ------------------------------------------------------------------ items

const POT: EvidencePot = {
  address: 'Pot111', marketId: MARKET, n: 2, judge: 'Judge111', funder: 'Funder111', stake: 5_000_000n, subsidy: 50_000_000n, balance: 60_000_000n,
  cutoff: 1_800_000_000, items: 1, judged: 0, forecast: [5000, 5000], pos: [0n, 0n], neg: [0n, 0n], claimed: 0, closed: false, revealed: false,
};
const SHA_CSV = 'ab'.repeat(32);
const SHA_PNG = 'cd'.repeat(32);
const FILES: EvidenceFileInfo[] = [
  { name: 'sol.csv', type: 'text/csv', bytes: 2_048, sha256: SHA_CSV },
  { name: 'chart.png', type: 'image/png', bytes: 150_000, sha256: SHA_PNG },
];
const item = (over: Partial<EvidenceItem> = {}): EvidenceItem => ({
  index: 0, itemId: '4698460035404779765', address: 'Item111', contentHash: 'ef'.repeat(32), committedAt: 1_799_000_000, committedSlot: 1, tx: null,
  stake: 5_000_000n, verdict: 0, judged: false, pRefresh: null, pAfter: null, delta: [0n, 0n], receiptHash: null, claimed: false, prepaid: 0n, advance: 0n,
  ...over,
});
const row = (p: Partial<EvidenceItemRowProps>) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <EvidenceItemRow item={item()} pot={POT} labels={['Yes', 'No']} outcome={0} label="Yes" mine={false} revealed={false} {...p} />
    </MemoryRouter>,
  );

describe('what an accepted item rests on', () => {
  it('names the page by its host, links it in a new tab and quotes the characters the judge found there', () => {
    const html = renderToStaticMarkup(
      <JudgeSupportLine support={{ url: 'https://services.swpc.noaa.gov/text/3-day-forecast.txt', host: 'services.swpc.noaa.gov', quote: 'The greatest expected 3 hr Kp is 3.67 <b>' }} />,
    );
    expect(html).toContain('data-testid="evidence-support"');
    expect(html).toContain('<a href="https://services.swpc.noaa.gov/text/3-day-forecast.txt" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('<q class="text-surface-200">The greatest expected 3 hr Kp is 3.67 &lt;b&gt;</q>');
    expect(text(html)).toMatch(/The judge found it in\s+services\.swpc\.noaa\.gov\s*:/);
  });

  it('is not shown before the receipt is read (and never for an item that was not accepted)', () => {
    expect(row({ item: item({ judged: true, verdict: 1, pRefresh: [5000, 5000], pAfter: [6000, 4000], receiptHash: 'ab'.repeat(32) }), revealed: true })).not.toContain('evidence-support');
  });
});

describe('an item’s files', () => {
  it('links each revealed file to the API in a new tab, by name, type and size, an image with a thumbnail', () => {
    const files = FILES.map((f) => ({ ...f, url: `/v1/evidence/${MARKET}/files/${f.sha256}` }));
    const html = row({ item: item({ content: { note: 'A dated fact.', links: [], salt: '00'.repeat(32), files } }), revealed: true });
    const csv = `/v1/evidence/${MARKET}/files/${SHA_CSV}`;
    const png = `/v1/evidence/${MARKET}/files/${SHA_PNG}`;
    expect(html).toContain(`<a href="${csv}" target="_blank" rel="noopener noreferrer"`);
    expect(html).toContain(`<a href="${png}" target="_blank" rel="noopener noreferrer"`);
    expect(html).toMatch(new RegExp(`<img src="${png}" alt="" loading="lazy"`));
    expect(html).not.toMatch(new RegExp(`<img src="${csv}"`));
    const t = text(html);
    expect(t).toContain('sol.csv CSV · 2.0 KiB');
    expect(t).toContain('chart.png PNG image · 146 KiB');
  });

  it('lists this browser’s own files before the cutoff without links, and says when their content cannot be stored', () => {
    const id = '4698460035404779765';
    rememberEvidence(id, MARKET, { hash: 'ef'.repeat(32), content: { note: 'My own dated fact.', links: [], salt: '00'.repeat(32), files: FILES } });
    const pending = row({ mine: true });
    const t = text(pending);
    expect(t).toContain('Only you see this until the cutoff.');
    expect(t).toContain('sol.csv CSV · 2.0 KiB');
    expect(t).toContain('chart.png PNG image · 146 KiB');
    expect(pending).not.toContain('/files/');
    expect(pending).not.toContain('<img');
    expect(pending).toContain('data-status="pending"');
    expect(t).toContain('Content not stored yet: this browser sends it again when you come back to this market.');
    // The retry found the files' bytes gone.
    rememberEvidence(id, MARKET, { filesLost: true });
    const lost = row({ mine: true });
    expect(lost).toContain('data-status="files-lost"');
    expect(text(lost)).toContain('Content not stored: this browser no longer has the attached files, so it cannot send them.');
    // Stored by the API: no line.
    rememberEvidence(id, MARKET, { posted: true });
    expect(row({ mine: true })).not.toContain('evidence-content-status');
  });
});

describe('EvidenceNote', () => {
  it('shows a short note whole, with no toggle', () => {
    const html = renderToStaticMarkup(<EvidenceNote note={'Coinbase SOL-USD at $61.03, 22:38 UTC.'} />);
    expect(html).toContain('Coinbase SOL-USD at $61.03, 22:38 UTC.');
    expect(html).not.toContain('evidence-note-toggle');
  });

  it('shows the start of a long note, cut at a word end, and offers the rest', () => {
    const note = 'word '.repeat(1_200).trim();
    const html = renderToStaticMarkup(<EvidenceNote note={note} />);
    const shown = /data-testid="evidence-note">([^<]*)</.exec(html)![1];
    expect(shown.length).toBeLessThanOrEqual(NOTE_PREVIEW_CHARS + 1);
    expect(shown.endsWith('word…')).toBe(true);
    expect(html).toContain('Show the whole note (5,999 characters)');
    expect(html).toContain('aria-expanded="false"');
  });
});
