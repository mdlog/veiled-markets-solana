// toRelayRequest: the POST /v1/relay body every client sends. Evidence pots (16–17) name the venue market of the pot
// in `evidence_market_id` (a decimal string): the relayer cannot derive it from the item address.
import { describe, expect, it } from 'vitest';
import { leafTime, toRelayRequest, toWalletLeaves } from '../src/api/convert.js';
import type { ActionName, RelayRequest, TreeLeaf } from '../src/api/types.js';
import { ACTION } from '../src/constants.js';
import { evidenceItemAddress } from '../src/venue/evidence.js';
import type { TransactArgs } from '../src/wallet.js';

const zero = (n: number) => new Uint8Array(n);
function args(action: number): TransactArgs {
  return {
    proof: zero(128), root: zero(32), treeId: 0, changeCommitment: zero(32), outAmount: 5_350_000n, action, side: 0, minOutput: 0n,
    fee: 350_000n, mintOwnerBlind: zero(32), revealOrigin: 0, originOut: zero(32), validUntil: 1_800_000_000n, recipient: zero(32),
    newMemo: zero(0), changeMemo: zero(0),
  } as TransactArgs;
}

describe('toRelayRequest', () => {
  const nf1 = new Uint8Array(32).fill(1);
  const nf2 = new Uint8Array(32).fill(2);
  const item = evidenceItemAddress(4_698_460_035_404_779_765n);

  it('names the pot’s venue market for an evidence action, as a decimal string, and no legs', () => {
    const body: RelayRequest = toRelayRequest(args(ACTION.EVIDENCE_COMMIT), nf1, nf2, item, null, 6_900_538_206_191_021_275n);
    expect(body.evidence_market_id).toBe('6900538206191021275');
    expect(body.market).toBe(item.toBase58());
    expect(body).not.toHaveProperty('legs');
    expect(body.args.action).toBe(16);
  });

  it('leaves the field out for every other action', () => {
    expect(toRelayRequest(args(ACTION.MKT_BUY), nf1, nf2, item)).not.toHaveProperty('evidence_market_id');
    expect(toRelayRequest(args(ACTION.MKT_BUY), nf1, nf2, item, null, null)).not.toHaveProperty('evidence_market_id');
  });

  it('quotes the evidence actions by name', () => {
    const names: ActionName[] = ['evidence_commit', 'evidence_claim'];
    expect(names).toHaveLength(2);
  });
});

describe('toWalletLeaves', () => {
  const leaf = (o: Partial<TreeLeaf> = {}): TreeLeaf => ({
    tree: 1, index: 4, commitment: 'ab'.repeat(32), memo: '0102', minted_amount: '42', action: 1, market: null, side: 1, slot: 9,
    signature: 'Sig1', finalized: true, ...o,
  });

  it('gives each leaf its block time as `t`, in unix seconds as the API serves it', () => {
    const [w] = toWalletLeaves([leaf({ block_time: 1_796_256_391 })]);
    expect(w).toMatchObject({ tree: 1, index: 4, commitment: BigInt('0x' + 'ab'.repeat(32)), mintedAmount: 42n, t: 1_796_256_391 });
    expect(Array.from(w!.memo)).toEqual([1, 2]);
  });

  it('t is null when the time is unknown: null, absent (an older API), or not a positive number', () => {
    const { block_time: _drop, ...older } = leaf();
    const out = toWalletLeaves([leaf({ block_time: null }), older as TreeLeaf, leaf({ block_time: 0 }), leaf({ block_time: Number.NaN })]);
    expect(out.map((w) => w.t)).toEqual([null, null, null, null]);
    expect(leafTime({ block_time: 1_700_000_000 })).toBe(1_700_000_000);
    expect(leafTime({})).toBeNull();
  });
});
