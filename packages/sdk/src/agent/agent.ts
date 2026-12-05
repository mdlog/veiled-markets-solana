// An evidence agent for Veiled's evidence pots (devnet). It reads the pots, sends one piece of evidence privately
// (EVIDENCE_COMMIT through the shielded pool, relayed: the agent's wallet never appears in the venue transaction), takes
// the advance of evidence judged new before the result (design §3.5) and claims what judged evidence earned
// (EVIDENCE_CLAIM, back into the pool). The `veiled-agent` command (./cli.ts) and the repository's
// scripts/devnet/evidence-agent.mts run it.
//
// Order matters, and the agent keeps it: the content hash is committed on chain first, and the text is posted only
// after that commit is indexed (the API refuses content for an item that is not on chain). The text and its salt are
// kept in `<dir>/sent.json` (mode 600) so the agent can re-post them and match items to its claims. The record is a
// convenience, not a dependency: each kind-7 note's asset is its item id, and the item's account on chain names the
// market, so `advance` and `claim` work without it and `recover` writes it back (the text and salt return from the API
// once the pot's cutoff reveals them). The key is read by path and never printed; only public keys, amounts and
// transaction links are.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ed25519 } from '@noble/curves/ed25519';
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction,
} from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../api/index.js';
import { bytesToHex, hexToBytes } from '../bytes.js';
import { ACTION, KIND, USDC_ASSET } from '../constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../notes.js';
import { PM_AMM_USDC } from '../pmamm/constants.js';
import { PROGRAM_ID, associatedTokenAddress, eventsFromTransaction, ix, screeningInstruction, type LeavesEvent } from '../program/index.js';
import { proveSpend, terminateProver } from '../prover.js';
import { TreeSet } from '../tree.js';
import {
  type EvidenceItem, decodeEvidenceItem, evidenceContentHash, evidenceItemAddress, evidencePayout, evidencePotAddress,
} from '../venue/evidence.js';
import { type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, withProof } from '../wallet.js';
import { type ProverFiles, loadProverFiles } from './artifacts.js';

export interface AgentConfig {
  /** The Veiled API and site (VEILED_API). */
  api: string;
  /** A Solana devnet RPC (SOLANA_RPC). */
  rpc: string;
  /** The path of the agent's Solana keypair file (AGENT_KEYPAIR); read only by the commands that sign or scan. */
  keypair?: string;
  /** Where the agent keeps its record (sent.json) and the prover files (AGENT_DIR). */
  dir: string;
  /** Local prover files; fetched from `${api}/zk/` and checked against the ceremony's hashes when absent. */
  prover?: ProverFiles;
  log?: (line: string) => void;
}

export const DEFAULT_API = 'https://veiledmarkets.xyz';
export const DEFAULT_RPC = 'https://api.devnet.solana.com';

/** The agent's settings from the environment: VEILED_API, SOLANA_RPC (or DEVNET_RPC), AGENT_KEYPAIR, AGENT_DIR. */
export function configFromEnv(env: Record<string, string | undefined> = process.env): AgentConfig {
  const keypair = env.AGENT_KEYPAIR;
  return {
    api: (env.VEILED_API ?? DEFAULT_API).replace(/\/$/, ''),
    rpc: env.SOLANA_RPC ?? env.DEVNET_RPC ?? DEFAULT_RPC,
    ...(keypair ? { keypair } : {}),
    dir: env.AGENT_DIR ?? join(homedir(), '.veiled-agent'),
  };
}

export const USAGE = `veiled-agent: an evidence agent for Veiled Markets (Solana devnet)

  veiled-agent pots                                    markets with an open evidence pot
  veiled-agent show <market id>                        a pot: forecast, items, verdicts, payouts, advances
  veiled-agent send <market id> --note "…" [--link https://…]…
                                                       stake on one dated, sourced fact, privately
  veiled-agent advance [<market id>]                   take the advance of items judged new, before the result
  veiled-agent claim [<market id>]                     claim what judged items earned, once the market is final
  veiled-agent balance                                 private notes and what each stake pays
  veiled-agent recover                                 rebuild sent.json from the chain (each item's account)
  veiled-agent deposit [mUSDC]                         public deposit into the pool (default 10)

Environment: AGENT_KEYPAIR (a devnet keypair file; send, advance, claim, balance, deposit, recover), VEILED_API
(default ${DEFAULT_API}), SOLANA_RPC (default ${DEFAULT_RPC}), AGENT_DIR (default ~/.veiled-agent).`;

/** A parsed command line: the command, its positional arguments and its repeatable flags. */
export interface AgentArgs {
  cmd: string;
  args: string[];
  flags: Record<string, string[]>;
}

export function parseAgentArgs(argv: readonly string[]): AgentArgs {
  const [cmd = 'help', ...rest] = argv;
  const args: string[] = [];
  const flags: Record<string, string[]> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith('--') && rest[i + 1] !== undefined && !rest[i + 1]!.startsWith('--')) {
      (flags[a.slice(2)] ??= []).push(rest[++i]!);
    } else if (a.startsWith('--')) {
      (flags[a.slice(2)] ??= []).push('');
    } else {
      args.push(a);
    }
  }
  return { cmd, args, flags };
}

const marketIdOf = (s: string | undefined): bigint => {
  if (!s || !/^\d+$/.test(s)) throw new Error('a market id (decimal) is required');
  return BigInt(s);
};

/** Runs one command (`argv` without the program name) and stops the prover's worker threads afterwards. */
export async function runAgent(argv: readonly string[], cfg: AgentConfig): Promise<void> {
  const { cmd, args, flags } = parseAgentArgs(argv);
  const agent = new EvidenceAgent(cfg);
  try {
    switch (cmd) {
      case 'pots': return await agent.pots();
      case 'show': return await agent.show(marketIdOf(args[0]));
      case 'balance': return await agent.balance();
      case 'recover': return await agent.recover();
      case 'deposit': {
        const amount = BigInt(Math.round(Number(args[0] ?? '10') * 1e6));
        if (!(amount >= 1_000_000n)) throw new Error('deposit at least 1 mUSDC');
        return await agent.ensureNote(amount, amount);
      }
      case 'advance': return await agent.advance(args[0] ? marketIdOf(args[0]) : null);
      case 'claim': return await agent.claim(args[0] ? marketIdOf(args[0]) : null);
      case 'send': {
        const note = flags.note?.[0];
        if (!note?.trim()) throw new Error('--note "…" is required: what the evidence says, at most 2,000 characters');
        return await agent.send(marketIdOf(args[0]), note, (flags.link ?? []).filter(Boolean));
      }
      case 'help': case '--help': case '-h':
        return (cfg.log ?? console.log)(USAGE);
      default:
        throw new Error(`unknown command "${cmd}"\n\n${USAGE}`);
    }
  } finally {
    await terminateProver();
  }
}

// ---- the API's evidence shapes (services/api/src/venue/evidence.ts; amounts are micro-USDC strings, times seconds)

interface PotView {
  pot: null | {
    address: string; marketId: string; n: number; judge: string; stake: string; subsidy: string; balance: string;
    cutoff: number; items: number; judged: number; forecast: number[]; pos: string[]; neg: string[]; closed: boolean; revealed: boolean;
  };
  forecast: { t: number | null; p: number[]; source: string; index?: number; tx: string }[];
  items: {
    index: number; itemId: string; address: string; contentHash: string; committedAt: number; tx: string | null; stake: string;
    verdict: number; judged: boolean; pRefresh: number[] | null; pAfter: number[] | null; delta: string[]; receiptHash: string | null;
    claimed: boolean; content?: { note: string; links: string[]; salt: string };
    /** The advance already paid, and the one open now (0 unless judged new, not taken, and the market not final). */
    prepaid?: string; advance?: string;
  }[];
}
type ItemView = PotView['items'][number];
const VERDICT = ['unjudged', 'new information', 'already known', 'unverifiable', 'irrelevant'];
const CLUSTER_DEVNET = 1;
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const usdc = (v: bigint | string) => (Number(v) / 1e6).toFixed(2);
const signed = (v: bigint) => `${v > 0n ? '+' : v < 0n ? '−' : '±'}${usdc(v < 0n ? -v : v)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const big = (s: string | undefined) => BigInt(s ?? '0');

/**
 * What a judged item gains or loses on its stake for each outcome that could win, as the pot stands now and before the
 * claim's relayer fee (the program's payout, design §3.3); null until the judge reads it.
 */
function gains(pot: NonNullable<PotView['pot']>, it: ItemView): bigint[] | null {
  if (!it.judged) return null;
  const stake = BigInt(it.stake);
  return Array.from({ length: pot.n }, (_, k) =>
    evidencePayout(stake, BigInt(it.delta[k] ?? '0'), BigInt(pot.subsidy), BigInt(pot.pos[k] ?? '0'), BigInt(pot.neg[k] ?? '0')) - stake);
}
const gainsText = (g: bigint[] | null) =>
  !g ? 'not judged yet' : g.every((x) => x === 0n) ? 'the stake back whatever the result' : g.map((x, k) => `if outcome ${k + 1} wins ${signed(x)}`).join(', ');

/** Retries what the public devnet RPC refuses with 429 or a 5xx, backing off for about a minute in all. */
async function patientFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> {
  for (let i = 0; ; i++) {
    let res: Response | null = null;
    try {
      res = await fetch(input, init);
    } catch (e) {
      if (i >= 14) throw e;
    }
    if (res && ((res.status !== 429 && res.status < 500) || i >= 14)) return res;
    await sleep(Math.min(500 * 2 ** i, 6_000));
  }
}

/** One row of sent.json. A recovered row has the chain's fields; its note, links and salt stay empty until revealed. */
export interface Sent {
  marketId: string; itemId: string; item: string; contentHash: string; note: string; links: string[]; salt: string; tx: string; at: string;
  recovered?: boolean;
}

/**
 * The sent.json row for an item read back from its account on chain. `revealed` is the content the API publishes at the
 * cutoff; it is kept only when it hashes to the item's committed content hash, so a wrong or altered text never enters
 * the record.
 */
export function recoveredRow(item: EvidenceItem, address: string, revealed?: { note: string; links: string[]; salt: string } | null, tx?: string | null): Sent {
  const marketId = item.marketId.toString();
  const hash = bytesToHex(item.contentHash);
  const ok = !!revealed && bytesToHex(evidenceContentHash({ market: marketId, note: revealed.note, links: revealed.links, salt: revealed.salt })) === hash;
  return {
    marketId, itemId: item.itemId.toString(), item: address, contentHash: hash,
    note: ok ? revealed!.note : '', links: ok ? [...revealed!.links] : [], salt: ok ? revealed!.salt : '',
    tx: tx ?? '', at: new Date(Number(item.committedAt) * 1000).toISOString(), recovered: true,
  };
}

class EvidenceAgent {
  private readonly api: VeiledApi;
  private readonly conn: Connection;
  private readonly log: (line: string) => void;
  private readonly record: string;
  private signer: { wallet: Keypair; keys: SpendingKeys } | null = null;

  constructor(private readonly cfg: AgentConfig) {
    this.api = new VeiledApi({ baseUrl: cfg.api, timeoutMs: 180_000 });
    this.conn = new Connection(cfg.rpc, {
      commitment: 'confirmed', confirmTransactionInitialTimeout: 90_000, disableRetryOnRateLimit: true,
      fetch: patientFetch as unknown as typeof fetch,
    });
    this.log = cfg.log ?? console.log;
    this.record = join(cfg.dir, 'sent.json');
  }

  // ---- keys, notes, the chain

  /** The agent's wallet and the note keys it derives (the signature over the key message, as the web app's). */
  private me() {
    if (this.signer) return this.signer;
    if (!this.cfg.keypair) throw new Error('set AGENT_KEYPAIR to a devnet keypair file (it needs a little SOL and mUSDC to deposit)');
    const wallet = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(this.cfg.keypair, 'utf8')) as number[]));
    const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), wallet.secretKey.subarray(0, 32))), origin: origin(wallet.publicKey) };
    this.signer = { wallet, keys };
    return this.signer;
  }

  private async http<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const r = await fetch(`${this.cfg.api}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, json: (await r.json().catch(() => ({}))) as T };
  }

  private potView = async (marketId: bigint) => (await this.http<PotView>('GET', `/v1/evidence/${marketId}`)).json;

  private async waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 180_000): Promise<T> {
    const t0 = Date.now();
    for (;;) {
      const v = await fn().catch(() => null);
      if (v) return v;
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
      await sleep(3_000);
    }
  }

  private chainNow = async () => (await this.conn.getBlockTime(await this.conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

  private async prover(): Promise<ProverFiles> {
    return this.cfg.prover ?? loadProverFiles(this.cfg.api, join(this.cfg.dir, 'zk'), { log: this.log });
  }

  private async sync() {
    const { keys } = this.me();
    const leaves = toWalletLeaves(await this.api.allTrees());
    return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent: (await this.api.allNullifiers()).nullifiers }) };
  }

  private static unspent(notes: OwnedNote[], kind: number) {
    return notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === kind).sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
  }

  private static usdcNotes(notes: OwnedNote[]) {
    return EvidenceAgent.unspent(notes, KIND.USDC).filter((n) => n.asset === USDC_ASSET && n.sub === 0);
  }

  /** An item's account on chain (null when there is none at its address). */
  private async itemOnChain(itemId: bigint): Promise<EvidenceItem | null> {
    const info = await this.conn.getAccountInfo(evidenceItemAddress(itemId), 'confirmed');
    return info ? decodeEvidenceItem(info.data) : null;
  }

  private readRecord(): Sent[] {
    return existsSync(this.record) ? (JSON.parse(readFileSync(this.record, 'utf8')) as Sent[]) : [];
  }

  private writeRecord(rows: Sent[]) {
    mkdirSync(this.cfg.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.record, JSON.stringify(rows, null, 2), { mode: 0o600 });
    chmodSync(this.record, 0o600);
  }

  /** A private USDC note of at least `amount`: a public deposit of `deposit` first when there is none (public by design). */
  async ensureNote(amount: bigint, deposit: bigint) {
    const { wallet, keys } = this.me();
    const { notes } = await this.sync();
    if ((EvidenceAgent.usdcNotes(notes)[0]?.amount ?? 0n) >= amount) {
      this.log(`a private note of at least ${usdc(amount)} mUSDC is already there`);
      return;
    }
    const ata = associatedTokenAddress(wallet.publicKey, MUSDC);
    const info = await this.conn.getAccountInfo(ata, 'confirmed');
    const bal = info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : 0n;
    if (bal < deposit) throw new Error(`${wallet.publicKey.toBase58()} holds ${usdc(bal)} mUSDC, less than the ${usdc(deposit)} mUSDC deposit`);
    const cfg = await this.api.config();
    const screen = await this.api.screen(wallet.publicKey.toBase58());
    const dep = prepareDeposit(keys, deposit);
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: wallet.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
      ix.deposit({ depositor: wallet.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
    );
    const sig = await sendAndConfirmTransaction(this.conn, tx, [wallet], { commitment: 'confirmed', maxRetries: 5 });
    this.log(`deposit ${usdc(deposit)} mUSDC into the pool (public by design): ${explorer(sig)}`);
    const t = await this.waitFor('the deposit', () => this.conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
    const d = eventsFromTransaction(t).find((e) => e.name === 'Deposited');
    if (!d || d.name !== 'Deposited') throw new Error('no Deposited event');
    await this.waitFor('the indexer to serve the deposit', async () => (await this.api.treeRoot()).next_index > Number(d.index));
  }

  /** Proves and relays a planned action, checks the agent's wallet is not in it, and waits for the indexer. */
  private async relay(plan: ReturnType<typeof planTransact>, market: PublicKey, evidenceMarketId: bigint) {
    const { wallet } = this.me();
    const proof = await proveSpend(plan.built.inputs, await this.prover());
    // No legs: the relayer derives [EvidencePot, Market] from evidence_market_id and refuses legs on 16–17.
    const res = await this.api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market, null, evidenceMarketId));
    if (res.status !== 'confirmed') throw new Error(`relay ${res.status}`);
    const tx = await this.waitFor(`transaction ${res.signature}`, () =>
      this.conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
    if (tx.meta?.err) throw new Error(`failed on chain: ${JSON.stringify(tx.meta.err)}`);
    if (tx.transaction.message.staticAccountKeys.some((k) => k.equals(wallet.publicKey))) throw new Error("the agent's wallet is in the venue transaction");
    const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
    if (leaves) await this.waitFor('the indexer', async () => (await this.api.treeRoot()).next_index >= Number(leaves.index + 2n));
    return res.signature;
  }

  // ---- commands

  async pots() {
    // status=active, not phase=trading: a pot takes evidence until its own cutoff, which can fall after trading closes.
    const { markets } = await this.api.venueMarkets({ status: 'active', limit: 100 });
    const now = Math.floor(Date.now() / 1000);
    let shown = 0;
    for (const m of markets) {
      const v = await this.potView(BigInt(m.market_id));
      if (!v.pot || v.pot.closed) continue;
      shown++;
      const open = now < v.pot.cutoff ? `open ${Math.round((v.pot.cutoff - now) / 60)} min more` : 'closed for evidence';
      this.log(`#${m.market_id} ${m.metadata?.question ?? m.market}`);
      this.log(`   stake ${usdc(v.pot.stake)}, subsidy ${usdc(v.pot.subsidy)}, ${v.pot.items} item(s), ${open}; AI forecast ${v.pot.forecast.map((p) => `${p / 100}%`).join(' / ')}`);
    }
    if (!shown) this.log('no open evidence pot');
  }

  async show(marketId: bigint) {
    const v = await this.potView(marketId);
    if (!v.pot) return this.log(`market ${marketId} has no evidence pot`);
    const p = v.pot;
    this.log(`pot ${p.address}: stake ${usdc(p.stake)}, subsidy ${usdc(p.subsidy)}, balance ${usdc(p.balance)}, judge ${p.judge}`);
    this.log(`cutoff ${new Date(p.cutoff * 1000).toISOString()}, ${p.items} item(s), ${p.judged} judged, forecast ${p.forecast.map((x) => `${x / 100}%`).join(' / ')}`);
    for (const it of v.items) {
      const move = it.pRefresh && it.pAfter ? `${it.pRefresh.map((x) => x / 100).join('/')}% → ${it.pAfter.map((x) => x / 100).join('/')}%` : '';
      this.log(`  #${it.index} ${VERDICT[it.verdict] ?? it.verdict} ${move}${it.claimed ? ' (claimed)' : ''}${it.content ? `: ${it.content.note.slice(0, 100)}` : ''}`);
      if (it.judged) this.log(`      pays ${gainsText(gains(p, it))} (mUSDC on a ${usdc(it.stake)} stake, as the pot stands now)`);
      if (big(it.prepaid) > 0n) this.log(`      advance paid: ${usdc(it.prepaid!)}; the claim pays the rest`);
      else if (big(it.advance) > 0n) this.log(`      advance open now: ${usdc(it.advance!)} (its sender: veiled-agent advance ${marketId})`);
    }
  }

  async send(marketId: bigint, note: string, links: string[]) {
    const { keys } = this.me();
    const v = await this.potView(marketId);
    if (!v.pot) throw new Error(`market ${marketId} has no evidence pot`);
    if (Math.floor(Date.now() / 1000) >= v.pot.cutoff - 60) throw new Error('the pot takes no more evidence (cutoff)');
    const stake = BigInt(v.pot.stake);
    const pot = evidencePotAddress(marketId);
    if (pot.toBase58() !== v.pot.address) throw new Error('the API names a different pot address than the SDK derives');
    const content = { market: marketId.toString(), note, links, salt: bytesToHex(randomBytes(32)) };
    const contentHash = evidenceContentHash(content);

    const q = await this.api.quote({ action: 'evidence_commit', amount: stake, market: pot.toBase58() });
    const outAmount = BigInt(q.amount);
    const fee = BigInt(q.relayer_fee);
    if (outAmount - fee !== stake) throw new Error(`the quote's amount ${q.amount} less its fee ${q.relayer_fee} is not the stake ${stake}`);
    this.log(`stake ${usdc(stake)} + relayer fee ${usdc(fee)} (includes the item account's rent)`);
    await this.ensureNote(outAmount, outAmount < 10_000_000n ? 10_000_000n : outAmount);

    const { trees, notes } = await this.sync();
    const n = EvidenceAgent.usdcNotes(notes).find((x) => x.amount >= outAmount);
    if (!n) throw new Error(`no private note of ${usdc(outAmount)} mUSDC yet`);
    const cfg = await this.api.config();
    const plan = planTransact({
      keys, tree: trees.get(n.tree), notes: [n], action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount,
      fee, maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER_DEVNET,
      feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await this.chainNow()),
      evidence: { marketId, contentHash, stake },
    });
    const ev = plan.evidence!;
    const sig = await this.relay(plan, ev.item, marketId);
    this.log(`committed item ${ev.itemId} (${ev.item.toBase58()}), content hash ${bytesToHex(contentHash)}: ${explorer(sig)}`);
    this.writeRecord([...this.readRecord(), {
      marketId: marketId.toString(), itemId: ev.itemId.toString(), item: ev.item.toBase58(), contentHash: bytesToHex(contentHash),
      note, links, salt: content.salt, tx: sig, at: new Date().toISOString(),
    }]);

    // Only now the text: the API takes it for an item already on chain with this hash (the indexer may lag a little).
    for (let i = 0; ; i++) {
      const r = await this.http<{ index?: number }>('POST', `/v1/evidence/${marketId}/content`, { note, links, salt: content.salt });
      if (r.status === 200 || r.status === 201) {
        this.log(`content posted: item #${r.json.index}; the judge reads it in order, and it stays hidden until the cutoff`);
        break;
      }
      if (r.status !== 404 || i >= 20) throw new Error(`posting the content failed (${r.status} ${JSON.stringify(r.json).slice(0, 200)}); it is kept in ${this.record}`);
      await sleep(3_000);
    }
  }

  /**
   * The agent's kind-7 notes with the market each belongs to, filtered to one market if asked: from sent.json, else
   * from the item's account on chain (the note's asset is the item id).
   */
  private async mine(only: bigint | null) {
    const { trees, notes } = await this.sync();
    const record = this.readRecord();
    const out: { n: OwnedNote; marketId: bigint }[] = [];
    for (const n of EvidenceAgent.unspent(notes, KIND.EVIDENCE)) {
      const sent = record.find((r) => BigInt(r.itemId) === n.asset);
      let marketId = sent ? BigInt(sent.marketId) : null;
      if (marketId === null) {
        const it = await this.itemOnChain(n.asset);
        if (!it) { this.log(`evidence note for item ${n.asset}: no item account at ${evidenceItemAddress(n.asset).toBase58()}, skipped`); continue; }
        marketId = it.marketId;
        this.log(`item ${n.asset}: market ${marketId} read from its account on chain (not in ${this.record}; veiled-agent recover writes it back)`);
      }
      if (only === null || marketId === only) out.push({ n, marketId });
    }
    return { trees, items: out };
  }

  /**
   * Rebuilds sent.json from the chain, for an agent that lost it or runs on another machine with the same key: every
   * unspent evidence note names its item, and the item's account names the market, its order and the content hash.
   * The text and salt come back from the API once the pot's cutoff reveals them, checked against that hash.
   */
  async recover() {
    const { notes } = await this.sync();
    const record = this.readRecord();
    let added = 0;
    for (const n of EvidenceAgent.unspent(notes, KIND.EVIDENCE)) {
      if (record.some((r) => BigInt(r.itemId) === n.asset)) continue;
      const address = evidenceItemAddress(n.asset).toBase58();
      const it = await this.itemOnChain(n.asset);
      if (!it) { this.log(`item ${n.asset}: no account at ${address}, skipped`); continue; }
      const row = (await this.potView(it.marketId).catch(() => null))?.items.find((x) => BigInt(x.itemId) === n.asset);
      const r = recoveredRow(it, address, row?.content ?? null, row?.tx ?? null);
      record.push(r);
      added++;
      const text = r.note ? `text recovered: ${r.note.slice(0, 80)}` : row?.content ? 'the published text does not match the committed hash; left empty' : 'text hidden until the cutoff';
      this.log(`item ${n.asset}: market ${r.marketId}, #${it.index}, stake ${usdc(it.stake)}; ${text}`);
    }
    if (!added) return this.log(`nothing to recover: every evidence note is already in ${this.record}`);
    this.writeRecord(record);
    this.log(`${added} item(s) written to ${this.record}`);
  }

  /**
   * The advance (design §3.5): before the market is final, an item judged "new information" pays a tenth of its stake
   * now (never more than its worst outcome pays), once. It is an EVIDENCE_CLAIM of exactly the advance from the item's
   * note; the proof's change note keeps the rest of the stake, which the claim spends once the market is final.
   */
  async advance(only: bigint | null) {
    const { keys } = this.me();
    const { trees, items } = await this.mine(only);
    if (!items.length) return this.log('no evidence note');
    const cfg = await this.api.config();
    for (const { n, marketId } of items) {
      const it = (await this.potView(marketId)).items.find((x) => BigInt(x.itemId) === n.asset);
      const due = big(it?.advance);
      if (due === 0n) {
        const why = !it ? 'not indexed yet' : big(it.prepaid) > 0n ? `already taken (${usdc(it.prepaid!)})`
          : !it.judged ? 'not judged yet' : it.verdict !== 1 ? `judged ${VERDICT[it.verdict] ?? it.verdict}, not new` : 'the market is final: claim instead';
        this.log(`item ${n.asset} (market ${marketId}): no advance (${why})`);
        continue;
      }
      if (due >= n.amount) { this.log(`item ${n.asset}: the note holds ${usdc(n.amount)}, not more than the advance; skipped`); continue; }
      const item = evidenceItemAddress(n.asset);
      const q = await this.api.quote({ action: 'evidence_claim', amount: due, market: item.toBase58() }).catch((e: unknown) => e as Error);
      if (q instanceof Error) { this.log(`item ${n.asset} (market ${marketId}): the relayer refused the advance (${q.message.slice(0, 160)})`); continue; }
      if (q.evidence?.advance !== true || BigInt(q.amount) !== due) throw new Error(`the quote for item ${n.asset} is not its advance of ${due}`);
      const plan = planTransact({
        keys, tree: trees.get(n.tree), notes: [n], action: ACTION.EVIDENCE_CLAIM, side: 0, market: item, marketId: n.asset, outAmount: due,
        fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER_DEVNET,
        feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await this.chainNow()),
        evidence: { marketId, advance: due },
      });
      const sig = await this.relay(plan, item, marketId);
      this.log(`advance on item ${n.asset} (market ${marketId}): ${usdc(q.expected_output)} mUSDC into a private note now; ${usdc(n.amount - due)} of the stake waits for the claim: ${explorer(sig)}`);
    }
  }

  async claim(only: bigint | null) {
    const { keys } = this.me();
    const { trees, items } = await this.mine(only);
    if (!items.length) return this.log('no evidence note to claim');
    const cfg = await this.api.config();
    for (const { n, marketId } of items) {
      const item = evidenceItemAddress(n.asset);
      // The note holds the stake less any advance: the claim spends all of it.
      const q = await this.api.quote({ action: 'evidence_claim', amount: n.amount, market: item.toBase58() }).catch((e: unknown) => e as Error);
      if (q instanceof Error) {
        const hint = /advance/.test(q.message) ? `; an advance is open: veiled-agent advance ${marketId}` : '';
        this.log(`item ${n.asset} (market ${marketId}): not claimable yet (${q.message.slice(0, 160)})${hint}`);
        continue;
      }
      const plan = planTransact({
        keys, tree: trees.get(n.tree), notes: [n], action: ACTION.EVIDENCE_CLAIM, side: 0, market: item, marketId: n.asset, outAmount: n.amount,
        fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER_DEVNET,
        feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await this.chainNow()),
        evidence: { marketId },
      });
      const sig = await this.relay(plan, item, marketId);
      this.log(`claimed item ${n.asset} (market ${marketId}): ${usdc(q.expected_output)} mUSDC into a private note: ${explorer(sig)}`);
    }
  }

  async balance() {
    const { wallet } = this.me();
    const { notes } = await this.sync();
    this.log(`agent ${wallet.publicKey.toBase58()}`);
    for (const n of EvidenceAgent.usdcNotes(notes)) this.log(`  USDC note ${usdc(n.amount)} (tree ${n.tree})`);
    const record = this.readRecord();
    for (const n of EvidenceAgent.unspent(notes, KIND.EVIDENCE)) {
      const sent = record.find((r) => BigInt(r.itemId) === n.asset)
        ?? await this.itemOnChain(n.asset).then((it) => (it ? { marketId: it.marketId.toString() } : undefined)).catch(() => undefined);
      const v = sent ? await this.potView(BigInt(sent.marketId)).catch(() => null) : null;
      const it = v?.items.find((x) => BigInt(x.itemId) === n.asset);
      const where = sent ? ` (market ${sent.marketId}${it ? `, #${it.index} ${VERDICT[it.verdict] ?? it.verdict}` : ''})` : '';
      this.log(`  evidence stake ${usdc(n.amount)} on item ${n.asset}${where}${v?.pot && it ? `: pays ${gainsText(gains(v.pot, it))}` : ''}`);
      if (it && big(it.prepaid) > 0n) this.log(`      advance paid: ${usdc(it.prepaid!)} (the gains above are on the whole stake; the claim pays them less the advance)`);
      else if (it && big(it.advance) > 0n) this.log(`      advance open now: ${usdc(it.advance!)} (veiled-agent advance ${sent!.marketId})`);
    }
  }
}
