// Parlay events in the indexer's generic venue log: a ticket's legs (a nested struct with u64 fields) are stored as
// plain JSON, bigints as decimal strings, and the event's subject is the ticket.
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { venueEventJson, venueRows } from '../src/indexer/parse.js';
import type { VenueEvent } from '../src/sdk.js';

const key = (i: number) => new PublicKey(Buffer.alloc(32, i));

describe('parlay events in the generic venue log', () => {
  const placed = {
    name: 'ParlayPlaced', ticket: key(1), ticketId: new Uint8Array(32).fill(9), assetId: 7n,
    legs: [{ marketId: 2n ** 63n, outcome: 1, oddsBps: 25_000n }, { marketId: 3n, outcome: 0, oddsBps: 18_000n }],
    stake: 1_000_000n, payout: 4_500_000n, combinedOddsBps: 45_000n, feeBps: 200, pool: 50_000_000n, exposure: 4_500_000n,
  } as unknown as VenueEvent;

  it('stores the legs as JSON with decimal strings', () => {
    const json = venueEventJson(placed);
    expect(json.legs).toEqual([
      { marketId: '9223372036854775808', outcome: 1, oddsBps: '25000' },
      { marketId: '3', outcome: 0, oddsBps: '18000' },
    ]);
    expect(json.ticket).toBe(key(1).toBase58());
    // Top-level u64s stay bigint (the repository writes them as strings); nested ones are already strings.
    expect(json.stake).toBe(1_000_000n);
    expect(() => JSON.stringify(json.legs)).not.toThrow();
  });

  it('keys the event to its ticket and adds no typed rows', () => {
    const rows = venueRows([placed]);
    expect(rows.events).toEqual([{ name: 'ParlayPlaced', known: true, market: key(1).toBase58(), data: venueEventJson(placed) }]);
    expect(rows.markets).toEqual([]);
    expect(rows.trades).toEqual([]);
  });
});
