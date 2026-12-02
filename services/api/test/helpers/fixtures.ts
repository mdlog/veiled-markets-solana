// Loads circuits/fixtures/v2.json (workstream A's committed v2 fixtures: real proofs against a known tree).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
export const VK_PATH = `${REPO}circuits/build/verification_key.json`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Fixture = any;
export const fx: Fixture = JSON.parse(readFileSync(`${REPO}circuits/fixtures/v2.json`, 'utf8'));
export const PROGRAM_ID = fx.placeholders.programId.base58 as string;
export const FIX_MARKET = fx.placeholders.market.base58 as string;
export const FIX_FEE_RECIPIENT = fx.placeholders.feeRecipientTokenAccount.base58 as string;
