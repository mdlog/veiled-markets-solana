// The Veiled program's client from the SDK (instruction builders, PDAs, the IDL, Config decoding), loaded once.
//
// NEAR-origin: src/lib/near/programs.ts named the Aleo programs the UI talked to. On Solana there is one program,
// and this module is the one place that loads its client.
export type { ProgramModule } from './deposit-tx';
export { loadProgram } from './deposit-tx';
