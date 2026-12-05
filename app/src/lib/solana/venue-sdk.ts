// The SDK's venue modules the app uses (instruction builders, the FPMM math twin, the venue ids, turbo and parlays).
//
// The app's typecheck reads @veiled/sdk through the declarations scripts/sdk-types.mjs emits, and that list does not
// carry the venue modules yet, so they are imported from the SDK sources here, once. Vite bundles the same sources
// either way (vite.config.ts aliases @veiled/sdk to packages/sdk/src).
export * as venueIx from '../../../../packages/sdk/src/venue/instructions.ts';
export * as venueMath from '../../../../packages/sdk/src/venue/math.ts';
export * as venueIds from '../../../../packages/sdk/src/venue/ids.ts';
// Turbo (actions 12–13) and parlay (14–15) math: the program's twins, for the demo venue and the payout previews.
export * as venueTurbo from '../../../../packages/sdk/src/venue/turbo.ts';
export * as venueParlay from '../../../../packages/sdk/src/venue/parlay.ts';
// Opening a new market at a forecast: the buys that move a fresh FPMM to it (no program change).
export * as venueOpening from '../../../../packages/sdk/src/venue/opening.ts';
// Crowd-seeded launches (LAUNCH-DESIGN §7, the minimal cut): the Launch account, the opening odds and the graduation twin.
export * as venueLaunch from '../../../../packages/sdk/src/venue/launch.ts';
