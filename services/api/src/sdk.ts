// The one place the service imports the shared SDK (packages/sdk, @veiled/sdk). Source imports by relative path:
// build.mjs keeps every npm package external, so their bare imports resolve from services/api/node_modules at
// runtime (one copy of @solana/web3.js); vitest.config.ts aliases web3.js to the same copy.
export * from '../../../packages/sdk/src/pmamm/index.js';
export type * from '../../../packages/sdk/src/api/types.js';
export { encodeExt, extDataHash, type ExtFields } from '../../../packages/sdk/src/ext.js';
export { origin } from '../../../packages/sdk/src/notes.js';
export { verifySpendProof, terminateProver, type VerificationKey } from '../../../packages/sdk/src/prover.js';
// §12 compressed proof: the program takes 128 B (A negated ‖ B ‖ C, compressed); verifySpendProof decompresses it.
export { proofFrom128, proofFrom256, proof128To256, proof256To128, proofTo128 } from '../../../packages/sdk/src/spend.js';
export { PUBLIC_SIGNALS } from '../../../packages/sdk/src/constants.js';
// Workstream B's event decoder: the one used by the indexer, wallets and tests.
export { IDL as VEILED_IDL, eventsFromTransaction, type VeiledEvent } from '../../../packages/sdk/src/program/index.js';
// The venue (NEAR-PORT §2.2): ids/PDAs, the FPMM math twin (the numbers the program computes), the IDL and the
// event decoder. One copy of each, shared with wallets.
export {
  assetIdFromHash, committeePda as venueCommitteePda, decidesAtSeconds, launchPda as venueLaunchPda, marketPda as venueMarketPda, metadataBytes, metadataHash,
  packCreateTimes, roundId, turboFeedPda, turboRoundPda, unpackCreateTimes, vaultPda as venueVaultPda, venueConfigPda, votePda as venueVotePda,
} from '../../../packages/sdk/src/venue/ids.js';
// Crowd-seeded launches (docs/solana/LAUNCH-DESIGN.md): the Launch decoder, the graduation gate and the graduation
// and exit twin of launch/math.rs.
export * as launchMath from '../../../packages/sdk/src/venue/launch.js';
export {
  decodeLaunch, isLaunchAccount, LAUNCH_ACCOUNT_BYTES, launchAccountDiscriminator, LaunchError, marketLaunchLpRate, type LaunchAccount,
} from '../../../packages/sdk/src/venue/launch.js';
// `propose_launch`, which the relayer signs and pays for POST /v1/venue/launches (the SDK's builder, from the IDL).
export { proposeLaunchIx } from '../../../packages/sdk/src/venue/instructions.js';
// Turbo's pari-mutuel twin (fee, stake, payout) for quotes.
export * as turboMath from '../../../packages/sdk/src/venue/turbo.js';
export * as venueMath from '../../../packages/sdk/src/venue/math.js';
export { FpmmError, type Reserves as VenueReserves } from '../../../packages/sdk/src/venue/math.js';
export {
  VENUE_IDL, decodeVenueEvent, parseVenueEvents, venueLookupTableAddresses,
  type VenueEvent, type KnownVenueEvent,
} from '../../../packages/sdk/src/program/index.js';
// Every venue event (markets, resolution, turbo): imported from the module, the program index lists the Stage 1 names.
export { VENUE_EVENT_NAMES, venueEventSubject } from '../../../packages/sdk/src/program/venue-events.js';
// Parlays (actions 14–15): the PDAs and ticket id of program/pda.ts, and the quote twin (packages/sdk/src/venue/parlay.ts).
export { parlayAssetId, parlayGlobalsPda, parlayTicketId, parlayTicketPda } from '../../../packages/sdk/src/program/pda.js';
export * as parlayMath from '../../../packages/sdk/src/venue/parlay.js';
export { ACTION as SDK_ACTION, KIND, VENUE_PROGRAM_ID as SDK_VENUE_PROGRAM_ID } from '../../../packages/sdk/src/constants.js';
// Evidence pots (actions 16–17, the judge's instructions): PDAs, decoders, the item id and the content hash, plus the
// payout twin of execute.rs `claim` (packages/sdk/src/venue/evidence.ts).
export {
  EVIDENCE_ITEM_BYTES, EVIDENCE_ITEM_LEGACY_BYTES, EVIDENCE_POT_BYTES, decodeEvidenceItem, decodeEvidencePot, evidenceAccountDiscriminator,
  evidenceAdvanceDue, evidenceAuthorBlind, evidenceClaimPayout, evidenceContentHash, evidenceItemAddress, evidenceItemId, evidenceItemPayout,
  evidencePotAddress, VERDICT, type EvidenceItem, type EvidencePot, checkDeclaration, evidenceDeclarationHash, type EvidenceDeclaration,
} from '../../../packages/sdk/src/venue/evidence.js';
// What one item may carry (note, links, attached files) and the files' checks: the API takes exactly what the SDK,
// the keeper and the app take.
export {
  EVIDENCE_LIMITS as SDK_EVIDENCE_LIMITS, EVIDENCE_FILE_NAME, EVIDENCE_FILE_TYPES, checkEvidenceFiles, evidenceFileManifest, evidenceFileType,
  type EvidenceFile,
} from '../../../packages/sdk/src/venue/evidence.js';
// Evidence handles (optional, the sender's choice): the naming rule and the two ed25519 checks.
export {
  HANDLE_NAME, RESERVED_HANDLES, verifyEvidenceAuthor, verifyHandle, type EvidenceAuthor, type HandleRegistration,
} from '../../../packages/sdk/src/venue/evidence-author.js';
// The accounts after transact's own for the parlay and evidence actions (EVIDENCE: `[EvidencePot (w), Market]`).
export { transactRemainingAccounts } from '../../../packages/sdk/src/program/instructions.js';
