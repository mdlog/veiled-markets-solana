// Conversions between the HTTP shapes (api/types.ts) and the SDK's in-memory shapes (wallet.ts), so every client
// encodes a relay body and reads the tree the same way.
import { type PublicKeyLike, base58Encode, bytesToHex, hexToBytes, pubkeyBytes } from '../bytes.js';
import type { TransactArgs, TreeLeaf as WalletLeaf } from '../wallet.js';
import type { RelayRequest, TreeLeaf } from './types.js';

/**
 * POST /v1/relay body for a proven action: `args` = wallet.withProof(plan, proof128), `nf1`/`nf2` = plan.nf1/nf2,
 * `market` for BUY/SELL/REDEEM and the venue actions, `legs` for PARLAY_BUY (`plan.parlay.remaining.slice(1)`, the
 * leg markets in slip order), `evidenceMarketId` for EVIDENCE_COMMIT / EVIDENCE_CLAIM (`plan.evidence.marketId`, with
 * `market` = `plan.evidence.item`). Bytes are hex, u64 decimal strings, the recipient base58.
 */
export function toRelayRequest(
  args: TransactArgs,
  nf1: Uint8Array,
  nf2: Uint8Array,
  market?: PublicKeyLike | null,
  legs?: readonly PublicKeyLike[] | null,
  evidenceMarketId?: bigint | null,
): RelayRequest {
  return {
    nf1: bytesToHex(nf1),
    nf2: bytesToHex(nf2),
    ...(market ? { market: base58Encode(pubkeyBytes(market)) } : {}),
    ...(legs ? { legs: legs.map((l) => base58Encode(pubkeyBytes(l))) } : {}),
    ...(evidenceMarketId !== undefined && evidenceMarketId !== null ? { evidence_market_id: evidenceMarketId.toString() } : {}),
    args: {
      proof: bytesToHex(args.proof),
      root: bytesToHex(args.root),
      // §12 F-02: the tree the proof's root (and both inputs) belong to.
      tree_id: args.treeId,
      change_commitment: bytesToHex(args.changeCommitment),
      out_amount: args.outAmount.toString(),
      action: args.action,
      side: args.side,
      min_output: args.minOutput.toString(),
      fee: args.fee.toString(),
      mint_owner_blind: bytesToHex(args.mintOwnerBlind),
      reveal_origin: args.revealOrigin,
      origin_out: bytesToHex(args.originOut),
      valid_until: args.validUntil.toString(),
      recipient: base58Encode(args.recipient),
      new_memo: bytesToHex(args.newMemo),
      change_memo: bytesToHex(args.changeMemo),
    },
  };
}

/**
 * GET /v1/tree leaves as wallet.scanNotes / IncrementalTree.fromLeaves take them. `t` is the leaf's block time in unix
 * seconds, null when the API gave none (an older API, or a transaction the RPC gave no time for).
 */
export function toWalletLeaves(leaves: readonly TreeLeaf[]): WalletLeaf[] {
  return leaves.map((l) => ({
    tree: l.tree ?? 0,
    index: l.index,
    commitment: BigInt('0x' + (l.commitment || '0')),
    memo: l.memo ? hexToBytes(l.memo) : new Uint8Array(0),
    mintedAmount: l.minted_amount === null ? null : BigInt(l.minted_amount),
    t: leafTime(l),
  }));
}

/** A /v1/tree leaf's block time in unix seconds, or null when unknown (absent, null, or not a positive number). */
export function leafTime(l: Pick<TreeLeaf, 'block_time'>): number | null {
  const t = l.block_time;
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : null;
}
