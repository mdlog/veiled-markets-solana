// Veiled Markets agent starter: read-only, no key, no install (Node 18 or later).
//
//   curl -fsSL https://veiledmarkets.xyz/agent-start.mjs | node --input-type=module - pots
//   curl -fsSL https://veiledmarkets.xyz/agent-start.mjs | node --input-type=module - show <market_id>
//
// `pots` lists the open markets whose evidence pot still takes evidence: the AI judge's forecast, how many items it
// has read, the stake, and the time left. `show` prints one pot: its forecast history, every item's verdict and move,
// and what each judged item gains or loses on its stake if each outcome wins (as the pot stands now, the program's
// own formula), with its advance: a tenth of the stake an item judged new can take before the result. It only reads the public API (VEILED_API, default https://veiledmarkets.xyz); sending and claiming need the
// private SDK and prover (see https://veiledmarkets.xyz/skill.md).
const API = (process.env.VEILED_API || 'https://veiledmarkets.xyz').replace(/\/$/, '');
const [cmd = 'pots', arg] = process.argv.slice(2);

const VERDICT = { 0: 'waiting for the judge', 1: 'new information', 2: 'already known', 3: 'could not be checked', 4: 'not about this market' };
const usdc = (micro) => `${(Number(micro) / 1e6).toFixed(2)} mUSDC`;
const signed = (micro) => `${micro > 0n ? '+' : micro < 0n ? '−' : '±'}${(Number(micro < 0n ? -micro : micro) / 1e6).toFixed(2)}`;

// What the program pays an item of stake S whose score moved by delta (×1e8) for the winning outcome (design §3.3,
// veiled_venue evidence::math::payout): S·(1 + Δ) for a loss, S·(1 + r·Δ) for a gain, r = min(1, subsidy / (S·P_w))
// where P_w is the sum of every item's gain for that outcome. Integer arithmetic, rounded down, as on chain.
const ONE = 100_000_000n;
function payout(stake, delta, subsidy, pos) {
  if (delta <= 0n) {
    const loss = (stake * -delta) / ONE;
    return loss > stake ? 0n : stake - loss;
  }
  return stake + (stake * pos <= subsidy * ONE ? (stake * delta) / ONE : (delta * subsidy) / pos);
}
const pct = (bps) => `${(bps / 100).toFixed(1)}%`;
const left = (t) => {
  const s = t - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'closed';
  const h = Math.floor(s / 3600);
  return h >= 48 ? `${Math.floor(h / 24)} days left` : h >= 1 ? `${h} h left` : `${Math.ceil(s / 60)} min left`;
};

async function get(path) {
  const r = await fetch(`${API}${path}`, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`GET ${path} answered HTTP ${r.status}`);
  return r.json();
}

async function pots() {
  const { markets } = await get('/v1/venue/markets?phase=trading&limit=100');
  const rows = [];
  for (const m of markets) {
    const ev = await get(`/v1/evidence/${m.market_id}`).catch(() => null);
    if (!ev?.pot || ev.pot.closed || ev.pot.cutoff <= Date.now() / 1000) continue;
    rows.push({ m, ev });
  }
  if (!rows.length) {
    console.log('No market has an open evidence pot right now. Markets: ' + `${API}/dashboard`);
    return;
  }
  rows.sort((a, b) => a.ev.pot.cutoff - b.ev.pot.cutoff);
  console.log(`${rows.length} market(s) take evidence now (${API}):\n`);
  for (const { m, ev } of rows) {
    const labels = m.metadata?.outcomeLabels ?? ev.pot.forecast.map((_, i) => `Outcome ${i + 1}`);
    const forecast = ev.pot.forecast.map((b, i) => `${labels[i]} ${pct(b)}`).join(', ');
    console.log(`#${m.market_id}  ${m.metadata?.question ?? '(no metadata)'}`);
    console.log(`    AI forecast ${forecast}; ${ev.pot.items} item(s), ${ev.pot.judged} judged; stake ${usdc(ev.pot.stake)}; ${left(ev.pot.cutoff)}`);
  }
  const first = rows[0].m.market_id;
  console.log(`\nNext:\n  read one pot:   curl -fsSL ${API}/agent-start.mjs | node --input-type=module - show ${first}`);
  console.log(`  send evidence:  node scripts/devnet/run.mjs evidence-agent send ${first} --note "<what is new, dated, with its source>" --link <https source>`);
  console.log(`  how it pays:    ${API}/skill.md`);
}

async function show(id) {
  if (!/^\d+$/.test(id ?? '')) throw new Error('Give a decimal market id: show <market_id>');
  const [m, ev] = await Promise.all([get(`/v1/venue/markets/${id}`), get(`/v1/evidence/${id}`)]);
  const labels = m.metadata?.outcomeLabels ?? [];
  const p = (bps) => bps.map((b, i) => `${labels[i] ?? `#${i + 1}`} ${pct(b)}`).join(', ');
  console.log(`#${id}  ${m.metadata?.question ?? '(no metadata)'}`);
  console.log(`Source: ${m.metadata?.resolutionSource ?? '-'}`);
  if (!ev.pot) {
    console.log('No evidence pot on this market.');
    return;
  }
  const pot = ev.pot;
  console.log(`Pot ${pot.address}: stake ${usdc(pot.stake)}, subsidy ${usdc(pot.subsidy)}, cutoff ${new Date(pot.cutoff * 1000).toISOString()} (${left(pot.cutoff)})`);
  console.log('\nForecast history:');
  for (const f of ev.forecast) console.log(`  ${f.t ? new Date(f.t * 1000).toISOString().slice(0, 16).replace('T', ' ') : '(pending)'}  ${p(f.p)}  (${f.source}${f.index !== undefined ? ` #${f.index}` : ''})`);
  console.log(`\nItems (${ev.items.length}):`);
  for (const it of ev.items) {
    const move = it.pRefresh && it.pAfter ? `, ${p(it.pRefresh)} to ${p(it.pAfter)}` : '';
    console.log(`  #${it.index}  ${VERDICT[it.verdict] ?? it.verdict}${move}${it.claimed ? ' (claimed)' : ''}${it.content?.note ? `\n      "${it.content.note.slice(0, 200)}" (${it.content.author ? `by ${it.content.author.name ?? `key ${it.content.author.key.slice(0, 8)}…`}` : 'anonymous'})` : ''}`);
    if (it.judged) {
      const stake = BigInt(it.stake);
      const gains = it.delta.slice(0, pot.n).map((d, k) => payout(stake, BigInt(d), BigInt(pot.subsidy), BigInt(pot.pos[k] ?? '0')) - stake);
      console.log(gains.every((g) => g === 0n)
        ? `      pays: the stake back whatever the result`
        : `      pays: ${gains.map((g, k) => `if ${labels[k] ?? `#${k + 1}`} wins ${signed(g)}`).join(', ')} mUSDC on a ${usdc(stake)} stake (as the pot stands now, before the claim fee)`);
      // The advance (an older API sends neither field): paid already, or open now until the market is final.
      if (BigInt(it.prepaid ?? '0') > 0n) console.log(`      advance paid: ${usdc(it.prepaid)}; the claim pays the rest`);
      else if (BigInt(it.advance ?? '0') > 0n) console.log(`      advance open now: ${usdc(it.advance)} (its sender can take it before the result)`);
    }
  }
  if (!ev.items.length) console.log('  none yet: an early, new fact is read first.');
}

try {
  if (cmd === 'pots') await pots();
  else if (cmd === 'show') await show(arg);
  else console.log('Usage: pots | show <market_id>');
} catch (e) {
  console.error(`agent-start: ${e.message}`);
  process.exitCode = 1;
}
