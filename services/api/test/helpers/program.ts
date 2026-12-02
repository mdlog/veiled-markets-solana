// Builds Anchor-encoded accounts, events and log lines with the program's IDL, as the program would emit them.
// The IDL is the program's own generated file (solana/idl/veiled.json, what the fixtures are proven for); the
// service ships the SDK's copy of it, and program.test.ts checks the two are the same.
import { BorshCoder, type Idl } from '@anchor-lang/core';
import { VeiledProgram } from '../../src/veiled/program.js';
import { PROGRAM_ID, REPO } from './fixtures.js';

export const IDL_PATH = `${REPO}solana/idl/veiled.json`;
export const program = VeiledProgram.load(PROGRAM_ID, IDL_PATH);
export const coder = new BorshCoder({ ...program.idl, address: PROGRAM_ID } as Idl);

/** `Program data:` payload of an Anchor `emit!` (also the tail of an `emit_cpi!` instruction). */
export function eventData(name: string, data: Record<string, unknown>): string {
  const ev = (program.idl.events as unknown as { name: string; discriminator: number[] }[]).find((e) => e.name === name)!;
  const layout = (coder.types as unknown as { encode(n: string, d: unknown): Buffer }).encode(name, data);
  return Buffer.concat([Buffer.from(ev.discriminator), layout]).toString('base64');
}

export async function accountData(name: string, data: Record<string, unknown>): Promise<Buffer> {
  return coder.accounts.encode(name, data);
}

/** A successful transaction's logs: our program invoked at depth 1, pm-AMM CPI'd at depth 2. */
export function txLogs(payloads: string[], opts: { forgedByCpi?: string[] } = {}): string[] {
  const PM = 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y';
  return [
    'Program ComputeBudget111111111111111111111111111111 invoke [1]',
    'Program ComputeBudget111111111111111111111111111111 success',
    `Program ${PROGRAM_ID} invoke [1]`,
    'Program log: Instruction: Transact',
    `Program ${PM} invoke [2]`,
    'Program log: Instruction: Swap',
    ...(opts.forgedByCpi ?? []).map((p) => `Program data: ${p}`),
    `Program ${PM} consumed 473918 of 1000000 compute units`,
    `Program ${PM} success`,
    ...payloads.map((p) => `Program data: ${p}`),
    `Program ${PROGRAM_ID} consumed 636941 of 1000000 compute units`,
    `Program ${PROGRAM_ID} success`,
  ];
}
