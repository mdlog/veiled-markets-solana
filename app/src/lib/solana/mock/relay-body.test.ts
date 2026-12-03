// The demo relayer's body checks (mock/relay-body.ts) mirror services/api relayer/venue.ts, so a body the real relayer
// would refuse fails in the mock e2e too: `legs` only on PARLAY_BUY, `evidence_market_id` only (and always) on 16–17,
// and a commit's `market` the PDA of evidenceItemId(evidence_market_id, nf1).
import { describe, expect, it } from 'vitest';
import { evidenceItemAddress, evidenceItemId } from '@veiled/sdk/venue/evidence';
import type { RelayRequest } from '@veiled/sdk/api/types';
import { checkRelayBody } from './relay-body';

const MARKET = 6_900_538_206_191_021_275n;
const nf1 = '01'.repeat(32);
const item = evidenceItemAddress(evidenceItemId(MARKET, Uint8Array.from({ length: 32 }, () => 1))).toBase58();
const body = (action: number, over: Partial<RelayRequest> = {}): RelayRequest =>
  ({ nf1, nf2: '02'.repeat(32), args: { action } as RelayRequest['args'], market: item, ...over }) as RelayRequest;
const refusal = (f: () => void) => {
  try {
    f();
  } catch (e) {
    return (e as { detail?: string }).detail ?? String(e);
  }
  return null;
};

describe('checkRelayBody', () => {
  it('takes an evidence commit and claim that name the item and the venue market, with no legs', () => {
    expect(refusal(() => checkRelayBody(body(16, { evidence_market_id: MARKET.toString() })))).toBeNull();
    expect(refusal(() => checkRelayBody(body(17, { evidence_market_id: MARKET.toString() })))).toBeNull();
  });

  it('refuses legs on any action but PARLAY_BUY', () => {
    const legs = ['Pot1111', 'Market111'];
    expect(refusal(() => checkRelayBody(body(16, { evidence_market_id: MARKET.toString(), legs })))).toMatch(/unexpected_legs/);
    expect(refusal(() => checkRelayBody(body(17, { evidence_market_id: MARKET.toString(), legs })))).toMatch(/unexpected_legs/);
    expect(refusal(() => checkRelayBody(body(15, { legs })))).toMatch(/unexpected_legs/);
    expect(refusal(() => checkRelayBody(body(14, { market: undefined, legs })))).toBeNull();
  });

  it('wants evidence_market_id on 16–17 and nowhere else', () => {
    expect(refusal(() => checkRelayBody(body(16)))).toMatch(/evidence_market_id_required/);
    expect(refusal(() => checkRelayBody(body(17)))).toMatch(/evidence_market_id_required/);
    expect(refusal(() => checkRelayBody(body(5, { evidence_market_id: MARKET.toString() })))).toMatch(/unexpected_evidence_market_id/);
  });

  it('wants the item as the market: for a commit, the PDA of the market id and nf1', () => {
    expect(refusal(() => checkRelayBody(body(16, { evidence_market_id: MARKET.toString(), market: undefined })))).toMatch(/market_required/);
    expect(refusal(() => checkRelayBody(body(17, { evidence_market_id: MARKET.toString(), market: undefined })))).toMatch(/market_required/);
    expect(refusal(() => checkRelayBody(body(16, { evidence_market_id: (MARKET + 1n).toString() })))).toMatch(/evidence_item_mismatch/);
  });
});
