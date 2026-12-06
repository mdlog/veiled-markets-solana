// How many decimals a turbo price is shown with. A round settles on any move of the oracle's answer, so the price on
// screen has to move when the answer does: LINK trades near $7 and moves a tenth of a cent at a time, which two decimals
// hide (the price to beat and the current price read the same while the round is already UP or DOWN).

/** Symbols that always get three decimals. */
const THREE_DECIMALS = new Set(['LINK'])

/** Decimals for a symbol's price: 3 for LINK and for any price under $10, otherwise 2. */
export function turboPriceDecimals(symbol: string, price?: number | null): number {
  if (THREE_DECIMALS.has(symbol.toUpperCase())) return 3
  if (price != null && Number.isFinite(price) && Math.abs(price) > 0 && Math.abs(price) < 10) return 3
  return 2
}

/** "$7.364" or "$43,857.16": the price with its symbol's decimals, grouped. */
export function formatTurboPrice(symbol: string, price: number): string {
  const d = turboPriceDecimals(symbol, price)
  return `$${price.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`
}

/** The gap from the price to beat, unsigned, with the same decimals: "$0.003". */
export function formatTurboDelta(symbol: string, delta: number, price?: number | null): string {
  return `$${Math.abs(delta).toFixed(turboPriceDecimals(symbol, price))}`
}

/** The smallest gap worth a delta pill: half of the last decimal shown (0.005 at 2 decimals, 0.0005 at 3). */
export function turboDeltaFloor(symbol: string, price?: number | null): number {
  return 0.5 * 10 ** -turboPriceDecimals(symbol, price)
}
