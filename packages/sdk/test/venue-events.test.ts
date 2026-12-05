// The venue event decoder (program/venue-events.ts) against @anchor-lang/core's BorshCoder over the same IDL: every one
// of the 45 IDL events encoded by Anchor with values that reach the edges of their types (u64 above 2^53, negative
// i64 and i32, multi-byte strings), decoded field for field; the Stage 1 prefixes of Resolved and Cancelled; trailing
// bytes; payloads that do not decode and later-stage events (kept as Unknown); the innermost-program rule of
// parseVenueEvents; and the subject (launch, market, round, feed, ticket or pot) of each event.
import { BN, BorshCoder, type Idl } from '@anchor-lang/core';
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { VENUE_PROGRAM_ID } from '../src/constants.js';
import {
  decodeVenueEvent, parseVenueEvents, VENUE_EVENT_NAMES, venueEventSubject, type KnownVenueEvent, type VenueEvent,
} from '../src/program/venue-events.js';
import { VENUE_IDL } from '../src/program/venue-idl.js';

type IdlTy = string | { array?: [IdlTy, number]; vec?: IdlTy; defined?: { name: string } };
interface IdlField { name: string; type: IdlTy }
const IDL = VENUE_IDL as unknown as { events: { name: string; discriminator: number[] }[]; types: { name: string; type: { fields: IdlField[] } }[] };
const coder = new BorshCoder({ ...(VENUE_IDL as unknown as Idl) });

const fieldsOf = (name: string) => IDL.types.find((t) => t.name === name)!.type.fields;
const discOf = (name: string) => Buffer.from(IDL.events.find((e) => e.name === name)!.discriminator);
const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const key = (i: number) => new PublicKey(Buffer.alloc(32, i + 1));

/** A value for an IDL type at the edge of its range (seeded by the field index so fields differ). */
function sample(t: IdlTy, i: number, event: string): unknown {
  if (typeof t === 'string') {
    switch (t) {
      case 'pubkey': return key(i);
      case 'bool': return i % 2 === 0;
      case 'u8': return 200 + (i % 50);
      case 'u16': return 65_535 - i;
      case 'bytes': return Buffer.from([i % 256, (i + 1) % 256, (i + 2) % 256]);
      case 'i32': return -8 - i;
      case 'u32': return 4_000_000_000 - i;
      case 'u64': return new BN('18446744073709551615').subn(i * 1_000);
      case 'i64': return new BN(-1_700_000_000 - i).mul(new BN(1_000_000));
      case 'string': return `${event} · évidence ${i}`;
      default: throw new Error(`no sample for ${t}`);
    }
  }
  if (t.array) return Array.from({ length: t.array[1] }, (_, j) => (t.array![0] === 'u8' ? (i * 31 + j) % 256 : sample(t.array![0], i + j, event)));
  if (t.vec) return [0, 1, 2].map((j) => sample(t.vec!, i * 10 + j, event));
  if (t.defined) return Object.fromEntries(fieldsOf(t.defined.name).map((f, j) => [f.name, sample(f.type, i + j, event)]));
  throw new Error(`no sample for ${JSON.stringify(t)}`);
}

/** What the SDK returns for that value: bigint for 64-bit integers, Uint8Array for byte arrays, PublicKey for keys. */
function expected(t: IdlTy, v: unknown): unknown {
  if (typeof t === 'string') {
    if (t === 'u64' || t === 'i64') return BigInt((v as BN).toString());
    if (t === 'bytes') return Uint8Array.from(v as Buffer);
    return v;
  }
  if (t.array?.[0] === 'u8') return Uint8Array.from(v as number[]);
  if (t.array) return (v as unknown[]).map((x) => expected(t.array![0], x));
  if (t.vec) return (v as unknown[]).map((x) => expected(t.vec!, x));
  if (t.defined) {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(fieldsOf(t.defined.name).map((f) => [camel(f.name), expected(f.type, o[f.name])]));
  }
  return v;
}

/** Comparable form: keys as base58, bytes as hex, bigints as strings. */
function norm(v: unknown): unknown {
  if (v instanceof PublicKey) return `pk:${v.toBase58()}`;
  if (v instanceof Uint8Array) return `hex:${Buffer.from(v).toString('hex')}`;
  if (typeof v === 'bigint') return `n:${v}`;
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
  return v;
}

/** Anchor's encoding of the event (discriminator ‖ Borsh), as a `Program data:` line carries it. */
function anchorPayload(name: string, data: Record<string, unknown>): Buffer {
  return Buffer.concat([discOf(name), (coder as unknown as { types: { encode(n: string, d: unknown): Buffer } }).types.encode(name, data)]);
}

function sampleEvent(name: string): { data: Record<string, unknown>; want: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  const want: Record<string, unknown> = { name };
  fieldsOf(name).forEach((f, i) => {
    data[f.name] = sample(f.type, i, name);
    want[camel(f.name)] = norm(expected(f.type, data[f.name]));
  });
  return { data, want };
}

const asRecord = (e: VenueEvent) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, k === 'name' ? v : norm(v)]));

describe('decodeVenueEvent: every IDL event, field for field against the Anchor coder', () => {
  it('the SDK decodes exactly the IDL events (45)', () => {
    expect([...VENUE_EVENT_NAMES].sort()).toEqual(IDL.events.map((e) => e.name).sort());
    expect(VENUE_EVENT_NAMES).toHaveLength(45);
  });

  for (const name of VENUE_EVENT_NAMES) {
    it(name, () => {
      const { data, want } = sampleEvent(name);
      const payload = anchorPayload(name, data);
      const got = decodeVenueEvent(payload)!;
      expect(got.name).toBe(name);
      expect(asRecord(got)).toEqual(want);
      // Anchor reads back the same payload (the sample really is the IDL layout).
      const back = coder.events.decode(payload.toString('base64'));
      expect(back?.name).toBe(name);
      // Bytes appended by a later program version are ignored.
      expect(asRecord(decodeVenueEvent(Buffer.concat([payload, Buffer.from([1, 2, 3])]))!)).toEqual(want);
    });
  }

  it('negative Pyth exponents and prices survive (i32, i64)', () => {
    const { data } = sampleEvent('RoundSettled');
    const e = decodeVenueEvent(anchorPayload('RoundSettled', { ...data, expo: -8, price: new BN(-5), baseline_price: new BN('9223372036854775807') }));
    expect(e).toMatchObject({ name: 'RoundSettled', expo: -8, price: -5n, baselinePrice: 9_223_372_036_854_775_807n });
  });
});

describe('Stage 1 prefixes and payloads that do not decode', () => {
  it('Resolved (market, winner, by) and Cancelled (market) from Stage 1: the later fields are null', () => {
    const m = key(40);
    const resolved = Buffer.concat([discOf('Resolved'), m.toBuffer(), Buffer.from([2, 1])]);
    expect(decodeVenueEvent(resolved)).toEqual({
      name: 'Resolved', market: m, winner: 2, by: 1, actor: null, resolvedAt: null, slashed: null, slashedToFees: null, resolverReward: null,
    });
    const cancelled = Buffer.concat([discOf('Cancelled'), m.toBuffer()]);
    expect(decodeVenueEvent(cancelled)).toEqual({ name: 'Cancelled', market: m, actor: null, reason: null });
  });

  it('MarketCreated from before the creation fee (ending at lp): creationFee is null', () => {
    const { data, want } = sampleEvent('MarketCreated');
    const full = anchorPayload('MarketCreated', data);
    expect(decodeVenueEvent(full.subarray(0, full.length - 8))).toMatchObject({ name: 'MarketCreated', lp: BigInt(want.lp!.toString().slice(2)), creationFee: null });
    expect(asRecord(decodeVenueEvent(full)!).creationFee).toBe(want.creationFee);
  });

  it('a truncated payload of a known event is Unknown with its IDL name; a later stage event is Unknown without one', () => {
    const { data } = sampleEvent('TurboBet');
    const full = anchorPayload('TurboBet', data);
    const cut = decodeVenueEvent(full.subarray(0, full.length - 5))!;
    expect(cut).toMatchObject({ name: 'Unknown', idlName: 'TurboBet' });
    const later = Buffer.concat([createHash('sha256').update('event:NotInThisIdl').digest().subarray(0, 8), Buffer.alloc(40, 7)]);
    const unknown = decodeVenueEvent(later)!;
    expect(unknown).toMatchObject({ name: 'Unknown', idlName: null });
    expect(Buffer.from((unknown as { data: Uint8Array }).data).equals(later)).toBe(true);
    expect(decodeVenueEvent(new Uint8Array(7))).toBeNull();
  });

  it('a parlay of more than 4 legs, or more than 4 leg states, is not the layout (Unknown)', () => {
    const { data } = sampleEvent('ParlaySettled');
    const leg = (data.legs as unknown[])[0];
    const five = decodeVenueEvent(anchorPayload('ParlaySettled', { ...data, legs: [leg, leg, leg, leg, leg] }))!;
    expect(five).toMatchObject({ name: 'Unknown', idlName: 'ParlaySettled' });
    const states = decodeVenueEvent(anchorPayload('ParlaySettled', { ...data, leg_states: Buffer.from([1, 2, 1, 2, 1]) }))!;
    expect(states).toMatchObject({ name: 'Unknown', idlName: 'ParlaySettled' });
    const four = decodeVenueEvent(anchorPayload('ParlaySettled', { ...data, legs: [leg, leg, leg, leg], leg_states: Buffer.from([1, 2, 1, 2]) }))!;
    expect(four).toMatchObject({ name: 'ParlaySettled' });
    expect((four as { legs: unknown[] }).legs).toHaveLength(4);
  });

  it('a committee longer than 15 members is not the layout (Unknown, never a 16-key read past the payload)', () => {
    const members = Array.from({ length: 16 }, (_, i) => key(i));
    const e = decodeVenueEvent(anchorPayload('CommitteeSet', { members, quorum: 9 }))!;
    expect(e).toMatchObject({ name: 'Unknown', idlName: 'CommitteeSet' });
    const ok = decodeVenueEvent(anchorPayload('CommitteeSet', { members: members.slice(0, 15), quorum: 9 }))!;
    expect(ok).toMatchObject({ name: 'CommitteeSet', quorum: 9 });
    expect((ok as { members: PublicKey[] }).members).toHaveLength(15);
  });
});

describe('parseVenueEvents and venueEventSubject', () => {
  const VENUE = new PublicKey(VENUE_PROGRAM_ID).toBase58();
  const OTHER = key(99).toBase58();
  const line = (name: string) => `Program data: ${anchorPayload(name, sampleEvent(name).data).toString('base64')}`;

  it('counts only lines printed while the venue is the innermost program', () => {
    const logs = [
      `Program ${OTHER} invoke [1]`,
      line('TurboBet'), // the outer program: not the venue
      `Program ${VENUE} invoke [2]`,
      line('TurboBet'),
      `Program ${OTHER} invoke [3]`,
      line('Voted'), // a program the venue called: not the venue
      `Program ${OTHER} success`,
      line('RoundSettled'),
      `Program ${VENUE} success`,
      line('Voted'),
      `Program ${OTHER} success`,
    ];
    expect(parseVenueEvents(logs, VENUE).map((e) => e.name)).toEqual(['TurboBet', 'RoundSettled']);
  });

  it('the subject: the launch, the market, the round, the feed or the ticket; none for venue-wide events', () => {
    const subject = (name: string) => venueEventSubject(decodeVenueEvent(anchorPayload(name, sampleEvent(name).data)) as KnownVenueEvent);
    expect(subject('Voted')?.toBase58()).toBe(key(0).toBase58());
    expect(subject('TurboBet')?.toBase58()).toBe(key(0).toBase58());
    expect(subject('TurboFeedSet')?.toBase58()).toBe(key(0).toBase58());
    expect(subject('CommitteeSet')).toBeNull();
    expect(subject('ConfigChanged')).toBeNull();
    expect(subject('ParlayLegSet')?.toBase58()).toBe(key(0).toBase58());
    expect(subject('ParlayPlaced')?.toBase58()).toBe(key(0).toBase58());
    expect(subject('ParlaySettled')?.toBase58()).toBe(key(0).toBase58());
    expect(subject('TicketClosed')?.toBase58()).toBe(key(0).toBase58());
    expect(subject('ParlayConfigSet')).toBeNull();
    expect(subject('ParlayRiskSet')).toBeNull();
    expect(subject('ParlayPoolChanged')).toBeNull();
    for (const name of ['EvidencePotOpened', 'ForecastRefreshed', 'EvidenceCommitted', 'EvidenceJudged', 'EvidenceClaimed', 'EvidencePotClosed', 'EvidenceAdvanced']) {
      expect(subject(name)?.toBase58(), name).toBe(key(0).toBase58());
    }
    // The launch events are about the launch (LaunchGraduated too, whose market is its second key); an exit is about
    // the market it leaves.
    for (const name of ['LaunchProposed', 'LaunchPledged', 'LaunchWithdrawn', 'LaunchGraduated', 'LaunchCancelled', 'LaunchExited']) {
      expect(subject(name)?.toBase58(), name).toBe(key(0).toBase58());
    }
    const graduated = decodeVenueEvent(anchorPayload('LaunchGraduated', sampleEvent('LaunchGraduated').data)) as KnownVenueEvent;
    expect(graduated).toMatchObject({ name: 'LaunchGraduated', market: key(1) });
  });
});
