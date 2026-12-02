// Market ids and Leo-style input literals.
//
// NEAR-origin: src/lib/near/ids.ts. On NEAR the UI spelled ids as Aleo fields ("12field") and the contract took plain
// u64 strings ("12"). On Solana a pm-AMM market is a base58 address and a venue market a plain decimal id, so there is
// no "field" suffix any more: the id functions keep their names and normalise without decorating.

/** A Solana public key in base58 (32 bytes: 32 to 44 characters). */
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** "12field" | "12" | 12 | 12n → "12"; a base58 address → itself. Throws on anything else. */
export function nearId(id: string | number | bigint): string {
  const s = String(id).trim().replace(/\.(private|public)$/, '').replace(/field$/, '');
  if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/, '');
  if (BASE58_ADDRESS.test(s)) return s;
  throw new Error(`Not a market id: ${String(id)}`);
}

/** The UI's spelling of a market id. Solana ids are already final ("933" or a base58 address). */
export function aleoId(id: string | number | bigint): string {
  return nearId(id);
}

/** A /market/<id> route param as the UI id: "933" stays "933", an address stays an address. */
export function routeMarketId(param: string): string {
  try {
    return aleoId(param);
  } catch {
    return param;
  }
}

/** Strips a Leo literal suffix and visibility: "5u128.private" → "5". */
export function leoValue(v: string): string {
  return String(v)
    .trim()
    .replace(/\.(private|public|constant)$/, '')
    .replace(/(u8|u16|u32|u64|u128|i8|i16|i32|i64|i128|field|group|scalar)$/, '');
}

export const leoBig = (v: string): bigint => BigInt(leoValue(v));
export const leoNum = (v: string): number => Number(leoValue(v));
