// The Market Info card's Creator row. A venue market is created privately (design D-4): a private MKT_CREATE from the
// pool that the relayer signs, and the Market account stores no creator. Such a market shows "Private", not "...".

/** The tooltip on "Private". */
export const PRIVATE_CREATOR_NOTE =
  'Created privately from the pool: the relayer signed the transaction, and no creator wallet is stored on chain.';

export type CreatorDisplay = { kind: 'wallet'; address: string; short: string } | { kind: 'private' };

/** A wallet (shortened when long) when the market names one, otherwise private. */
export function creatorDisplay(creator: string | null | undefined): CreatorDisplay {
  const address = (creator ?? '').trim();
  if (!address) return { kind: 'private' };
  return { kind: 'wallet', address, short: address.length > 24 ? `${address.slice(0, 8)}...${address.slice(-4)}` : address };
}
