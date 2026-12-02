// The venue's public instructions: votes, disputes, finalising, claims and the committee. As on NEAR (account calls),
// they are signed by the user's own wallet and are public: anyone can see which wallet voted, disputed or claimed,
// and the bonds move from and to that wallet's USDC account. Private positions are not involved.
//
// NEAR-origin: the account calls of src/lib/near/executor.ts (vote_outcome, dispute_resolution, finalize_votes,
// confirm_resolution, settle_market, claim_voter_bond, claim_dispute_bond, initiate_escalation,
// committee_vote_resolve, finalize_committee_vote). The instructions come from the SDK's builders
// (packages/sdk/src/venue/instructions.ts), which derive every account from the program's own seeds.
// In demo mode they run on the demo venue (mock/venue.ts) and say so.
import { PublicKey, Transaction, type TransactionInstruction } from '@solana/web3.js';
import { VENUE_IDL } from '@veiled/sdk/program/venue-idl';
import { encodeBase58 } from './base58';
import { RPC_URL, USDC_MINT } from './config';
import { confirmSignature, latestBlockhash, rpc, usdcName } from './deposit-tx';
import { DataError } from './errors';
import { isMockData } from './mode';
import { invalidateViews } from './rpc';
import { invalidateReads } from './chain';
import { mockVenuePublic, type MockPublicInstruction } from './mock/venue';
import { readVenueCommittee, readVenueMarket, readVenueRules, invalidateVenue } from './venue';
import { venueIx } from './venue-sdk';
import { sendWalletTransaction, walletStore } from './wallet-store';

export type VenuePublicCall = MockPublicInstruction;
export type VenuePublicStep = 'sign' | 'confirm';

export interface VenuePublicResult {
  signature: string;
  signer: string;
  simulated: boolean;
  /** Demo mode: what the instruction paid the wallet (claims) or took from it (bonds), micro-USDC. */
  paid?: bigint;
  taken?: bigint;
}

/** What each instruction is called in the step UI and in errors. */
export const VENUE_PUBLIC_LABEL: Record<VenuePublicCall['name'], string> = {
  vote_outcome: 'vote',
  dispute_resolution: 'dispute',
  finalize_votes: 'vote count',
  confirm_resolution: 'confirmation',
  settle_market: 'settlement',
  initiate_escalation: 'escalation',
  claim_voter_bond: 'bond claim',
  claim_dispute_bond: 'dispute bond claim',
  close_market: 'close',
  cancel_market: 'cancellation',
  committee_vote_resolve: 'committee vote',
  finalize_committee_vote: 'committee count',
  close_committee_vote: 'committee vote close',
};

/** The instruction for one call, signed by `wallet` (every account derived by the SDK from the program's seeds). */
export async function venueInstruction(market: string, wallet: string, call: VenuePublicCall): Promise<TransactionInstruction> {
  const rules = await readVenueRules().catch(() => null);
  const usdcMint = rules?.usdcMint ?? USDC_MINT;
  const base = { market };
  switch (call.name) {
    case 'vote_outcome':
      return venueIx.voteOutcome({ ...base, voter: wallet, outcome: call.outcome, evidence: call.evidence, usdcMint });
    case 'dispute_resolution':
      return venueIx.disputeResolution({ ...base, disputer: wallet, outcome: call.outcome, usdcMint });
    case 'finalize_votes':
      return venueIx.finalizeVotes({ ...base, caller: wallet });
    case 'confirm_resolution':
      return venueIx.confirmResolution({ ...base, caller: wallet });
    case 'settle_market':
      return venueIx.settleMarket({ ...base, caller: wallet });
    case 'initiate_escalation':
      return venueIx.initiateEscalation({ ...base, caller: wallet });
    case 'claim_voter_bond':
      return venueIx.claimVoterBond({ ...base, voter: wallet, usdcMint });
    case 'claim_dispute_bond':
      return venueIx.claimDisputeBond({ ...base, disputer: wallet, usdcMint });
    case 'close_market':
      return venueIx.closeMarket({ ...base, signer: wallet });
    case 'cancel_market':
      return venueIx.cancelMarket({ ...base, signer: wallet });
    case 'committee_vote_resolve':
      return venueIx.committeeVoteResolve({ ...base, member: wallet, outcome: call.outcome });
    case 'finalize_committee_vote': {
      const committee = await readVenueCommittee();
      if (!committee) throw new DataError('not-found', 'The venue has no resolution committee yet.');
      return venueIx.finalizeCommitteeVote({ ...base, caller: wallet, members: committee.members });
    }
    case 'close_committee_vote':
      return venueIx.closeCommitteeVote({ ...base, member: wallet });
  }
}

interface Simulation {
  err: unknown;
  logs: string[] | null;
}

const VENUE_ERRORS = (VENUE_IDL as unknown as { errors?: { code: number; name: string; msg?: string }[] }).errors ?? [];

/** A failed simulation of a venue instruction, in words (null when it passed). */
export function explainVenueSimulation(sim: Simulation, what: string): DataError | null {
  if (!sim.err) return null;
  const logs = (sim.logs ?? []).join('\n');
  if (sim.err === 'InsufficientFundsForFee' || sim.err === 'AccountNotFound' || /insufficient lamports/i.test(logs)) {
    return new DataError('wallet-no-sol', 'Your wallet needs a little devnet SOL for the network fee and the account rent.', 'About 0.003 SOL is enough. Nothing was signed.');
  }
  if (/insufficient funds/i.test(logs)) {
    return new DataError('wallet-low-usdc', `Your wallet does not hold enough ${usdcName('devnet')} for the bond.`, 'Bonds come from your public wallet, not your private balance. Nothing was signed.');
  }
  const ie = (sim.err as { InstructionError?: [number, unknown] }).InstructionError;
  const custom = ie && typeof ie[1] === 'object' && ie[1] !== null ? (ie[1] as { Custom?: number }).Custom : undefined;
  if (custom !== undefined) {
    const known = VENUE_ERRORS.find((e) => e.code === custom);
    if (known) return new DataError('relayer-refused', `The venue would refuse this ${what}: ${known.msg ?? known.name}.`, `${known.name}. Nothing was signed.`);
    if (custom === 3012 || custom === 3007) {
      return new DataError('wallet-no-usdc', `Your wallet has no ${usdcName('devnet')} account for the bond.`, 'Get test USDC into this wallet first. Nothing was signed.');
    }
  }
  return new DataError('unknown', `This ${what} would fail on chain, so nothing was signed.`, JSON.stringify(sim.err));
}

const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/**
 * Runs one public venue instruction: built from the SDK, simulated, signed by the connected wallet, confirmed.
 * `market` is the venue market's decimal id or PDA. `admin` is the demo admin's hand (demo controls only).
 */
export async function runVenuePublic(market: string, call: VenuePublicCall, on: (s: VenuePublicStep) => void = () => undefined, opts: { admin?: boolean } = {}): Promise<VenuePublicResult> {
  const wallet = walletStore.get().publicKey;
  if (!wallet) throw new DataError('wallet-declined', 'Connect a Solana wallet first.', 'Voting, disputing and claiming bonds are signed by your wallet.');
  const what = VENUE_PUBLIC_LABEL[call.name];
  const detail = await readVenueMarket(market);
  if (!detail) throw new DataError('not-found', 'No venue market with that id on this cluster.');
  if (isMockData()) {
    on('sign');
    await new Promise((r) => setTimeout(r, 400));
    const r = mockVenuePublic(detail.market, wallet, call, opts);
    on('confirm');
    invalidateVenue();
    invalidateReads();
    return { signature: encodeBase58(crypto.getRandomValues(new Uint8Array(64))), signer: wallet, simulated: true, paid: r.paid, taken: r.taken };
  }
  const ix = await venueInstruction(detail.market, wallet, call);
  const tx = new Transaction({ feePayer: new PublicKey(wallet), recentBlockhash: await latestBlockhash(RPC_URL) }).add(ix);
  const sim = await rpc<{ value: Simulation }>({ url: RPC_URL, retries: 2 }, 'simulateTransaction', [
    toBase64(new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))),
    { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' },
  ]);
  const refused = explainVenueSimulation(sim.value, what);
  if (refused) throw refused;
  on('sign');
  const signature = await sendWalletTransaction(tx, what);
  on('confirm');
  await confirmSignature(RPC_URL, signature);
  invalidateVenue();
  invalidateViews('venue-acct');
  invalidateReads();
  return { signature, signer: wallet, simulated: false };
}
