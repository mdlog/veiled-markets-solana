// The program ids the pages pass around, and what each one stands for on Solana.
//
// NEAR-origin: src/lib/near/programs.ts (Aleo kept one market program per token; NEAR mapped them all onto one
// contract). On Solana there is one Veiled program and one collateral, USDC, so every market program is the Veiled
// program and every token question has the same answer. The names stay for the pages that ask them.
import { TOKEN } from './config';

/** The Turbo program id. Turbo rounds are a venue feature that this deployment does not serve yet. */
export const TURBO_PROGRAM = 'veiled_turbo';

export const isTurboProgram = (program: string) => program === TURBO_PROGRAM || /turbo/i.test(program);

/** Market program → the token its markets trade in. Every market trades the pool's USDC. */
export function marketProgramToken(_program: string): number | null {
  return TOKEN.USDCX;
}

/** A balance program → the token whose balance it holds. There is one: USDC. */
export function balanceProgramToken(_program: string): number | null {
  return TOKEN.USDCX;
}

/** The UI's token names as the on-chain slot (one slot on Solana). */
export const tokenOfType = (_t: 'NEAR' | 'USDCX' | 'USAD' | string | undefined): number => TOKEN.USDCX;
