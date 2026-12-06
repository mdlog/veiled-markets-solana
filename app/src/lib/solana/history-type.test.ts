// Portfolio's history types: each action under its chip (deposits and withdrawals are Cash; opening a market is
// Liquidity, as its founder LP note is on Positions), the flags winning over the action where they disagree (a launch
// goes through the turbo actions but is a launch), the counts and the filtered list, the ?type= value the tabs share
// (Cash is History's own: Positions reads it as All), and the same types read from a real scan of the notes.
import { describe, expect, it } from 'vitest';
import type { HistoryEntry, HistoryKind } from './engine';
import {
  countHistoryTypes, filterHistory, HISTORY_TYPES, historyType, readHistoryType, selectedHistoryFilter, withTypeParam, type HistoryFacts,
  type HistoryType,
} from './history-type';
import { countPositionTypes, POSITION_TYPES, readPositionType, selectedFilter } from './position-type';

/** Every action, with no flag: its type by the action alone. `satisfies` keeps the table exhaustive. */
const BY_KIND = {
  deposit: 'cash', withdraw: 'cash',
  buy: 'markets', sell: 'markets', redeem: 'markets', refund: 'markets',
  lp_add: 'liquidity', lp_withdraw: 'liquidity', create: 'liquidity',
  turbo_bet: 'turbo', turbo_claim: 'turbo',
  parlay_buy: 'parlays', parlay_claim: 'parlays',
  evidence_commit: 'evidence', evidence_claim: 'evidence', evidence_advance: 'evidence',
} as const satisfies Record<HistoryKind, HistoryType>;

const KINDS = Object.keys(BY_KIND) as HistoryKind[];

describe('historyType by action', () => {
  it('every action has a type, with no flag set', () => {
    for (const kind of KINDS) expect([kind, historyType({ kind })]).toEqual([kind, BY_KIND[kind]]);
  });

  it('deposits and withdrawals are cash', () => {
    expect(historyType({ kind: 'deposit' })).toBe('cash');
    expect(historyType({ kind: 'withdraw' })).toBe('cash');
  });

  it('pm-AMM trades (no venue flag) are markets: buy, sell, redeem', () => {
    for (const kind of ['buy', 'sell', 'redeem'] as const) expect(historyType({ kind })).toBe('markets');
  });

  it('venue trades on outcome shares are markets: buy, sell, redeem, refund', () => {
    for (const kind of ['buy', 'sell', 'redeem', 'refund'] as const) {
      for (const outcome of [1, 2, 3, 4]) expect(historyType({ kind, venue: true, outcome })).toBe('markets');
    }
  });

  it('liquidity: adding, withdrawing, and opening a market (the creator liquidity)', () => {
    expect(historyType({ kind: 'lp_add', venue: true })).toBe('liquidity');
    expect(historyType({ kind: 'lp_withdraw', venue: true })).toBe('liquidity');
    expect(historyType({ kind: 'create', venue: true })).toBe('liquidity');
  });

  it('turbo bets and claims are turbo', () => {
    expect(historyType({ kind: 'turbo_bet', turbo: true, outcome: 1 })).toBe('turbo');
    expect(historyType({ kind: 'turbo_claim', turbo: true, outcome: 2 })).toBe('turbo');
  });

  it('evidence: a commit, a claim and an advance', () => {
    for (const kind of ['evidence_commit', 'evidence_claim', 'evidence_advance'] as const) expect(historyType({ kind, evidence: true })).toBe('evidence');
  });

  it('parlays: a ticket bought and claimed', () => {
    for (const kind of ['parlay_buy', 'parlay_claim'] as const) expect(historyType({ kind, parlay: true })).toBe('parlays');
  });
});

describe('historyType: the flags win over the action', () => {
  it('a launch pledge, withdrawal and exit (turbo actions) are launches, never turbo', () => {
    expect(historyType({ kind: 'turbo_bet', launch: 'pledge', outcome: 1 })).toBe('launches');
    expect(historyType({ kind: 'turbo_claim', launch: 'withdraw', outcome: 2 })).toBe('launches');
    expect(historyType({ kind: 'turbo_claim', launch: 'exit', outcome: 1 })).toBe('launches');
    // Even with the turbo flag beside it.
    expect(historyType({ kind: 'turbo_bet', launch: 'pledge', turbo: true })).toBe('launches');
  });

  it('every launch action is a launch, whatever the action', () => {
    for (const launch of ['pledge', 'withdraw', 'exit'] as const) {
      for (const kind of KINDS) expect(historyType({ kind, launch })).toBe('launches');
    }
  });

  it('the turbo, evidence and parlay flags each name their type, whatever the action', () => {
    for (const kind of KINDS) {
      expect(historyType({ kind, turbo: true })).toBe('turbo');
      expect(historyType({ kind, evidence: true })).toBe('evidence');
      expect(historyType({ kind, parlay: true })).toBe('parlays');
    }
  });

  it('a venue entry is never cash: its outcome shares are markets, its LP units liquidity', () => {
    expect(historyType({ kind: 'deposit', venue: true, outcome: 1 })).toBe('markets');
    expect(historyType({ kind: 'withdraw', venue: true })).toBe('liquidity');
    expect(historyType({ kind: 'turbo_claim', venue: true, outcome: 3 })).toBe('markets');
    expect(historyType({ kind: 'evidence_claim', venue: true })).toBe('liquidity');
  });

  it('a venue entry keeps its action where they agree: LP actions are liquidity, trades markets', () => {
    expect(historyType({ kind: 'lp_withdraw', venue: true, outcome: 1 })).toBe('liquidity');
    expect(historyType({ kind: 'refund', venue: true })).toBe('markets');
  });

  it('a false or missing flag is no flag', () => {
    expect(historyType({ kind: 'turbo_bet', turbo: false, parlay: false, evidence: false, venue: false })).toBe('turbo');
    expect(historyType({ kind: 'deposit', turbo: false })).toBe('cash');
  });

  it('the types, in the filter order: Cash, then the position types', () => {
    expect(HISTORY_TYPES).toEqual(['cash', 'markets', 'liquidity', 'turbo', 'launches', 'evidence', 'parlays']);
    expect(HISTORY_TYPES.slice(1)).toEqual(POSITION_TYPES);
  });
});

const entry = (o: Partial<HistoryEntry> & Pick<HistoryEntry, 'kind'>): HistoryEntry => ({ id: `0:${o.leafIndex ?? 0}`, t: 0, usdc: 1n, shares: 0n, leafIndex: 0, tree: 0, ...o });

/** One of each, newest first as the scan sorts them. */
const MIXED: HistoryEntry[] = [
  entry({ kind: 'parlay_claim', parlay: true, leafIndex: 30 }),
  entry({ kind: 'evidence_advance', evidence: true, leafIndex: 28 }),
  entry({ kind: 'turbo_claim', launch: 'exit', leafIndex: 26 }),
  entry({ kind: 'turbo_bet', launch: 'pledge', leafIndex: 24 }),
  entry({ kind: 'turbo_claim', turbo: true, leafIndex: 22 }),
  entry({ kind: 'turbo_bet', turbo: true, leafIndex: 20 }),
  entry({ kind: 'create', venue: true, leafIndex: 18 }),
  entry({ kind: 'lp_add', venue: true, leafIndex: 16 }),
  entry({ kind: 'refund', venue: true, outcome: 2, leafIndex: 14 }),
  entry({ kind: 'buy', venue: true, outcome: 1, leafIndex: 12 }),
  entry({ kind: 'sell', side: 'yes', marketId: '11', leafIndex: 10 }),
  entry({ kind: 'withdraw', leafIndex: 8 }),
  entry({ kind: 'deposit', leafIndex: 6 }),
  entry({ kind: 'deposit', leafIndex: 4 }),
];

describe('countHistoryTypes', () => {
  it('counts each type and the total', () => {
    expect(countHistoryTypes(MIXED)).toEqual({ all: 14, cash: 3, markets: 3, liquidity: 2, turbo: 2, launches: 2, evidence: 1, parlays: 1 });
  });

  it('zero everywhere for no entries', () => {
    expect(countHistoryTypes([])).toEqual({ all: 0, cash: 0, markets: 0, liquidity: 0, turbo: 0, launches: 0, evidence: 0, parlays: 0 });
  });

  it('the types add up to the total: every entry is in exactly one', () => {
    const facts: HistoryFacts[] = [];
    for (const kind of KINDS) {
      for (const flags of [{}, { venue: true }, { venue: true, outcome: 1 }, { turbo: true }, { launch: 'pledge' as const }, { parlay: true }, { evidence: true }]) facts.push({ kind, ...flags });
    }
    const counts = countHistoryTypes(facts);
    expect(HISTORY_TYPES.reduce((s, t) => s + counts[t], 0)).toBe(counts.all);
    expect(counts.all).toBe(facts.length);
  });
});

describe('filterHistory', () => {
  it('All is the list itself', () => {
    expect(filterHistory(MIXED, 'all')).toBe(MIXED);
  });

  it('a type keeps its entries only, in their order', () => {
    expect(filterHistory(MIXED, 'cash').map((e) => e.leafIndex)).toEqual([8, 6, 4]);
    expect(filterHistory(MIXED, 'markets').map((e) => e.kind)).toEqual(['refund', 'buy', 'sell']);
    expect(filterHistory(MIXED, 'liquidity').map((e) => e.kind)).toEqual(['create', 'lp_add']);
    expect(filterHistory(MIXED, 'turbo').map((e) => e.leafIndex)).toEqual([22, 20]);
    expect(filterHistory(MIXED, 'launches').map((e) => e.launch)).toEqual(['exit', 'pledge']);
    expect(filterHistory(MIXED, 'evidence').map((e) => e.kind)).toEqual(['evidence_advance']);
    expect(filterHistory(MIXED, 'parlays').map((e) => e.kind)).toEqual(['parlay_claim']);
  });

  it('a type with no entries filters to nothing (the page shows All instead)', () => {
    expect(filterHistory([entry({ kind: 'deposit' })], 'parlays')).toEqual([]);
  });
});

describe('the ?type= value, shared by the tabs', () => {
  const history = countHistoryTypes([entry({ kind: 'deposit' }), entry({ kind: 'turbo_bet', turbo: true }), entry({ kind: 'evidence_commit', evidence: true })]);
  const positions = countPositionTypes([{ kind: 7 }, { kind: 5 }]); // an evidence stake and a parlay ticket

  it('History reads cash and every position type, and nothing else', () => {
    for (const t of HISTORY_TYPES) expect(readHistoryType(t)).toBe(t);
    for (const raw of [null, undefined, '', 'all', 'Cash', 'cash ', 'deposit', 'lp', 'bogus']) expect(readHistoryType(raw)).toBeNull();
  });

  it('History selects its type while it has an entry of it, else All', () => {
    expect(selectedHistoryFilter('cash', history)).toBe('cash');
    expect(selectedHistoryFilter('turbo', history)).toBe('turbo');
    expect(selectedHistoryFilter('parlays', history)).toBe('all');
    expect(selectedHistoryFilter('bogus', history)).toBe('all');
    expect(selectedHistoryFilter(null, history)).toBe('all');
    expect(selectedHistoryFilter('cash', countHistoryTypes([]))).toBe('all');
  });

  it('Positions reads cash as All, quietly: it is no type of position', () => {
    expect(readPositionType('cash')).toBeNull();
    expect(selectedFilter('cash', positions)).toBe('all');
  });

  it('one value, each tab its own list: a type stays picked where the list has it, else All', () => {
    // Evidence: in both lists.
    expect(selectedHistoryFilter('evidence', history)).toBe('evidence');
    expect(selectedFilter('evidence', positions)).toBe('evidence');
    // Turbo: in the history only. Parlays: held, but no entry in this history.
    expect(selectedFilter('turbo', positions)).toBe('all');
    expect(selectedHistoryFilter('parlays', history)).toBe('all');
    expect(selectedFilter('parlays', positions)).toBe('parlays');
  });

  it('a chip writes the value, keeping the other parameters; All removes it', () => {
    expect(withTypeParam('', 'cash')).toBe('?type=cash');
    expect(withTypeParam('?type=evidence', 'turbo')).toBe('?type=turbo');
    expect(withTypeParam('?type=cash', 'all')).toBe('');
    expect(withTypeParam('?ref=x&type=cash', 'all')).toBe('?ref=x');
    expect(withTypeParam('?ref=x', 'launches')).toBe('?ref=x&type=launches');
    expect(withTypeParam('', 'all')).toBe('');
  });
});

// ------------------------------------------------------------------ the types of a real scan

import { deriveKeys, origin, commitment as noteCommitment, nullifier as noteNullifier, ownerBlindFor } from '@veiled/sdk/notes';
import { prepareDeposit } from '@veiled/sdk/wallet';
import { encryptMemo } from '@veiled/sdk/memo';
import { randomField } from '@veiled/sdk/bytes';
import { KIND, USDC_ASSET } from '@veiled/sdk/constants';
import { scanNotes } from './engine';
import { launchAddresses } from './launch-notes';
import type { ApiTreeLeaf } from './api';
import type { NoteKeys } from './private';
import { toHex } from './hex';

describe('the types of the entries a scan finds', () => {
  const wallet = '7i4wuhmGJJDh6Ew2tvMAv9JhxrzRws4sfLsqTjngeWnS';
  const keys: NoteKeys = { ...deriveKeys(new Uint8Array(64).fill(7)), origin: origin(wallet), wallet, keyId: 'test' };
  const hex64 = (x: bigint) => x.toString(16).padStart(64, '0');
  type Note = { kind: number; asset: bigint; amount: bigint; sub?: number };

  /** A deposit's two leaves as GET /v1/tree returns them: the note, then the empty right leaf. */
  const depositLeaves = (amount: bigint, index: number): ApiTreeLeaf[] => {
    const plan = prepareDeposit(keys, amount);
    const base = { tree: 0, mintedAmount: 0, action: 0, market: null, side: 0, slot: 1, t: 1_700_000_000 + index };
    return [
      { ...base, index, commitment: hex64(plan.commitment), memo: toHex(plan.memo) },
      { ...base, index: index + 1, commitment: '0'.repeat(64), memo: '' },
    ];
  };
  /** One leaf pair of a private action: the change note left, the minted note right. */
  const actionPair = (index: number, action: number, market: string | null, spent: bigint[], change: Note, minted: Note) => {
    const cb = randomField();
    const mb = randomField();
    const cc = noteCommitment({ ...change, sub: change.sub ?? 0, ownerBlind: ownerBlindFor(keys.pk, cb, keys.origin) });
    const mc = noteCommitment({ ...minted, sub: minted.sub ?? 0, ownerBlind: ownerBlindFor(keys.pk, mb, keys.origin) });
    const base = { tree: 0, action, market, side: 0, slot: 2, t: 1_700_000_000 + index };
    return {
      minted: mc,
      leaves: [
        { ...base, index, commitment: hex64(cc), memo: toHex(encryptMemo(keys.memoKey, { ...change, sub: change.sub ?? 0, blinding: cb })), mintedAmount: 0, nullifiers: spent.map(hex64) },
        { ...base, index: index + 1, commitment: hex64(mc), memo: toHex(encryptMemo(keys.memoKey, { ...minted, sub: minted.sub ?? 0, amount: 0n, blinding: mb })), mintedAmount: Number(minted.amount) },
      ] as ApiTreeLeaf[],
    };
  };
  const usdc = (amount: bigint): Note => ({ kind: KIND.USDC, asset: USDC_ASSET, amount });

  it('a deposit, a launch pledge and its exit, a turbo bet, an evidence stake, a parlay, a venue buy and a market opened', () => {
    const ID = 4_009_151_831_334_233_383n;
    const { launch, market } = launchAddresses(ID);
    const ROUND = 'Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS';
    const deposit = depositLeaves(100_000_000n, 0);
    const d = noteNullifier(keys.sk, scanNotes(keys, deposit, new Set()).notes[0]!.commitment);
    // Each action spends the change of the one before.
    const pledge = actionPair(2, 12, launch, [d], usdc(90_000_000n), { kind: KIND.TURBO, asset: ID, amount: 10_000_000n, sub: 2 });
    const scan1 = scanNotes(keys, [...deposit, ...pledge.leaves], new Set());
    const c1 = noteNullifier(keys.sk, scan1.notes.find((n) => n.index === 2)!.commitment);
    const p1 = noteNullifier(keys.sk, pledge.minted);
    const exit = actionPair(4, 13, market, [p1], { kind: KIND.TURBO, asset: ID, amount: 0n, sub: 2 }, usdc(9_950_000n));
    const bet = actionPair(6, 12, ROUND, [c1], usdc(80_000_000n), { kind: KIND.TURBO, asset: 42n, amount: 9_950_000n, sub: 1 });
    const leaves1 = [...deposit, ...pledge.leaves, ...exit.leaves, ...bet.leaves];
    const c2 = noteNullifier(keys.sk, scanNotes(keys, leaves1, new Set()).notes.find((n) => n.index === 6)!.commitment);
    const evidence = actionPair(8, 16, ROUND, [c2], usdc(75_000_000n), { kind: KIND.EVIDENCE, asset: 77n, amount: 5_000_000n });
    const leaves2 = [...leaves1, ...evidence.leaves];
    const c3 = noteNullifier(keys.sk, scanNotes(keys, leaves2, new Set()).notes.find((n) => n.index === 8)!.commitment);
    const parlay = actionPair(10, 14, ROUND, [c3], usdc(70_000_000n), { kind: KIND.PARLAY, asset: 9n, amount: 20_000_000n });
    const leaves3 = [...leaves2, ...parlay.leaves];
    const c4 = noteNullifier(keys.sk, scanNotes(keys, leaves3, new Set()).notes.find((n) => n.index === 10)!.commitment);
    const buy = actionPair(12, 5, market, [c4], usdc(60_000_000n), { kind: KIND.VENUE_SHARES, asset: 555n, amount: 12_000_000n, sub: 1 });
    const leaves4 = [...leaves3, ...buy.leaves];
    const c5 = noteNullifier(keys.sk, scanNotes(keys, leaves4, new Set()).notes.find((n) => n.index === 12)!.commitment);
    const create = actionPair(14, 11, market, [c5], usdc(50_000_000n), { kind: KIND.LP, asset: 556n, amount: 10_000_000n, sub: 1 });
    const snap = scanNotes(keys, [...leaves4, ...create.leaves], new Set([d, c1, c2, c3, c4, c5, p1].map(hex64)));

    const got = snap.history.map((e) => [e.kind, e.launch ?? null, historyType(e)]);
    expect(got).toEqual([
      ['create', null, 'liquidity'],
      ['buy', null, 'markets'],
      ['parlay_buy', null, 'parlays'],
      ['evidence_commit', null, 'evidence'],
      ['turbo_bet', null, 'turbo'],
      ['turbo_claim', 'exit', 'launches'],
      ['turbo_bet', 'pledge', 'launches'],
      ['deposit', null, 'cash'],
    ]);
    expect(countHistoryTypes(snap.history)).toEqual({ all: 8, cash: 1, markets: 1, liquidity: 1, turbo: 1, launches: 2, evidence: 1, parlays: 1 });
    // The same notes on Positions: the founder LP is liquidity there too.
    expect(snap.positions.find((p) => p.kind === KIND.LP)).toMatchObject({ outcome: 1 });
  });
});
