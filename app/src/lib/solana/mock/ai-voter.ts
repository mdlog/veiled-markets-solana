// The demo AI resolver (?source=mock): its voting key and the receipt of the vote it cast on the seeded, resolved Fed
// market. Shared by the demo venue (the seeded vote) and the demo pots (mock/evidence.ts, the votes it casts live).
// On devnet the key is VITE_AI_VOTER and services/keeper casts the votes; the demo uses the same key when it is set.
import { sha256 } from '@noble/hashes/sha256';
import { AI_VOTER } from '../config';
import { seededAddress } from './fixtures';

export const MOCK_AI_VOTER = AI_VOTER || seededAddress(5301);

/** Where a vote's evidence string points: the API's vote receipts (GET /v1/ai/receipts/:hash). */
export const AI_RECEIPT_BASE = 'https://veiled.mdloglabs.org/v1/ai/receipts/';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
/** A receipt's hash: sha256 of its JSON, as the API keys receipts. */
export const receiptHash = (r: unknown): string => hex(sha256(new TextEncoder().encode(JSON.stringify(r))));

/** The AI's vote receipt on the seeded Fed market (outcome 2, No). */
export const FED_AI_RECEIPT = {
  v: 1,
  kind: 'vote',
  question: 'Will the Fed cut rates at its December 2026 meeting?',
  outcome: 2,
  outcome_label: 'No',
  confidence: 0.97,
  sources: ['https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', 'https://www.federalreserve.gov/newsevents/pressreleases.htm'],
  evidence_read: [0, 1, 2],
  reasoning: 'The FOMC statement of 9 December 2026 keeps the target range unchanged. Both evidence items pointed the same way.',
  model: 'demo',
};
export const FED_AI_RECEIPT_HASH = receiptHash(FED_AI_RECEIPT);
