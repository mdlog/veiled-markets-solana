// Explorer links for a transaction must open Solana Explorer on this cluster, not a bare or another chain's page.
//
// NEAR-origin: the same test checked NearBlocks' /txns/<hash> page.
import { describe, expect, it } from 'vitest';
import { getTransactionUrl as registryTxUrl } from './solana/market-registry-client';
import { txUrl } from './solana/config';

const SIGNATURE = '5h7XKMQn3MfY9UqXvb2KE5tqv7yT4cX4mWEZqvDaKcJnGxqBqTNbQG8uVwvRJxH4ZgN1Ywb6cfYUQtqPsjb4HtPr';

describe('transaction explorer links', () => {
  it('every helper links a transaction to Solana Explorer on devnet', () => {
    for (const url of [registryTxUrl(SIGNATURE), txUrl(SIGNATURE)]) {
      expect(url).toBe(`https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`);
    }
  });
});
