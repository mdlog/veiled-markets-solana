// The demo relayer's checks on a POST /v1/relay body (?source=mock), as services/api relayer/venue.ts makes them, so a
// body the real relayer would refuse is refused in the demo too:
//  - `legs` only on PARLAY_BUY ('unexpected_legs': the relayer takes a claim's legs from its ticket, and derives an
//    evidence action's [EvidencePot, Market] from `evidence_market_id`);
//  - `evidence_market_id` required on EVIDENCE_COMMIT / EVIDENCE_CLAIM and refused on every other action;
//  - the item as `market`; for a commit, the PDA of evidenceItemId(evidence_market_id, nf1).
import { ACTION } from '@veiled/sdk/constants';
import type { RelayRequest } from '@veiled/sdk/api/types';
import { evidenceItemAddress, evidenceItemId } from '@veiled/sdk/venue/evidence';
import { DataError } from '../errors';

const refuse = (code: string, message: string): never => {
  throw new DataError('relayer-refused', 'The relayer refused this transaction.', `${code}: ${message}. Nothing was spent.`);
};

const hexBytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));

export function checkRelayBody(body: RelayRequest): void {
  const act = body.args.action;
  const evidence = act === ACTION.EVIDENCE_COMMIT || act === ACTION.EVIDENCE_CLAIM;
  if (body.legs && act !== ACTION.PARLAY_BUY) refuse('unexpected_legs', 'only PARLAY_BUY carries legs');
  if (body.evidence_market_id !== undefined && !evidence) {
    refuse('unexpected_evidence_market_id', 'only EVIDENCE_COMMIT and EVIDENCE_CLAIM carry evidence_market_id');
  }
  if (!evidence) return;
  if (body.evidence_market_id === undefined || !/^\d+$/.test(body.evidence_market_id)) {
    refuse('evidence_market_id_required', 'evidence_market_id (the venue market id of the pot, a decimal string) is required');
  }
  if (!body.market) refuse('market_required', 'market (the EvidenceItem account) is required');
  if (act === ACTION.EVIDENCE_COMMIT) {
    const item = evidenceItemAddress(evidenceItemId(BigInt(body.evidence_market_id!), hexBytes(body.nf1))).toBase58();
    if (body.market !== item) refuse('evidence_item_mismatch', 'market must be the EvidenceItem PDA of evidence_market_id and nf1');
  }
}
