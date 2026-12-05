// Every error the user sees: what happened in plain words, and the next step.
//
// NEAR-origin: web/src/data/types.ts (DataError) and web/src/lib/errors.ts (explainError), plus this app's own
// VenueUnavailableError for features the Solana venue does not serve yet (NEAR-PORT §4.1 step 3).

export type DataErrorCode =
  | 'rate-limited'
  | 'network'
  | 'not-found'
  | 'screening-refused'
  | 'deposits-paused'
  | 'cap-exceeded'
  | 'market-expired'
  | 'market-delisted'
  | 'slippage'
  | 'stale-root'
  | 'relayer-down'
  | 'relayer-refused'
  | 'market-not-registered'
  | 'insufficient-balance'
  | 'note-fragmented'
  | 'fee-too-high'
  | 'buy-too-large'
  | 'market-unlisted'
  | 'proof-failed'
  | 'wallet-declined'
  | 'wallet-missing-feature'
  | 'wallet-no-usdc'
  | 'wallet-low-usdc'
  | 'wallet-no-sol'
  | 'deposit-refused'
  | 'venue-unavailable'
  | 'breaks-standards'
  | 'standards-unavailable'
  | 'unknown';

export class DataError extends Error {
  readonly code: DataErrorCode;
  readonly detail?: string;
  constructor(code: DataErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'DataError';
    this.code = code;
    this.detail = detail;
  }
}

/**
 * A feature the NEAR app had that this Solana deployment does not serve yet (NEAR-PORT §4.1 step 3): the call sites
 * stay typed and wired, and this is thrown instead of any fake or NEAR data.
 */
export class VenueUnavailableError extends DataError {
  constructor(what: string, detail?: string) {
    super(
      'venue-unavailable',
      `${what} is not available on this Solana deployment yet.`,
      detail ?? 'It is part of the venue release (NEAR-PORT workstream W7). Nothing was signed or sent.',
    );
    this.name = 'VenueUnavailableError';
  }
}

export interface Explained {
  code: DataErrorCode;
  title: string;
  next: string;
  detail?: string;
}

const NEXT: Record<DataErrorCode, { title: string; next: string }> = {
  'rate-limited': { title: 'The public RPC is rate limiting us.', next: 'Wait a few seconds and retry.' },
  network: { title: 'Could not reach the network.', next: 'Check your connection and retry.' },
  'not-found': { title: 'Not found.', next: 'Check the address, or go back to Markets.' },
  'screening-refused': {
    title: 'Screening refused this wallet.',
    next: 'Veiled screens every deposit and withdrawal. This wallet cannot use the pool.',
  },
  'deposits-paused': {
    title: 'Deposits are paused.',
    next: 'Trades and withdrawals still work. Check the Trust page for status.',
  },
  'cap-exceeded': { title: 'Above the deposit cap.', next: 'Deposit a smaller amount.' },
  'market-expired': { title: 'This market has stopped trading.', next: 'Pick a live market.' },
  'market-delisted': { title: 'This market is not tradable through Veiled.', next: 'Pick another market.' },
  slippage: {
    title: 'The price moved past your limit.',
    next: 'Your notes were not spent. Widen the slippage or try a smaller amount.',
  },
  'stale-root': { title: 'The pool moved on while your proof was built.', next: 'Try again; nothing was spent.' },
  'relayer-down': {
    title: 'The relayer is not answering.',
    next: 'Nothing was spent. Try again in a minute; your notes stay yours.',
  },
  'relayer-refused': { title: 'The relayer refused this transaction.', next: 'Refresh your balance and try again.' },
  'market-not-registered': {
    title: 'This market is not registered with Veiled yet.',
    next: 'Nothing was spent. Try again: the relayer registers it first, and your wallet signs nothing.',
  },
  'insufficient-balance': { title: 'Not enough private balance.', next: 'Deposit more or enter a smaller amount.' },
  'note-fragmented': { title: 'Your balance is split over many notes.', next: 'Use a smaller amount first.' },
  'fee-too-high': {
    title: "The relayer fee is above the program's fee cap.",
    next: 'Nothing was spent. Reload and try again.',
  },
  'buy-too-large': {
    title: 'This buy is larger than a private buy can be in this market.',
    next: "Enter a smaller amount: a private buy is capped at a share of the market's liquidity.",
  },
  'market-unlisted': {
    title: 'This market is not yet open for private buys.',
    next: 'You can still sell or redeem shares you already hold.',
  },
  'proof-failed': { title: 'Could not build the proof.', next: 'Nothing was sent. Reload and try again.' },
  'wallet-declined': { title: 'The wallet declined.', next: 'Approve the request in your wallet to continue.' },
  'wallet-missing-feature': { title: 'This wallet cannot do this.', next: 'Use Phantom, Solflare, Backpack or MetaMask.' },
  'wallet-no-usdc': { title: 'Your wallet holds no USDC.', next: 'Add USDC to this wallet first. Nothing was signed.' },
  'wallet-low-usdc': { title: 'Your wallet holds less USDC than this deposit.', next: 'Deposit a smaller amount. Nothing was signed.' },
  'wallet-no-sol': { title: 'Your wallet needs a little SOL for the network fee.', next: 'About 0.002 SOL is enough. Nothing was signed.' },
  'deposit-refused': { title: 'The program would refuse this deposit.', next: 'Nothing was signed.' },
  'venue-unavailable': {
    title: 'This feature is not on Solana yet.',
    next: 'The NEAR app had it; this deployment does not serve it yet. Nothing was signed or sent.',
  },
  'breaks-standards': {
    title: 'This market breaks the market standards.',
    next: 'Nothing was created and nothing was spent. Read the market standards, then change the market.',
  },
  'standards-unavailable': {
    title: 'The market standards check is unavailable right now.',
    next: 'Nothing was spent. Try again in a minute.',
  },
  unknown: { title: 'Something went wrong.', next: 'Try again. If it keeps failing, reload the page.' },
};

export function explainError(e: unknown): Explained {
  if (e instanceof DataError) {
    const base = NEXT[e.code];
    // A DataError message is already written for people; the table supplies the fallback next step.
    const out: Explained = { code: e.code, title: e.message || base.title, next: base.next };
    if (e.detail) {
      // A detail that reads as a sentence is the next step; anything else is technical detail.
      if (/^[A-Z].*\.$/.test(e.detail) && e.detail.length < 160) out.next = e.detail;
      else out.detail = e.detail;
    }
    return out;
  }
  const msg = e instanceof Error ? e.message : String(e);
  return { code: 'unknown', ...NEXT.unknown, detail: msg };
}
