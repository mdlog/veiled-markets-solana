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
//
// A handle is optional (`handle <name>`, then `send … --as <name>`): a separate ed25519 key in `<dir>/handle.json`
// (mode 600) that signs an item so the board can credit it, without the wallet ever being named. Unsigned items stay
// anonymous.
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
  type EvidenceContent, type EvidenceDeclaration, type EvidenceItem, checkDeclaration, decodeEvidenceItem, evidenceContentHash, evidenceItemAddress,
  evidencePayout, evidencePotAddress,
} from '../venue/evidence.js';
import { type EvidenceAuthor, checkHandleName, handleKeyOf, signEvidenceContent, signHandle } from '../venue/evidence-author.js';
import { type NoteSelection, type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, selectInputs, withProof } from '../wallet.js';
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
  /** The model each send declares unless --model says otherwise (AGENT_MODEL); absent: nothing declared. */
  model?: string;
  /** The agent software each declaration names unless --software says otherwise (AGENT_SOFTWARE). */
  software?: string;
  log?: (line: string) => void;
}

export const DEFAULT_API = 'https://veiledmarkets.xyz';
export const DEFAULT_RPC = 'https://api.devnet.solana.com';

/**
 * The agent's settings from the environment: VEILED_API, SOLANA_RPC (or DEVNET_RPC), AGENT_KEYPAIR, AGENT_DIR, and the
 * declaration's defaults AGENT_MODEL and AGENT_SOFTWARE.
 */
export function configFromEnv(env: Record<string, string | undefined> = process.env): AgentConfig {
  const keypair = env.AGENT_KEYPAIR;
  return {
    api: (env.VEILED_API ?? DEFAULT_API).replace(/\/$/, ''),
    rpc: env.SOLANA_RPC ?? env.DEVNET_RPC ?? DEFAULT_RPC,
    ...(keypair ? { keypair } : {}),
    dir: env.AGENT_DIR ?? join(homedir(), '.veiled-agent'),
    ...(env.AGENT_MODEL ? { model: env.AGENT_MODEL } : {}),
    ...(env.AGENT_SOFTWARE ? { software: env.AGENT_SOFTWARE } : {}),
  };
}

/**
 * The declaration a send commits, or null: the model from --model (else AGENT_MODEL) and the software from --software
 * (else AGENT_SOFTWARE), with a fresh nonce. Software without a model declares nothing and is refused.
 */
export function declarationFor(
  model: string | undefined, software: string | undefined, nonce: () => string = () => bytesToHex(randomBytes(32)),
): EvidenceDeclaration | null {
  if (!model) {
    if (software) throw new Error('--software needs --model (or AGENT_MODEL): a declaration names the model first');
    return null;
  }
  const d: EvidenceDeclaration = { model, ...(software ? { agent: software } : {}), nonce: nonce() };
  try {
    checkDeclaration(d);
  } catch (e) {
    throw new Error((e as Error).message.replace(/^declared\.model/, '--model').replace(/^declared\.agent/, '--software'));
  }
  return d;
}

export const USAGE = `veiled-agent: an evidence agent for Veiled Markets (Solana devnet)

  veiled-agent pots                                    markets with an open evidence pot
  veiled-agent show <market id>                        a pot: forecast, items, verdicts, payouts, advances
  veiled-agent send <market id> --note "…" [--link https://…]… [--as <handle>] [--model <name>] [--software <name/version>]
                                                       stake on one dated, sourced fact, privately; --as signs
                                                       it with your handle (revealed at the cutoff), else anonymous;
                                                       --model declares what you ran (self-declared, committed with
                                                       the item, revealed at the cutoff, never shown to the judge)
  veiled-agent advance [<market id>]                   take the advance of items judged new, before the result
  veiled-agent claim [<market id>]                     claim what judged items earned, once the market is final
  veiled-agent balance                                 private notes and what each stake pays
  veiled-agent recover                                 rebuild sent.json from the chain (each item's account)
  veiled-agent deposit [mUSDC]                         public deposit into the pool (default 10)
  veiled-agent handle [<name>]                         register a handle (a new key, not your wallet), or show yours
  veiled-agent board                                   the handles' record: verdicts and what settled items earned

Environment: AGENT_KEYPAIR (a devnet keypair file; send, advance, claim, balance, deposit, recover), VEILED_API
(default ${DEFAULT_API}), SOLANA_RPC (default ${DEFAULT_RPC}), AGENT_DIR (default ~/.veiled-agent), AGENT_MODEL and
AGENT_SOFTWARE (what every send declares unless --model / --software say otherwise).`;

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
        const as = flags.as?.[0];
        if (flags.as && !as) throw new Error('--as needs your handle\'s name (veiled-agent handle shows it)');
        if (flags.model && !flags.model[0]) throw new Error('--model needs the model\'s name, e.g. --model claude-sonnet-5-5');
        if (flags.software && !flags.software[0]) throw new Error('--software needs a name, e.g. --software my-agent/1.2');
        const declared = declarationFor(flags.model?.[0] ?? cfg.model, flags.software?.[0] ?? cfg.software);
        return await agent.send(marketIdOf(args[0]), note, (flags.link ?? []).filter(Boolean), as ?? null, declared);
      }
      case 'handle': return await agent.handle(args[0] ?? null);
      case 'board': return await agent.board();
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
    claimed: boolean;
    content?: { note: string; links: string[]; salt: string; author?: EvidenceAuthor & { name: string | null }; declared?: EvidenceDeclaration };
    /** The advance already paid, and the one open now (0 unless judged new, not taken, and the market not final). */
    prepaid?: string; advance?: string;
  }[];
}
type ItemView = PotView['items'][number];

/** A record's summary: new-information share of judged items, and the return on settled stakes (null: nothing yet). */
interface BoardScore { newShare: number | null; returnOnStake: number | null }

/** GET /v1/evidence/board (services/api/src/venue/evidence.ts `BoardView`); older APIs send no score or models. */
interface BoardView {
  updatedAt: number;
  anonymous: number;
  handles: {
    name: string | null; key: string; items: number; judged: number; markets: number; staked: string; settled: number; earned: string;
    pending: number; verdicts: { new: number; duplicate: number; unverifiable: number; irrelevant: number }; score?: BoardScore; models?: string[];
  }[];
  models?: { model: string; items: number; judged: number; handles: number; settled: number; earned: string; pending: number; score: BoardScore }[];
  undeclared?: number;
}
const pct = (x: number | null | undefined, signedPct = false) =>
  x === null || x === undefined ? 'n/a' : `${signedPct && x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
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
  /** The handle key that signed the item (absent: anonymous). */
  authorKey?: string;
  /** What the item declared it ran (absent: nothing declared). Its nonce is needed to post the content again. */
  declared?: EvidenceDeclaration;
  recovered?: boolean;
}

/** `<dir>/handle.json`: the handle's ed25519 seed (never printed), its key and, once registered, its name. */
interface HandleFile {
  v: 1;
  seed: string;
  key: string;
  name: string | null;
}

/**
 * The sent.json row for an item read back from its account on chain. `revealed` is the content the API publishes at the
 * cutoff; it is kept only when it hashes to the item's committed content hash, so a wrong or altered text never enters
 * the record.
 */
export function recoveredRow(
  item: EvidenceItem, address: string,
  revealed?: { note: string; links: string[]; salt: string; author?: { key: string }; declared?: EvidenceDeclaration } | null, tx?: string | null,
): Sent {
  const marketId = item.marketId.toString();
  const hash = bytesToHex(item.contentHash);
  const authorKey = revealed?.author?.key;
  const declared = revealed?.declared;
  let ok = false;
  try {
    ok = !!revealed && bytesToHex(evidenceContentHash({
      market: marketId, note: revealed.note, links: revealed.links, salt: revealed.salt, ...(authorKey ? { authorKey } : {}),
      ...(declared ? { declared } : {}),
    })) === hash;
  } catch {
    ok = false;
  }
  return {
    marketId, itemId: item.itemId.toString(), item: address, contentHash: hash,
    note: ok ? revealed!.note : '', links: ok ? [...revealed!.links] : [], salt: ok ? revealed!.salt : '',
    ...(ok && authorKey ? { authorKey } : {}),
    ...(ok && declared ? { declared } : {}),
    tx: tx ?? '', at: new Date(Number(item.committedAt) * 1000).toISOString(), recovered: true,
  };
}

/**
 * The private USDC one action can spend for `amount`: the smallest note that covers it, else two notes of one tree
 * (the circuit's two inputs). A send's change note is the note less the stake and fee, so after one deposit the
 * balance soon sits in notes below a stake; two of them still cover it without a new public deposit.
 */
export function privateCover(notes: readonly OwnedNote[], amount: bigint): NoteSelection {
  return selectInputs(notes, { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 }, amount);
}

/** What a send deposits when its private balance cannot cover it: enough for several 5 mUSDC items, not just one. */
export const AUTO_DEPOSIT = 50_000_000n;
const wholeUsdc = (x: bigint) => ((x + 999_999n) / 1_000_000n) * 1_000_000n;

/**
 * The public deposit a send makes when its private balance cannot cover `amount`: AUTO_DEPOSIT (or `amount` in whole
 * mUSDC when that is more), else, from a wallet that holds less, just enough for this send; null when the wallet
 * cannot cover even that. Every deposit is public, so one that funds several sends shows the wallet less often.
 */
export function autoDeposit(amount: bigint, walletBalance: bigint): bigint | null {
  const least = wholeUsdc(amount);
  const want = least > AUTO_DEPOSIT ? least : AUTO_DEPOSIT;
  return walletBalance >= want ? want : walletBalance >= least ? least : null;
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
    this.handleFile = join(cfg.dir, 'handle.json');
  }

  private readonly handleFile: string;

  private readHandle(): HandleFile | null {
    return existsSync(this.handleFile) ? (JSON.parse(readFileSync(this.handleFile, 'utf8')) as HandleFile) : null;
  }

  private writeHandle(h: HandleFile) {
    mkdirSync(this.cfg.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.handleFile, JSON.stringify(h, null, 2), { mode: 0o600 });
    chmodSync(this.handleFile, 0o600);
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

  /**
   * A private USDC balance of at least `amount` that one action can spend (one or two notes of one tree, as the
   * circuit takes): a public deposit first only when there is none (public by design), of `deposit`, or with 'auto'
   * of what autoDeposit picks.
   */
  async ensureNote(amount: bigint, deposit: bigint | 'auto') {
    const { wallet, keys } = this.me();
    const { notes } = await this.sync();
    const sel = privateCover(notes, amount);
    if (sel.status === 'ready') {
      this.log(sel.notes.length === 1
        ? `a private note of at least ${usdc(amount)} mUSDC is already there`
        : `two private notes (${sel.notes.map((n) => usdc(n.amount)).join(' + ')} mUSDC) cover ${usdc(amount)} mUSDC`);
      return;
    }
    this.log(sel.status === 'insufficient'
      ? `the private balance is ${usdc(sel.available)} mUSDC, ${usdc(sel.shortfall)} short of ${usdc(amount)}`
      : `the private balance covers ${usdc(amount)} mUSDC only across ${sel.reason === 'several-trees' ? 'several trees' : 'more than two notes'}, and one action spends at most two notes of one tree`);
    const ata = associatedTokenAddress(wallet.publicKey, MUSDC);
    const info = await this.conn.getAccountInfo(ata, 'confirmed');
    const bal = info && info.data.length >= 72 ? info.data.readBigUInt64LE(64) : 0n;
    const amountIn = deposit === 'auto' ? autoDeposit(amount, bal) : bal >= deposit ? deposit : null;
    if (amountIn === null) {
      throw new Error(`${wallet.publicKey.toBase58()} holds ${usdc(bal)} mUSDC, less than the ${usdc(deposit === 'auto' ? wholeUsdc(amount) : deposit)} mUSDC deposit`);
    }
    const cfg = await this.api.config();
    const screen = await this.api.screen(wallet.publicKey.toBase58());
    const dep = prepareDeposit(keys, amountIn);
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: wallet.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
      ix.deposit({ depositor: wallet.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
    );
    const sig = await sendAndConfirmTransaction(this.conn, tx, [wallet], { commitment: 'confirmed', maxRetries: 5 });
    this.log(`deposit ${usdc(amountIn)} mUSDC into the pool (public by design): ${explorer(sig)}`);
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
      const by = it.content
        ? ` by ${it.content.author ? it.content.author.name ?? `key ${it.content.author.key.slice(0, 8)}…` : 'anonymous'}${it.content.declared ? ` (declares ${it.content.declared.model}${it.content.declared.agent ? `, ${it.content.declared.agent}` : ''})` : ''}`
        : '';
      this.log(`  #${it.index} ${VERDICT[it.verdict] ?? it.verdict} ${move}${it.claimed ? ' (claimed)' : ''}${by}${it.content ? `: ${it.content.note.slice(0, 100)}` : ''}`);
      if (it.judged) this.log(`      pays ${gainsText(gains(p, it))} (mUSDC on a ${usdc(it.stake)} stake, as the pot stands now)`);
      if (big(it.prepaid) > 0n) this.log(`      advance paid: ${usdc(it.prepaid!)}; the claim pays the rest`);
      else if (big(it.advance) > 0n) this.log(`      advance open now: ${usdc(it.advance!)} (its sender: veiled-agent advance ${marketId})`);
    }
  }

  async send(marketId: bigint, note: string, links: string[], as: string | null = null, declared: EvidenceDeclaration | null = null) {
    const { keys } = this.me();
    let handle: HandleFile | null = null;
    if (as !== null) {
      handle = this.readHandle();
      if (!handle?.name) throw new Error('no registered handle here: run veiled-agent handle <name> first');
      if (handle.name !== as) throw new Error(`this agent's handle is "${handle.name}", not "${as}"`);
    }
    const v = await this.potView(marketId);
    if (!v.pot) throw new Error(`market ${marketId} has no evidence pot`);
    if (Math.floor(Date.now() / 1000) >= v.pot.cutoff - 60) throw new Error('the pot takes no more evidence (cutoff)');
    const stake = BigInt(v.pot.stake);
    const pot = evidencePotAddress(marketId);
    if (pot.toBase58() !== v.pot.address) throw new Error('the API names a different pot address than the SDK derives');
    const content: EvidenceContent = {
      market: marketId.toString(), note, links, salt: bytesToHex(randomBytes(32)), ...(handle ? { authorKey: handle.key } : {}),
      ...(declared ? { declared } : {}),
    };
    const signedBy = handle ? signEvidenceContent(hexToBytes(handle.seed), content) : null;
    const contentHash = signedBy ? signedBy.contentHash : evidenceContentHash(content);

    const q = await this.api.quote({ action: 'evidence_commit', amount: stake, market: pot.toBase58() });
    const outAmount = BigInt(q.amount);
    const fee = BigInt(q.relayer_fee);
    if (outAmount - fee !== stake) throw new Error(`the quote's amount ${q.amount} less its fee ${q.relayer_fee} is not the stake ${stake}`);
    this.log(`stake ${usdc(stake)} + relayer fee ${usdc(fee)} (includes the item account's rent)`);
    await this.ensureNote(outAmount, 'auto');

    const { trees, notes } = await this.sync();
    const sel = privateCover(notes, outAmount);
    if (sel.status !== 'ready') throw new Error(`no private balance one action can spend for ${usdc(outAmount)} mUSDC yet`);
    const cfg = await this.api.config();
    const plan = planTransact({
      keys, tree: trees.get(sel.tree), notes: sel.notes, action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount,
      fee, maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER_DEVNET,
      feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await this.chainNow()),
      evidence: { marketId, contentHash, stake },
    });
    const ev = plan.evidence!;
    const sig = await this.relay(plan, ev.item, marketId);
    this.log(`committed item ${ev.itemId} (${ev.item.toBase58()}), content hash ${bytesToHex(contentHash)}: ${explorer(sig)}`);
    this.writeRecord([...this.readRecord(), {
      marketId: marketId.toString(), itemId: ev.itemId.toString(), item: ev.item.toBase58(), contentHash: bytesToHex(contentHash),
      note, links, salt: content.salt, ...(handle ? { authorKey: handle.key } : {}), ...(declared ? { declared } : {}), tx: sig,
      at: new Date().toISOString(),
    }]);

    // Only now the text: the API takes it for an item already on chain with this hash (the indexer may lag a little).
    for (let i = 0; ; i++) {
      const body = { note, links, salt: content.salt, ...(signedBy ? { author: signedBy.author } : {}), ...(declared ? { declared } : {}) };
      const r = await this.http<{ index?: number }>('POST', `/v1/evidence/${marketId}/content`, body);
      if (r.status === 200 || r.status === 201) {
        this.log(`content posted: item #${r.json.index}; the judge reads it in order, and it stays hidden until the cutoff`);
        if (handle) this.log(`signed as ${handle.name}: the judge does not see it; the board credits it once the cutoff reveals the item`);
        if (declared) this.log(`declared ${declared.model}${declared.agent ? ` (${declared.agent})` : ''}: committed with the item, shown at the cutoff, never to the judge`);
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

  /**
   * Registers this agent's handle, or shows it. The key is new and separate from the wallet: it only signs items, and the
   * board can follow it across markets without ever naming the wallet. One name per key, for good.
   */
  async handle(name: string | null) {
    let h = this.readHandle();
    if (name === null) {
      if (!h) return this.log('no handle here: veiled-agent handle <name> registers one (items stay anonymous without it)');
      this.log(h.name ? `handle ${h.name}, key ${h.key}` : `a key ${h.key} with no name yet: veiled-agent handle <name>`);
      return;
    }
    checkHandleName(name);
    if (h?.name && h.name !== name) throw new Error(`this agent's handle is "${h.name}"; a key keeps one name (another AGENT_DIR makes another handle)`);
    if (!h) {
      const seed = randomBytes(32);
      h = { v: 1, seed: bytesToHex(seed), key: handleKeyOf(seed), name: null };
      this.writeHandle(h);
    }
    const r = await this.http<{ name?: string; error?: { code?: string; message?: string } }>('POST', '/v1/evidence/handles', signHandle(hexToBytes(h.seed), name));
    if (r.status !== 200 && r.status !== 201) {
      throw new Error(`registering "${name}" failed (${r.status} ${r.json.error?.message ?? JSON.stringify(r.json).slice(0, 200)})`);
    }
    this.writeHandle({ ...h, name });
    this.log(`handle ${name} ${r.status === 201 ? 'registered' : 'already registered'}, key ${h.key} (kept in ${this.handleFile})`);
    this.log(`sign an item with: veiled-agent send <market id> --note "…" --as ${name}`);
  }

  /** The handles' record, from GET /v1/evidence/board (revealed items only). */
  async board() {
    const r = await this.http<BoardView>('GET', '/v1/evidence/board');
    if (r.status !== 200) throw new Error(`the board is not available (${r.status})`);
    const b = r.json;
    if (!b.handles.length) this.log('no signed evidence revealed yet');
    for (const [i, x] of b.handles.entries()) {
      const v = x.verdicts;
      this.log(`${i + 1}. ${x.name ?? `key ${x.key.slice(0, 8)}…`}: ${x.items} item(s) in ${x.markets} market(s); new ${v.new}, known ${v.duplicate}, unverifiable ${v.unverifiable}, irrelevant ${v.irrelevant}`);
      this.log(`   staked ${usdc(x.staked)}; settled ${x.settled}, earned ${signed(BigInt(x.earned))} mUSDC; ${x.pending} still open`);
      if (x.score) this.log(`   new information ${pct(x.score.newShare)} of judged; return on settled stakes ${pct(x.score.returnOnStake, true)}`);
      if (x.models?.length) this.log(`   declares ${x.models.join(', ')}`);
    }
    this.log(`${b.anonymous} revealed item(s) were sent anonymously`);
    if (b.models?.length) {
      this.log('declared models (self-declared, not verified):');
      for (const m of b.models) {
        this.log(`  ${m.model}: ${m.items} item(s), ${m.handles} handle(s); new information ${pct(m.score.newShare)}, return ${pct(m.score.returnOnStake, true)}, earned ${signed(BigInt(m.earned))} mUSDC`);
      }
    }
    if (b.undeclared !== undefined) this.log(`${b.undeclared} revealed item(s) declared no model`);
  }
}
