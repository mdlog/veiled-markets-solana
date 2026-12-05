// The market standards (docs/solana/MARKET-STANDARDS.md) of the venue markets the API holds: which passed the check and
// which were never checked (posted before MARKET_STANDARDS=enforce), and the backfill that checks the stored texts.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-standards status              # every market (hidden ones too), read-only
//   node scripts/devnet/run.mjs venue-standards backfill [--limit N] # check every stored text never checked (N per call, default 10)
//
// backfill calls POST /internal/venue/standards/backfill on $DEVNET_API with the internal token (x-evidence-token), read
// by path from AI_INTERNAL_TOKEN_FILE or $DEVNET_DIR/ai-internal-token and never printed. Each text is one model call on
// the resolver (its internal budget is shared with the AI judge). Passes are recorded; a text that breaks a standard is
// listed, not deleted: hide its market (VENUE_HIDDEN_MARKETS, $DEVNET_DIR/venue-hidden-markets) and have the admin cancel
// it before any bonded vote. Markets hidden already are skipped.
//
// The internal route is not behind the public web origin. On Railway the API is private: run the backfill inside the
// api service (deploy/railway/README.md, "Market standards").
import { existsSync, readFileSync } from 'node:fs';
import { VeiledApi } from '../../packages/sdk/src/api/index.js';
import type { VenueMarketSummary } from '../../packages/sdk/src/api/types.js';

const API = (process.env.DEVNET_API ?? 'http://127.0.0.1:18790').replace(/\/+$/, '');
const DIR = process.env.DEVNET_DIR ?? '/media/mdlog/mdlog/build-cache/veiled-solana/c/devnet';
const TOKEN_FILE = process.env.AI_INTERNAL_TOKEN_FILE ?? `${DIR}/ai-internal-token`;
const api = new VeiledApi({ baseUrl: API, timeoutMs: 60_000 });
const iso = (s: number | null | undefined) => (s ? new Date(s * 1000).toISOString().replace('.000Z', 'Z') : '-');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function allMarkets(includeHidden: boolean): Promise<VenueMarketSummary[]> {
  const out: VenueMarketSummary[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = await api.venueMarkets({ include_hidden: includeHidden, offset, limit: 200 });
    out.push(...page.markets);
    if (out.length >= page.count || !page.markets.length) return out;
  }
}

async function status() {
  const [all, shown] = await Promise.all([allMarkets(true), allMarkets(false)]);
  const visible = new Set(shown.map((m) => m.market_id));
  if (all.length && all.every((m) => m.standards === undefined)) throw new Error(`${API} does not serve market standards yet (an older API)`);
  const count = { passed: 0, unchecked: 0, unlisted: 0 };
  for (const m of all) {
    const st = m.standards?.status ?? 'unchecked';
    if (!m.listed) count.unlisted++;
    else count[st]++;
    const flags = [visible.has(m.market_id) ? '' : 'hidden', m.listed ? '' : 'unlisted'].filter(Boolean).join(', ');
    const when = st === 'passed' ? ` ${iso(m.standards?.checked_at)}` : '';
    console.log(`${m.market_id.padEnd(20)} ${(m.phase ?? m.status).padEnd(14)} ${st}${when}${flags ? ` [${flags}]` : ''}  ${(m.metadata?.question ?? m.market).slice(0, 100)}`);
  }
  console.log(`\n${all.length} markets: ${count.passed} passed, ${count.unchecked} unchecked, ${count.unlisted} unlisted (no text posted)`);
  if (count.unchecked) console.log('unchecked texts were posted before MARKET_STANDARDS=enforce: run `venue-standards backfill`');
}

interface Violation { hash: string; market_id: string; market_pda: string; question: string; violated: { id: string; title: string; why: string }[] }
interface Backfill {
  checked: number;
  passed: { hash: string; market_id: string; checked_at: number }[];
  violated: Violation[];
  hidden_skipped: number;
  remaining: number;
  next: string | null;
  stopped: 'standards_unavailable' | null;
}

async function backfill() {
  const limit = Number(arg('limit') ?? 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('--limit must be an integer from 1 to 50');
  if (!existsSync(TOKEN_FILE)) throw new Error(`no internal token file at ${TOKEN_FILE} (set AI_INTERNAL_TOKEN_FILE)`);
  const token = readFileSync(TOKEN_FILE, 'utf8').trim();
  // Each text is one model call (up to 45 s on the API's side): the timeout grows with the batch.
  const call = async (after: string | null): Promise<Backfill> => {
    const res = await fetch(`${API}/internal/venue/standards/backfill`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-evidence-token': token },
      body: JSON.stringify({ limit, ...(after ? { after } : {}) }),
      signal: AbortSignal.timeout((limit * 45 + 30) * 1000),
    });
    const body = (await res.json().catch(() => null)) as (Backfill & { error?: { code?: string; message?: string } }) | null;
    if (!res.ok || !body) throw new Error(`backfill refused: HTTP ${res.status} ${body?.error?.code ?? ''} ${body?.error?.message ?? ''}`.trim());
    return body;
  };
  const violations: Violation[] = [];
  let after: string | null = null;
  let passed = 0;
  for (;;) {
    const r = await call(after);
    passed += r.passed.length;
    violations.push(...r.violated);
    console.log(`checked ${r.checked}: ${r.passed.length} passed, ${r.violated.length} break a standard; ${r.remaining} to go${r.hidden_skipped ? ` (${r.hidden_skipped} hidden, skipped)` : ''}`);
    if (r.stopped) {
      console.log(`stopped: the resolver could not answer (${r.stopped}); rerun later, the passes so far are recorded`);
      break;
    }
    if (!r.remaining || !r.next) break;
    after = r.next;
  }
  console.log(`\n${passed} passed in this run`);
  if (!violations.length) return;
  console.log(`${violations.length} stored texts break a standard (left stored and unchecked):`);
  for (const v of violations) {
    console.log(`  market ${v.market_id} (${v.market_pda}): ${v.question.slice(0, 120)}`);
    for (const s of v.violated) console.log(`    ${s.id} ${s.title}: ${s.why}`);
  }
  console.log(`hide them: add ${violations.map((v) => v.market_id).join(',')} to VENUE_HIDDEN_MARKETS ($DEVNET_DIR/venue-hidden-markets),`);
  console.log('then have the admin cancel each before any bonded vote (every position is refunded)');
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'status') return status();
  if (cmd === 'backfill') return backfill();
  throw new Error('usage: node scripts/devnet/run.mjs venue-standards status|backfill [--limit N]');
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
