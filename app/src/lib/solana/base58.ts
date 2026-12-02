/** Minimal base58 (Bitcoin alphabet), enough for Solana addresses and signatures. */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const INDEX: Record<string, number> = Object.fromEntries([...ALPHABET].map((c, i) => [c, i]))

export function encodeBase58(bytes: Uint8Array): string {
  let x = 0n
  for (const b of bytes) x = (x << 8n) | BigInt(b)
  let out = ''
  while (x > 0n) {
    out = ALPHABET[Number(x % 58n)] + out
    x /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    out = '1' + out
  }
  return out
}

export function decodeBase58(s: string): Uint8Array {
  let x = 0n
  for (const c of s) {
    const v = INDEX[c]
    if (v === undefined) throw new Error(`Not a base58 character: ${c}`)
    x = x * 58n + BigInt(v)
  }
  const bytes: number[] = []
  while (x > 0n) {
    bytes.unshift(Number(x & 0xffn))
    x >>= 8n
  }
  for (const c of s) {
    if (c !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

/** A Solana address is 32 bytes in base58 (32 to 44 characters). */
export function isAddress(s: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false
  try {
    return decodeBase58(s).length === 32
  } catch {
    return false
  }
}
