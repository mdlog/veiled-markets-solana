// veiled_venue's public instructions (resolution, committee, evidence pots, launches): discriminators, account order and flags from the IDL,
// argument bytes, and every PDA re-derived from the program's own seeds (read from constants.rs when the program
// sources sit next to the SDK, as in this repository) and from the IDL's `pda` declarations.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { VENUE_PROGRAM_ID } from '../src/constants.js';
import { VENUE_IDL } from '../src/program/venue-idl.js';
import { u64ToLeBytes } from '../src/bytes.js';
import * as venue from '../src/venue/index.js';
import {
  MAX_EVIDENCE_BYTES, VENUE_PUBLIC_INSTRUCTIONS, cancelMarket, claimDisputeBond, claimVoterBond, closeCommitteeVote,
  closeMarket, committeeVoteResolve, confirmResolution, disputeResolution, finalizeCommitteeVote, finalizeVotes,
  initiateEscalation, marketAddress, settleMarket, venueAccountMetas, venueDiscriminator, voteOutcome,
  openEvidencePotIx, refreshForecastIx, judgeEvidenceIx, closeEvidencePotIx, sweepEvidencePotIx, setCreationFeeIx,
  MAX_CREATION_FEE, proposeLaunchIx, graduateLaunchIx, cancelLaunchIx, type VenuePublicInstruction,
} from '../src/venue/instructions.js';

const program = new PublicKey(VENUE_PROGRAM_ID);
const enc = (s: string) => new TextEncoder().encode(s);
const find = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, program)[0];
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const SYSTEM = new PublicKey('11111111111111111111111111111111');
const MUSDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const ata = (owner: PublicKey) => PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN.toBytes(), MUSDC.toBytes()], ATA)[0];

// The program's seeds, as constants.rs declares them (b"…" literals), when the sources are present.
const CONSTANTS_RS = fileURLToPath(new URL('../../../solana/programs/veiled_venue/src/constants.rs', import.meta.url));
function programSeeds(): Record<string, string> {
  const src = readFileSync(CONSTANTS_RS, 'utf8');
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/pub const (\w+)_SEED: &\[u8\] = b"([^"]*)";/g)) out[m[1] as string] = m[2] as string;
  return out;
}
const SEEDS = existsSync(CONSTANTS_RS)
  ? programSeeds()
  : { CONFIG: 'venue', VAULT: 'vault', MARKET: 'market', VOTE: 'vote', CVOTE: 'cvote', COMMITTEE: 'committee' };

// The seeds the IDL declares for an instruction's account: const bytes decoded as text, account paths as names.
interface IdlSeed { kind: string; value?: number[]; path?: string }
interface IdlIxJson { name: string; discriminator: number[]; accounts: { name: string; writable?: boolean; signer?: boolean; address?: string; pda?: { seeds: IdlSeed[] } }[]; args: unknown[] }
const IDL_IXS = VENUE_IDL.instructions as unknown as IdlIxJson[];
const idlIx = (name: string) => IDL_IXS.find((i) => i.name === name) as IdlIxJson;
const idlSeeds = (ixName: string, account: string) =>
  (idlIx(ixName).accounts.find((a) => a.name === account)?.pda?.seeds ?? []).map((s) =>
    s.kind === 'const' ? `"${Buffer.from(s.value ?? []).toString('utf8')}"` : (s.path ?? '?'),
  );

const id = 4_009_151_831_334_233_383n;
const market = find([enc(SEEDS.MARKET as string), u64ToLeBytes(id)]);
const voter = Keypair.generate().publicKey;
const member = Keypair.generate().publicKey;
const config = find([enc(SEEDS.CONFIG as string)]);
const vault = find([enc(SEEDS.VAULT as string)]);
const committee = find([enc(SEEDS.COMMITTEE as string)]);
const launch = find([enc('launch'), u64ToLeBytes(id)]);
/** A metadata hash whose market id (low 63 bits, big-endian) is `id`. */
const hashOf = (marketId: bigint) => {
  const h = new Uint8Array(32);
  h.set(Uint8Array.from(Buffer.from(marketId.toString(16).padStart(16, '0'), 'hex')), 24);
  return h;
};
const LAUNCH = { metadataHash: hashOf(id), closeTs: 1_900_700_000n, resolutionDeadline: 1_900_800_000n, fundingDeadline: 1_900_086_400n, threshold: 100_000_000n };

describe('the program seeds', () => {
  it('match the seeds the builders use and the IDL declares', () => {
    expect(SEEDS).toMatchObject({ CONFIG: 'venue', VAULT: 'vault', MARKET: 'market', VOTE: 'vote', CVOTE: 'cvote', COMMITTEE: 'committee' });
    expect(idlSeeds('vote_outcome', 'config')).toEqual(['"venue"']);
    expect(idlSeeds('vote_outcome', 'market')).toEqual(['"market"', 'market.id']);
    expect(idlSeeds('vote_outcome', 'vote')).toEqual(['"vote"', 'market', 'voter']);
    expect(idlSeeds('committee_vote_resolve', 'committee')).toEqual(['"committee"']);
    expect(idlSeeds('committee_vote_resolve', 'cvote')).toEqual(['"cvote"', 'market', 'member']);
    expect(idlSeeds('close_committee_vote', 'cvote')).toEqual(['"cvote"', 'market', 'member']);
    expect(idlSeeds('open_evidence_pot', 'pot')).toEqual(['"evidence_pot"', 'market.id']);
    expect(idlSeeds('close_evidence_pot', 'pot')).toEqual(['"evidence_pot"', 'market.id']);
    expect(idlSeeds('sweep_evidence_pot', 'pot')).toEqual(['"evidence_pot"', 'market.id']);
    expect(idlSeeds('judge_evidence', 'item')).toEqual(['"evidence_item"', 'item.item_id']);
    // The Launch: `propose_launch` derives it in the handler (its id comes from an argument's hash), the others by seeds.
    expect(idlSeeds('propose_launch', 'launch')).toEqual([]);
    expect(idlSeeds('graduate_launch', 'launch')).toEqual(['"launch"', 'launch.market_id']);
    expect(idlSeeds('cancel_launch', 'launch')).toEqual(['"launch"', 'launch.market_id']);
  });

  it('give the deployed devnet VenueConfig and vault (as /v1/config reports them)', () => {
    expect(config.toBase58()).toBe('fS5RpBUikiyLWo1ZCQ252aFmN3ix1bU4zJyVYNiejgB');
    expect(vault.toBase58()).toBe('C5NwwBJ5CBtwayrKvRvYcwjmZp97VW2wEjWCURHuyNmz');
  });

  it('derive the Market PDA from the id (u64 LE), and accept the PDA itself', () => {
    expect(marketAddress(id).equals(market)).toBe(true);
    expect(marketAddress(market.toBase58()).equals(market)).toBe(true);
    // The devnet smoke market (GET /v1/venue/markets).
    expect(market.toBase58()).toBe('33nMFd8KFgsA8vHpzf2twmhyDC1s4Bk4NGx7MfogoXhd');
  });
});

describe('every builder follows the IDL', () => {
  const builders: Record<VenuePublicInstruction, () => ReturnType<typeof voteOutcome>> = {
    close_market: () => closeMarket({ market: id, signer: voter }),
    cancel_market: () => cancelMarket({ market: id, signer: voter }),
    vote_outcome: () => voteOutcome({ market: id, voter, outcome: 2, evidence: 'https://x.test/a#00', usdcMint: MUSDC }),
    finalize_votes: () => finalizeVotes({ market: id, caller: voter }),
    dispute_resolution: () => disputeResolution({ market: id, disputer: voter, outcome: 3, usdcMint: MUSDC }),
    confirm_resolution: () => confirmResolution({ market: id, caller: voter }),
    settle_market: () => settleMarket({ market: id, caller: voter }),
    claim_voter_bond: () => claimVoterBond({ market: id, voter, usdcMint: MUSDC }),
    claim_dispute_bond: () => claimDisputeBond({ market: id, disputer: voter, usdcMint: MUSDC }),
    initiate_escalation: () => initiateEscalation({ market: id, caller: voter }),
    committee_vote_resolve: () => committeeVoteResolve({ market: id, member, outcome: 1 }),
    finalize_committee_vote: () => finalizeCommitteeVote({ market: id, caller: voter, members: [] }),
    close_committee_vote: () => closeCommitteeVote({ market: id, member }),
    open_evidence_pot: () =>
      openEvidencePotIx({ admin: voter, marketId: id, stake: 5_000_000n, subsidy: 50_000_000n, cutoff: 1_900_000_000n, judge: member, p0: [5000, 5000], usdcMint: MUSDC }),
    refresh_forecast: () => refreshForecastIx({ judge: member, marketId: id, p: [4000, 6000], receiptHash: new Uint8Array(32) }),
    judge_evidence: () =>
      judgeEvidenceIx({ judge: member, marketId: id, itemId: 7n, index: 0, pRefresh: [5000, 5000], pAfter: [6000, 4000], verdict: 1, receiptHash: new Uint8Array(32) }),
    close_evidence_pot: () => closeEvidencePotIx({ admin: voter, marketId: id, usdcMint: MUSDC }),
    sweep_evidence_pot: () => sweepEvidencePotIx({ caller: voter, marketId: id }),
    set_creation_fee: () => setCreationFeeIx({ admin: voter, fee: 5_000_000n }),
    propose_launch: () => proposeLaunchIx({ payer: voter, ...LAUNCH }),
    graduate_launch: () => graduateLaunchIx({ payer: voter, marketId: id }),
    cancel_launch: () => cancelLaunchIx({ admin: voter, marketId: id }),
  };

  for (const name of VENUE_PUBLIC_INSTRUCTIONS) {
    it(`${name}: program, discriminator, accounts in order with their flags`, () => {
      const ix = builders[name]();
      const spec = idlIx(name);
      expect(ix.programId.equals(program)).toBe(true);
      const anchor = createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
      expect(Array.from(venueDiscriminator(name))).toEqual(Array.from(anchor));
      expect(Array.from(ix.data.subarray(0, 8))).toEqual(spec.discriminator);
      expect(ix.keys.map((k) => [k.isSigner, k.isWritable])).toEqual(spec.accounts.map((a) => [!!a.signer, !!a.writable]));
      for (const [i, a] of spec.accounts.entries()) {
        const k = ix.keys[i]!.pubkey;
        if (a.address) expect(k.toBase58(), a.name).toBe(a.address);
        if (a.name === 'config') expect(k.equals(config)).toBe(true);
        if (a.name === 'market') expect(k.equals(market)).toBe(true);
        if (a.name === 'vault') expect(k.equals(vault)).toBe(true);
        if (a.name === 'committee') expect(k.equals(committee)).toBe(true);
        if (a.name === 'token_program') expect(k.equals(TOKEN)).toBe(true);
        if (a.name === 'system_program') expect(k.equals(SYSTEM)).toBe(true);
        if (a.name === 'vote') expect(k.equals(find([enc('vote'), market.toBytes(), voter.toBytes()]))).toBe(true);
        if (a.name === 'cvote') expect(k.equals(find([enc('cvote'), market.toBytes(), member.toBytes()]))).toBe(true);
        if (a.name === 'voter_usdc' || a.name === 'disputer_usdc') expect(k.equals(ata(voter))).toBe(true);
        if (a.name === 'admin_usdc' || a.name === 'funder_usdc') expect(k.equals(ata(voter))).toBe(true);
        if (a.name === 'pot') expect(k.equals(find([enc('evidence_pot'), u64ToLeBytes(id)]))).toBe(true);
        if (a.name === 'item') expect(k.equals(find([enc('evidence_item'), u64ToLeBytes(7n)]))).toBe(true);
        if (a.name === 'launch') expect(k.equals(launch)).toBe(true);
        if (a.name === 'payer' || a.name === 'admin') expect(k.equals(voter)).toBe(true);
      }
    });
  }
});

describe('arguments', () => {
  it('vote_outcome: outcome u8, then the evidence as a Borsh string', () => {
    const ix = voteOutcome({ market, voter, outcome: 2, evidence: 'é!', usdcMint: MUSDC });
    expect(Array.from(ix.data.subarray(8))).toEqual([2, 3, 0, 0, 0, 0xc3, 0xa9, 0x21]);
    const empty = voteOutcome({ market, voter, outcome: 4, usdcMint: MUSDC });
    expect(Array.from(empty.data.subarray(8))).toEqual([4, 0, 0, 0, 0]);
  });

  it('dispute_resolution and committee_vote_resolve: one u8 outcome', () => {
    expect(Array.from(disputeResolution({ market, disputer: voter, outcome: 3, usdcMint: MUSDC }).data.subarray(8))).toEqual([3]);
    expect(Array.from(committeeVoteResolve({ market, member, outcome: 1 }).data.subarray(8))).toEqual([1]);
  });

  it('the cranks and claims carry no arguments', () => {
    for (const ix of [
      finalizeVotes({ market, caller: voter }), confirmResolution({ market, caller: voter }), settleMarket({ market, caller: voter }),
      initiateEscalation({ market, caller: voter }), claimVoterBond({ market, voter, usdcMint: MUSDC }), closeCommitteeVote({ market, member }),
    ]) expect(ix.data.length).toBe(8);
  });

  it('set_creation_fee: one u64 LE, bounded by MAX_CREATION_FEE; sweep_evidence_pot: none, to the IDL\'s Treasury USDC', () => {
    expect(Array.from(setCreationFeeIx({ admin: voter, fee: 5_000_000n }).data.subarray(8))).toEqual(Array.from(u64ToLeBytes(5_000_000n)));
    expect(setCreationFeeIx({ admin: voter, fee: 0n }).data.length).toBe(16);
    expect(() => setCreationFeeIx({ admin: voter, fee: MAX_CREATION_FEE })).not.toThrow();
    expect(() => setCreationFeeIx({ admin: voter, fee: MAX_CREATION_FEE + 1n })).toThrow(/fee must be/);
    const sweep = sweepEvidencePotIx({ caller: voter, marketId: id });
    expect(sweep.data.length).toBe(8);
    const to = idlIx('sweep_evidence_pot').accounts.find((a) => a.name === 'to')!;
    expect(sweep.keys.find((k) => k.pubkey.toBase58() === to.address)?.isWritable).toBe(true);
  });

  it('propose_launch: LaunchParams in field order (hash, close, resolution, funding i64 LE, threshold u64 LE)', () => {
    const ix = proposeLaunchIx({ payer: voter, ...LAUNCH });
    const want = Buffer.concat([
      Buffer.from(LAUNCH.metadataHash), Buffer.from(u64ToLeBytes(LAUNCH.closeTs)), Buffer.from(u64ToLeBytes(LAUNCH.resolutionDeadline)),
      Buffer.from(u64ToLeBytes(LAUNCH.fundingDeadline)), Buffer.from(u64ToLeBytes(LAUNCH.threshold)),
    ]);
    expect(Buffer.from(ix.data.subarray(8)).equals(want)).toBe(true);
    expect(ix.data.length).toBe(8 + 32 + 8 * 4);
    // The market id is the hash's (as `veiled_venue::derive_market_id` and `ids.marketIdFromMetadata`).
    const real = venue.ids.metadataHash('{"question":"launch"}');
    const id2 = venue.ids.marketIdFromMetadata('{"question":"launch"}');
    const keys = proposeLaunchIx({ payer: voter, ...LAUNCH, metadataHash: real }).keys.map((k) => k.pubkey.toBase58());
    expect(keys).toContain(find([enc('launch'), u64ToLeBytes(id2)]).toBase58());
    expect(keys).toContain(find([enc('market'), u64ToLeBytes(id2)]).toBase58());
    expect(() => proposeLaunchIx({ payer: voter, ...LAUNCH, metadataHash: new Uint8Array(31) })).toThrow(/32 bytes/);
    expect(() => proposeLaunchIx({ payer: voter, ...LAUNCH, metadataHash: new Uint8Array(32) })).toThrow(/zero/);
    expect(() => proposeLaunchIx({ payer: voter, ...LAUNCH, threshold: -1n })).toThrow(/u64/);
  });

  it('graduate_launch and cancel_launch: no arguments', () => {
    expect(graduateLaunchIx({ payer: voter, marketId: id }).data.length).toBe(8);
    expect(cancelLaunchIx({ admin: voter, marketId: id }).data.length).toBe(8);
  });

  it('refuses an outcome outside 1..4 and evidence over 300 bytes', () => {
    expect(() => voteOutcome({ market, voter, outcome: 0, usdcMint: MUSDC })).toThrow(/1\.\.4/);
    expect(() => disputeResolution({ market, disputer: voter, outcome: 5, usdcMint: MUSDC })).toThrow(/1\.\.4/);
    expect(() => committeeVoteResolve({ market, member, outcome: 1.5 })).toThrow(/1\.\.4/);
    expect(() => voteOutcome({ market, voter, outcome: 1, evidence: 'x'.repeat(MAX_EVIDENCE_BYTES + 1), usdcMint: MUSDC })).toThrow(/300 bytes/);
    expect(() => voteOutcome({ market, voter, outcome: 1, evidence: 'x'.repeat(MAX_EVIDENCE_BYTES), usdcMint: MUSDC })).not.toThrow();
  });

  it('needs the USDC account or the mint for a bond, and takes a given account as is', () => {
    expect(() => voteOutcome({ market, voter, outcome: 1 })).toThrow(/USDC/);
    const own = Keypair.generate().publicKey;
    const ix = claimDisputeBond({ market, disputer: voter, disputerUsdc: own });
    expect(ix.keys[3]!.pubkey.equals(own)).toBe(true);
  });
});

describe('finalize_committee_vote', () => {
  it('passes each member CommitteeVote once, read-only, after the IDL accounts', () => {
    const a = Keypair.generate().publicKey;
    const b = Keypair.generate().publicKey;
    const ix = finalizeCommitteeVote({ market: id, caller: voter, members: [a, b, a] });
    const fixed = idlIx('finalize_committee_vote').accounts.length;
    const extra = ix.keys.slice(fixed);
    expect(extra.map((k) => k.pubkey.toBase58())).toEqual([
      find([enc('cvote'), market.toBytes(), a.toBytes()]).toBase58(),
      find([enc('cvote'), market.toBytes(), b.toBytes()]).toBase58(),
    ]);
    expect(extra.every((k) => !k.isSigner && !k.isWritable)).toBe(true);
  });

  it('refuses more votes than a committee can have', () => {
    const members = Array.from({ length: 16 }, () => Keypair.generate().publicKey);
    expect(() => finalizeCommitteeVote({ market: id, caller: voter, members })).toThrow(/15/);
  });
});

describe('accounts by name', () => {
  it('fills the fixed accounts and refuses a missing one', () => {
    const metas = venueAccountMetas('settle_market', { caller: voter, market });
    expect(metas.map((m) => m.pubkey.toBase58())).toEqual([voter.toBase58(), config.toBase58(), market.toBase58()]);
    expect(() => venueAccountMetas('settle_market', { caller: voter })).toThrow(/missing account market/);
  });

  it('is exported from the venue module', () => {
    expect(venue.instructions.voteOutcome).toBe(voteOutcome);
  });
});
