// Runs the Aleo-shaped calls the pages build ({ program, function, inputs }) on Solana:
//   - private trading (BUY, SELL, REDEEM, WITHDRAW) is proven in the browser and relayed: the user's wallet never
//     signs it and is not linked to the position on chain;
//   - public steps (votes, disputes, closing, claims, admin) are venue features that this deployment does not serve
//     yet: they throw VenueUnavailableError, never a fake success.
//
// NEAR-origin: src/lib/near/executor.ts (same exported names). Record inputs are the plaintexts from ./records.ts;
// they name the note to spend through its commitment.
import { getNearMarket } from './chain';
import { leoBig, leoNum } from './ids';
import { commitmentOf } from './records';
import { deposit, noteKeys, type PrivateStep } from './private';
import { SdkEngine } from './engine';
import { VenueUnavailableError } from './errors';

export interface AleoCall {
  program: string;
  function: string;
  inputs: string[];
  fee?: number;
  privateFee?: boolean;
  recordIndices?: number[];
}

export interface ExecResult {
  transactionId: string;
  value?: unknown;
}

// ------------------------------------------------------------------ bookkeeping the polling helpers read

const txOutcome = new Map<string, 'accepted' | 'rejected'>();
let lastStep: PrivateStep | null = null;
const stepListeners = new Set<(s: PrivateStep) => void>();

/** What a transaction this tab sent ended as ('accepted' once it ran). */
export const knownTxOutcome = (txId: string) => txOutcome.get(txId) ?? null;
/** Markets created by this tab: creation is a venue feature here, so there are none. */
export const createdMarketFor = (_questionHash: string): string | null => null;
/** The create page stashes its metadata before submitting; creation is not served yet, so nothing is kept. */
export function stashMarketMetadata(_questionHash: string, _meta: unknown): void {
  // no venue to create the market: see VenueUnavailableError in dispatch()
}
/** Progress of the private action in flight (unlocking → syncing → proving → relaying → done). */
export function onPrivateStep(cb: (s: PrivateStep) => void): () => void {
  stepListeners.add(cb);
  if (lastStep) cb(lastStep);
  return () => stepListeners.delete(cb);
}
const step = (s: PrivateStep) => {
  lastStep = s;
  for (const cb of stepListeners) cb(s);
};

// ------------------------------------------------------------------ calls

async function marketFor(id: string) {
  const m = await getNearMarket(id);
  if (!m) throw new Error('This market does not exist on this cluster.');
  return {
    address: m.id,
    marketId: m.question_hash,
    name: (JSON.parse(m.metadata) as { q?: string }).q ?? 'Market',
    registered: true,
    listed: true,
    endTs: Number(m.deadline) * 4,
    price: 0.5,
    liquidity: Number(m.total_liquidity),
  };
}

/** One private action, through the engine, with its steps reported. */
async function privateCall(run: (on: (e: { step: string }) => void) => Promise<{ signature: string }>): Promise<ExecResult> {
  const r = await run((e) => step(stepOfId(e.step)));
  return { transactionId: r.signature };
}

const stepOfId = (id: string): PrivateStep =>
  id === 'relay' || id === 'confirm' ? 'relaying' : id === 'prove' || id === 'witness' || id === 'download' || id === 'verify' ? 'proving' : id === 'sign' || id === 'screen' ? 'unlocking' : 'syncing';

async function dispatch(call: AleoCall): Promise<ExecResult> {
  const fn = call.function;
  const inputs = call.inputs ?? [];
  const engine = new SdkEngine();

  // ---- private trading (relayed)
  if (/^buy_shares(_private|_usdcx|_usad)?$/.test(fn)) {
    const [marketId, , amountIn, , minSharesOut] = inputs as [string, string, string, string, string];
    const market = await marketFor(marketId);
    const keys = await noteKeys();
    const snap = await engine.sync(keys, keys.wallet);
    return privateCall((on) =>
      engine.trade({ keys, wallet: keys.wallet, market, action: 'buy', side: 'yes', amount: leoBig(amountIn), minOutput: leoBig(minSharesOut || '0'), fee: 0n, snapshot: snap }, (e) => on({ step: e.step })),
    );
  }
  if (/^sell_shares(_usdcx|_usad)?$/.test(fn)) {
    const [record, , maxSharesUsed] = inputs as [string, string, string];
    const commitment = commitmentOf(record);
    if (commitment === null) throw new Error('This position is not a private note. Refresh your positions and try again.');
    const keys = await noteKeys();
    const snap = await engine.sync(keys, keys.wallet);
    const note = snap.notes.find((n) => n.commitment === commitment);
    if (!note) throw new Error('This private position was not found in your notes. Refresh and try again.');
    const market = await marketFor(note.asset.toString());
    return privateCall((on) =>
      engine.trade({ keys, wallet: keys.wallet, market, action: 'sell', side: note.sub === 2 ? 'no' : 'yes', amount: leoBig(maxSharesUsed), minOutput: 1n, fee: 0n, snapshot: snap }, (e) => on({ step: e.step })),
    );
  }
  if (/^(redeem_shares|claim_refund)(_usdcx|_usad)?$/.test(fn)) {
    const commitment = commitmentOf(inputs[0]);
    if (commitment === null) throw new Error('This position is not a private note. Refresh your positions and try again.');
    const keys = await noteKeys();
    const snap = await engine.sync(keys, keys.wallet);
    const note = snap.notes.find((n) => n.commitment === commitment);
    if (!note) throw new Error('This private position was not found in your notes. Refresh and try again.');
    const market = await marketFor(note.asset.toString());
    return privateCall((on) =>
      engine.redeem({ keys, wallet: keys.wallet, market, side: note.sub === 2 ? 'no' : 'yes', fee: 0n, snapshot: snap }, (e) => on({ step: e.step })),
    );
  }

  // ---- public resolution, fees, LP, turbo and parlays (venue features, not served yet)
  const venue: Record<string, string> = {
    add_liquidity: 'Adding liquidity',
    withdraw_lp_resolved: 'Withdrawing LP',
    claim_lp_refund: 'Claiming an LP refund',
    close_market: 'Closing a market',
    cancel_market: 'Cancelling a market',
    finalize_votes: 'Finalizing votes',
    confirm_resolution: 'Confirming a resolution',
    settle_market: 'Settling a market',
    vote_outcome: 'Voting on a market',
    dispute_resolution: 'Disputing a resolution',
    claim_voter_bond: 'Claiming a voter bond',
    claim_dispute_bond: 'Claiming a dispute bond',
    withdraw_creator_fees: 'Withdrawing creator fees',
    initiate_escalation: 'Escalating to the committee',
    committee_vote_resolve: 'Committee votes',
    finalize_committee_vote: 'Finalizing committee votes',
    governance_resolve: 'Governance resolution',
    buy_up_down: 'Turbo rounds',
    claim_winnings: 'Turbo claims',
  };
  for (const [prefix, what] of Object.entries(venue)) {
    if (fn === prefix || fn.startsWith(`${prefix}_`)) throw new VenueUnavailableError(what);
  }
  if (/^create_market/.test(fn)) throw new VenueUnavailableError('Creating a market');
  throw new Error(`${fn} (${call.program}) is not part of this Solana deployment.`);
}

/** Runs one call; resolves once it has executed. Errors carry wallet-cancel and program reasons. */
export async function executeAleoCall(call: AleoCall): Promise<ExecResult> {
  try {
    const r = await dispatch(call);
    txOutcome.set(r.transactionId, 'accepted');
    return r;
  } catch (err) {
    if (err instanceof Error && /cancel/i.test(err.message)) throw new Error('Transaction rejected by user');
    throw err;
  } finally {
    lastStep = null;
  }
}

export { deposit, leoNum };
