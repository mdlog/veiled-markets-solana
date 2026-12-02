// The SDK's venue modules the app uses (instruction builders, the FPMM math twin and the venue ids).
//
// The app's typecheck reads @veiled/sdk through the declarations scripts/sdk-types.mjs emits, and that list does not
// carry the venue modules yet, so they are imported from the SDK sources here, once. Vite bundles the same sources
// either way (vite.config.ts aliases @veiled/sdk to packages/sdk/src).
export * as venueIx from '../../../../packages/sdk/src/venue/instructions.ts';
export * as venueMath from '../../../../packages/sdk/src/venue/math.ts';
export * as venueIds from '../../../../packages/sdk/src/venue/ids.ts';
