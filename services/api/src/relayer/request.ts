// Parses POST /v1/relay bodies into typed values. Shape checks only; every semantic check is in relayer.ts.
import { PublicKey } from '@solana/web3.js';
import { decodeBytes, decodeInt, decodePubkey, decodeU64, InputError } from '../util/bytes.js';

/** Memo ciphertext limit (§3): iv(12) || ct || tag(16), at most 96 bytes. */
export const MAX_MEMO = 96;

export interface RelayInput {
  nf1: Uint8Array;
  nf2: Uint8Array;
  market: PublicKey | null;
  args: {
    proof: Uint8Array;
    root: Uint8Array;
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

export function parseRelayBody(body: unknown): RelayInput {
  if (!body || typeof body !== 'object') throw new InputError('body', 'must be a JSON object');
  const b = body as Record<string, unknown>;
  const a = b.args as Record<string, unknown> | undefined;
  if (!a || typeof a !== 'object') throw new InputError('args', 'is required');
  const f32 = (name: string, v: unknown) => decodeBytes(name, v, { size: 32 });
  return {
    nf1: f32('nf1', b.nf1),
    nf2: f32('nf2', b.nf2),
    market: b.market === undefined || b.market === null || b.market === '' ? null : decodePubkey('market', b.market),
    args: {
      proof: decodeBytes('args.proof', a.proof, { size: 256 }),
      root: f32('args.root', a.root),
      changeCommitment: f32('args.change_commitment', a.change_commitment),
      outAmount: decodeU64('args.out_amount', a.out_amount),
      action: decodeInt('args.action', a.action, 1, 4),
      side: decodeInt('args.side', a.side, 0, 2),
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
