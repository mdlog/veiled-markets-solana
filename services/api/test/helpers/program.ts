// Builds Anchor-encoded accounts, events and log lines with the program's IDL (B's solana/idl/veiled.json, else
// the provisional one), as the program would emit them.
import { BorshCoder, type Idl } from '@anchor-lang/core';
import { VeiledProgram } from '../../src/veiled/program.js';
import { PROGRAM_ID } from './fixtures.js';

export const program = VeiledProgram.load(PROGRAM_ID, undefined);
export const coder = new BorshCoder({ ...program.idl, address: PROGRAM_ID } as Idl);

/**
 * The program as it was before ARCHITECTURE §12: no `#[event_cpi]` accounts (every event is an `emit!` log line)
 * and no nf1/nf2 in Leaves/Withdrawn. Derived from B's IDL, for the indexer's fallback paths.
 */
function legacyIdl(idl: Idl): Idl {
  const c = structuredClone(idl) as any;
  for (const ix of c.instructions) {
    if (ix.accounts.some((a: any) => a.name === 'event_authority')) {
      ix.accounts = ix.accounts.filter((a: any) => a.name !== 'event_authority' && a.name !== 'program');
    }
  }
  for (const t of c.types ?? []) {
    if (t.name === 'Leaves' || t.name === 'Withdrawn') t.type.fields = t.type.fields.filter((f: any) => f.name !== 'nf1' && f.name !== 'nf2');
  }
  return c as Idl;
}
export const legacyProgram = new VeiledProgram(program.programId, legacyIdl(program.idl), 'file');
const legacyCoder = new BorshCoder({ ...legacyProgram.idl, address: PROGRAM_ID } as Idl);

/** `Program data:` payload of an Anchor `emit!` (also the tail of an `emit_cpi!` instruction). */
export function eventData(name: string, data: Record<string, unknown>, legacy = false): string {
  const p = legacy ? legacyProgram : program;
  const ev = (p.idl.events as unknown as { name: string; discriminator: number[] }[]).find((e) => e.name === name)!;
  const layout = ((legacy ? legacyCoder : coder).types as unknown as { encode(n: string, d: unknown): Buffer }).encode(name, data);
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
