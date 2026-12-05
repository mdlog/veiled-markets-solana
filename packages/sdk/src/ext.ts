// extDataHash v2 (ARCHITECTURE §6): binds everything about the action that is not already a public input.
//   sha256("veiled-v2" || program_id(32) || cluster u8 || version u8(=2) || action u8 || side u8 ||
//          market(32, zero for WITHDRAW) || min_output u64 LE || fee u64 LE || fee_recipient_token_account(32) ||
//          recipient(32: the wallet for WITHDRAW, the metadata hash for MKT_CREATE, the outcomes for PARLAY_BUY, the
//          content hash for EVIDENCE_COMMIT, else zero) || valid_until i64 LE ||
//          u16 LE len || new_memo || u16 LE len || change_memo)
//   with the top 3 bits of byte 0 cleared, read big-endian (always < r).
import { sha256 } from '@noble/hashes/sha256';
import {
  type PublicKeyLike, bytesToBigInt, concatBytes, i64ToLeBytes, pubkeyBytes, u16ToLeBytes, u64ToLeBytes,
} from './bytes.js';
import { ACTION, EXT_DOMAIN, EXT_VERSION, MEMO_MAX_BYTES } from './constants.js';

export interface ExtFields {
  programId: PublicKeyLike;
  /** 1 devnet, 2 mainnet, 3 localnet. */
  cluster: number;
  /** ACTION.BUY | SELL | REDEEM | WITHDRAW. */
  action: number;
  /** 1 YES / 2 NO for BUY, SELL, REDEEM; 0 for WITHDRAW. */
  side: number;
  /** The pm-AMM market account; null (zero) for WITHDRAW. */
  market: PublicKeyLike | null;
  minOutput: bigint;
  fee: bigint;
  /** The relayer's USDC token account that receives `fee`. */
  feeRecipient: PublicKeyLike;
  /** The wallet paid by a WITHDRAW; null (zero) otherwise. */
  recipient: PublicKeyLike | null;
  /** Unix seconds; the program rejects the action after it. */
  validUntil: bigint;
  newMemo: Uint8Array;
  changeMemo: Uint8Array;
}

const ZERO32 = new Uint8Array(32);
const u8 = (x: number, what: string) => {
  if (!Number.isInteger(x) || x < 0 || x > 255) throw new RangeError(`${what} must be a u8`);
  return x;
};

/** The exact sha256 preimage. Throws on fields the program would reject (wrong market/recipient presence, memo size). */
export function encodeExt(f: ExtFields): Uint8Array {
  const withdraw = f.action === ACTION.WITHDRAW;
  // MKT_CREATE binds the new market's metadata hash in the recipient field (see packCreateTimes).
  const create = f.action === ACTION.MKT_CREATE;
  // PARLAY_BUY binds its outcomes in the recipient field: byte i = the outcome (1..4) of leg i, the rest zero, and
  // side = the leg count (2..4). The program derives the ticket PDA from them, the legs and nf1.
  const parlayBuy = f.action === ACTION.PARLAY_BUY;
  // EVIDENCE_COMMIT binds the item's content hash (sha256 of its canonical JSON) in the recipient field.
  const evidenceCommit = f.action === ACTION.EVIDENCE_COMMIT;
  const market = f.market === null ? ZERO32 : pubkeyBytes(f.market);
  const recipient = f.recipient === null ? ZERO32 : pubkeyBytes(f.recipient);
  if (withdraw && market.some((b) => b !== 0)) throw new Error('market must be zero for WITHDRAW');
  if (withdraw && recipient.every((b) => b === 0)) throw new Error('WITHDRAW needs a recipient');
  if (create && recipient.every((b) => b === 0)) throw new Error('MKT_CREATE needs the metadata hash as recipient');
  if (evidenceCommit && recipient.every((b) => b === 0)) throw new Error('EVIDENCE_COMMIT needs the content hash as recipient');
  if (parlayBuy) {
    const n = f.side;
    if (!Number.isInteger(n) || n < 2 || n > 4) throw new Error('PARLAY_BUY needs side = the leg count (2..4)');
    if (!recipient.every((b, i) => (i < n ? b >= 1 && b <= 4 : b === 0))) {
      throw new Error('PARLAY_BUY needs the outcomes (1..4) of its legs in recipient bytes 0..side, the rest zero');
    }
  }
  if (!withdraw && !create && !parlayBuy && !evidenceCommit && recipient.some((b) => b !== 0)) {
    throw new Error('recipient must be zero except for WITHDRAW, MKT_CREATE, PARLAY_BUY and EVIDENCE_COMMIT');
  }
  if (!withdraw && market.every((b) => b === 0)) throw new Error(`action ${f.action} needs a market`);
  for (const [name, m] of [['newMemo', f.newMemo], ['changeMemo', f.changeMemo]] as const) {
    if (m.length > MEMO_MAX_BYTES) throw new RangeError(`${name} longer than ${MEMO_MAX_BYTES} bytes`);
  }
  return concatBytes(
    new TextEncoder().encode(EXT_DOMAIN),
    pubkeyBytes(f.programId),
    new Uint8Array([u8(f.cluster, 'cluster'), EXT_VERSION, u8(f.action, 'action'), u8(f.side, 'side')]),
    market,
    u64ToLeBytes(f.minOutput),
    u64ToLeBytes(f.fee),
    pubkeyBytes(f.feeRecipient),
    recipient,
    i64ToLeBytes(f.validUntil),
    u16ToLeBytes(f.newMemo.length),
    f.newMemo,
    u16ToLeBytes(f.changeMemo.length),
    f.changeMemo,
  );
}

/** The circuit's extDataHash public input. */
export function extDataHash(f: ExtFields): bigint {
  const h = sha256(encodeExt(f));
  h[0] = (h[0] ?? 0) & 0x1f;
  return bytesToBigInt(h);
}
