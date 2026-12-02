// The small pieces parlay-helpers.ts needs that used to come from the Aleo wallet layer.
//
// NEAR-origin: WalletBalance (src/lib/wallet.ts) and the record scanner's ScannedRecord (src/lib/record-scanner.ts),
// both Aleo-only. On Solana the wallet balance is SOL plus mUSDC, and there are no wallet records to scan: parlays are
// a venue feature this deployment does not serve (FEATURES.parlays is false).

export interface WalletBalance {
  public: bigint;
  private: bigint;
  usdcxPublic: bigint;
  usdcxPrivate: bigint;
  usadPublic: bigint;
  usadPrivate: bigint;
}

/** One record a wallet returned, as the scanner described it. */
export interface ScannedRecord {
  plaintext: string;
  programId: string;
  type?: string;
  transactionId?: string;
  blockHeight?: number;
}

/** Find the wallet's records of a program: on Solana the notes come from the indexer (lib/solana/private.ts). */
export async function findRecords(_programId: string, _type?: string): Promise<ScannedRecord[]> {
  return [];
}

/** The wallet's vote locks: governance staking is an Aleo-only feature, so there are none. */
export async function findVoteLocks(_owner?: string): Promise<ScannedRecord[]> {
  return [];
}

/** The wallet's resolver stake receipts: resolver staking is an Aleo-only feature, so there are none. */
export async function findResolverStakeReceipt(_owner?: string): Promise<ScannedRecord | null> {
  return null;
}
