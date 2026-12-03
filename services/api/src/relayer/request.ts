// Parses POST /v1/relay bodies into typed values. Shape checks only; every semantic check is in relayer.ts (and
// relayer/venue.ts for the venue actions 5–17).
import { PublicKey } from '@solana/web3.js';
import { decodeBytes, decodeInt, decodePubkey, decodeU64, InputError } from '../util/bytes.js';

/** Memo ciphertext limit (§3): iv(12) || ct || tag(16), at most 96 bytes. */
export const MAX_MEMO = 96;

export interface RelayInput {
  nf1: Uint8Array;
  nf2: Uint8Array;
  market: PublicKey | null;
  /**
   * PARLAY_BUY only: the leg Market accounts in slip order (2–4), passed as the remaining accounts after
   * ParlayGlobals. The outcomes are `args.recipient` bytes 0..n, the leg count `args.side`; the proof binds both, and
   * the ticket (`market`) must be the PDA of the legs' ids, the outcomes and nf1.
   */
  legs: PublicKey[] | null;
  /**
   * EVIDENCE_COMMIT / EVIDENCE_CLAIM only (16–17): the venue market id of the item's pot (decimal string in the body,
   * `evidence_market_id`). Its EvidencePot (writable) and Market follow `transact`'s accounts; for a commit the item
   * (`market`) must be the PDA of `evidenceItemId(evidence_market_id, nf1)`.
   */
  evidenceMarketId: bigint | null;
  args: {
    proof: Uint8Array;
    root: Uint8Array;
    /** §12 F-02: the tree `root` belongs to (u32; 0 when omitted). */
    treeId: number;
    changeCommitment: Uint8Array;
    outAmount: bigint;
    action: number;
    side: number;
    minOutput: bigint;
    fee: bigint;
    mintOwnerBlind: Uint8Array;
    revealOrigin: number;
    originOut: Uint8Array;
    validUntil: bigint;
    recipient: PublicKey;
    newMemo: Uint8Array;
    changeMemo: Uint8Array;
  };
}

/**
 * `proofBytes`: the program's proof length (from its IDL): 128 for the compressed proof (A negated ‖ B ‖ C as
 * compressed points), 256 for the uncompressed one of earlier builds.
 */
export function parseRelayBody(body: unknown, opts: { proofBytes?: number } = {}): RelayInput {
  if (!body || typeof body !== 'object') throw new InputError('body', 'must be a JSON object');
  const b = body as Record<string, unknown>;
  const a = b.args as Record<string, unknown> | undefined;
  if (!a || typeof a !== 'object') throw new InputError('args', 'is required');
  const f32 = (name: string, v: unknown) => decodeBytes(name, v, { size: 32 });
  return {
    nf1: f32('nf1', b.nf1),
    nf2: f32('nf2', b.nf2),
    market: b.market === undefined || b.market === null || b.market === '' ? null : decodePubkey('market', b.market),
    legs: parseLegs(b.legs),
    evidenceMarketId: parseMarketIdField('evidence_market_id', b.evidence_market_id),
    args: {
      proof: decodeBytes('args.proof', a.proof, { size: opts.proofBytes ?? 128 }),
      root: f32('args.root', a.root),
      treeId: a.tree_id === undefined || a.tree_id === null ? 0 : decodeInt('args.tree_id', a.tree_id, 0, 0xffff_ffff),
      changeCommitment: f32('args.change_commitment', a.change_commitment),
      outAmount: decodeU64('args.out_amount', a.out_amount),
      // 1–4 pm-AMM and withdraw; 5–17 the venue (NEAR-PORT §2.2, 16–17 evidence pots). Side: an outcome 1..4, n =
      // 2..4 for MKT_CREATE and PARLAY_BUY, or 0.
      action: decodeInt('args.action', a.action, 1, 17),
      side: decodeInt('args.side', a.side, 0, 4),
      minOutput: decodeU64('args.min_output', a.min_output),
      fee: decodeU64('args.fee', a.fee),
      mintOwnerBlind: f32('args.mint_owner_blind', a.mint_owner_blind),
      revealOrigin: decodeInt('args.reveal_origin', a.reveal_origin, 0, 1),
      originOut: f32('args.origin_out', a.origin_out),
      validUntil: BigInt(decodeInt('args.valid_until', a.valid_until, 0, Number.MAX_SAFE_INTEGER)),
      recipient: a.recipient === undefined ? PublicKey.default : decodePubkey('args.recipient', a.recipient),
      newMemo: decodeBytes('args.new_memo', a.new_memo ?? '', { max: MAX_MEMO }),
      changeMemo: decodeBytes('args.change_memo', a.change_memo ?? '', { max: MAX_MEMO }),
    },
  };
}

/** `legs`: absent, or a list of at most 4 base58 keys (PARLAY_BUY's leg markets; the count is checked with `side`). */
function parseLegs(v: unknown): PublicKey[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length > 4) throw new InputError('legs', 'must be a list of at most 4 venue market addresses');
  return v.map((k, i) => decodePubkey(`legs[${i}]`, k));
}

/** A venue market id: absent, or a decimal u63 string (the venue's ids are the low 63 bits of a hash). */
function parseMarketIdField(name: string, v: unknown): bigint | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{1,19}$/.test(v)) throw new InputError(name, 'must be a decimal venue market id (a string)');
  const id = BigInt(v);
  if (id > (1n << 63n) - 1n) throw new InputError(name, 'is at most 2^63 − 1');
  return id;
}
