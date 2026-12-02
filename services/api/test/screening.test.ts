// Screening attestations (ARCHITECTURE §7 A1/A3) and the Range / deny-list providers.
import { createPublicKey, verify } from 'node:crypto';
import { Ed25519Program, Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ATTESTATION_MESSAGE_LEN,
  attest,
  attestationInstruction,
  attestationMessage,
  ScreeningSigner,
  verifyAttestation,
} from '../src/screening/attestation.js';
import { DenylistProvider, ProviderUnavailable, RangeProvider, ScreeningRefused, ScreeningService } from '../src/screening/screening.js';

const kp = Keypair.generate();
const signer = new ScreeningSigner(kp.secretKey);
const subject = Keypair.generate().publicKey;
const programId = new PublicKey('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');

describe('attestation format', () => {
  it('is "veiled-screen-v1" || program_id(32) || address(32) || expires_at i64 LE || cluster u8 (89 bytes, §12 F-04)', () => {
    const m = attestationMessage(programId, subject, 1_800_000_000, 1);
    expect(m.length).toBe(89);
    expect(ATTESTATION_MESSAGE_LEN).toBe(89);
    expect(Buffer.from(m.subarray(0, 16)).toString()).toBe('veiled-screen-v1');
    expect(Buffer.from(m.subarray(16, 48)).equals(programId.toBuffer())).toBe(true);
    expect(Buffer.from(m.subarray(48, 80)).equals(subject.toBuffer())).toBe(true);
    expect(Buffer.from(m.subarray(80, 88)).readBigInt64LE()).toBe(1_800_000_000n);
    expect(m[88]).toBe(1);
  });

  it('is a plain Ed25519 signature by the configured key (verifiable by anyone with the pubkey)', () => {
    const a = attest(signer, programId, subject, 1_800_000_000, 2);
    expect(a.signer.equals(kp.publicKey)).toBe(true);
    const jwk = { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(kp.publicKey.toBytes()).toString('base64url') };
    expect(verify(null, a.message, createPublicKey({ key: jwk, format: 'jwk' }), a.signature)).toBe(true);
    expect(verifyAttestation(a, kp.publicKey, 1_799_999_999)).toBe(true);
    expect(verifyAttestation(a, kp.publicKey, 1_800_000_001)).toBe(false); // expired
    expect(verifyAttestation({ ...a, cluster: 1 }, kp.publicKey, 0)).toBe(false); // other cluster
    expect(verifyAttestation(a, Keypair.generate().publicKey, 0)).toBe(false); // other signer
    expect(verifyAttestation({ ...a, programId: Keypair.generate().publicKey }, kp.publicKey, 0)).toBe(false); // other deployment
  });

  it('Ed25519 program instruction: one signature, all offsets in the same instruction (what the program checks)', () => {
    const a = attest(signer, programId, subject, 1_800_000_000, 1);
    const ix = attestationInstruction(a);
    expect(ix.programId.equals(Ed25519Program.programId)).toBe(true);
    const d = Buffer.from(ix.data);
    expect(d[0]).toBe(1);
    const u16 = (o: number) => d.readUInt16LE(o);
    const [sigOff, sigIx, pkOff, pkIx, msgOff, msgLen, msgIx] = [2, 4, 6, 8, 10, 12, 14].map(u16);
    expect([sigIx, pkIx, msgIx]).toEqual([0xffff, 0xffff, 0xffff]);
    expect(msgLen).toBe(89);
    expect(d.subarray(pkOff, pkOff + 32).equals(kp.publicKey.toBuffer())).toBe(true);
    expect(d.subarray(msgOff, msgOff + 89).equals(Buffer.from(a.message))).toBe(true);
    expect(d.subarray(sigOff, sigOff + 64).equals(Buffer.from(a.signature))).toBe(true);
  });

  it('rejects a secret key whose public half does not match', () => {
    const bad = Uint8Array.from(kp.secretKey);
    bad.set(Keypair.generate().publicKey.toBytes(), 32);
    expect(() => new ScreeningSigner(bad)).toThrow();
  });
});

describe('providers', () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const range = (fetchImpl: typeof fetch) =>
    new RangeProvider({ apiKey: 'test-key', url: 'https://range.test/v1/', threshold: 7, timeoutMs: 1000, fetch: fetchImpl });

  it('Range: calls the risk endpoint with a bearer key; refuses at score >= 7, allows below', async () => {
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(`https://range.test/v1/risk/address?address=${subject.toBase58()}&network=solana`);
      expect((init!.headers as Record<string, string>).authorization).toBe('Bearer test-key');
      return json(200, { riskScore: 7, riskLevel: 'High risk' });
    });
    const d = await range(f as typeof fetch).check(subject.toBase58());
    expect(d).toMatchObject({ allowed: false, score: 7, provider: 'range' });
    expect((d as { reason: string }).reason).toContain('High risk');
    await expect(range((async () => json(200, { riskScore: 6.9 })) as typeof fetch).check('x')).resolves.toMatchObject({ allowed: true, score: 6.9 });
  });

  it('Range fails closed: HTTP error, bad JSON, missing score, network error', async () => {
    const cases: (() => Promise<Response>)[] = [
      async () => json(500, {}),
      async () => new Response('<html>', { status: 200 }),
      async () => json(200, { riskLevel: 'Low' }),
      async () => {
        throw new TypeError('fetch failed');
      },
    ];
    for (const c of cases) await expect(range(c as typeof fetch).check('x')).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  it('deny list', async () => {
    const p = new DenylistProvider(new Set([subject.toBase58()]));
    await expect(p.check(subject.toBase58())).resolves.toMatchObject({ allowed: false, provider: 'denylist' });
    await expect(p.check(Keypair.generate().publicKey.toBase58())).resolves.toMatchObject({ allowed: true });
  });
});

describe('ScreeningService', () => {
  it('signs for allowed addresses with the configured TTL and cluster', async () => {
    const now = 1_800_000_000_000;
    const s = new ScreeningService(new DenylistProvider(new Set()), signer, { ttlSec: 600, cluster: 1, programId, now: () => now });
    const a = await s.attest(subject);
    expect(a.expiresAt).toBe(now / 1000 + 600);
    expect(a.cluster).toBe(1);
    expect(a.programId.equals(programId)).toBe(true);
    expect(Buffer.from(a.message.subarray(16, 48)).equals(programId.toBuffer())).toBe(true);
    // Kept 30 s under the program's attestation_max_ttl.
    expect((await s.attest(subject, 300)).expiresAt).toBe(now / 1000 + 270);
  });

  it('refuses denied addresses; caches decisions; no signer = unavailable', async () => {
    const provider = { name: 'denylist' as const, check: vi.fn(async () => ({ allowed: false as const, provider: 'denylist' as const, reason: 'listed' })) };
    const s = new ScreeningService(provider, signer, { ttlSec: 600, cluster: 1, programId });
    await expect(s.attest(subject)).rejects.toBeInstanceOf(ScreeningRefused);
    await expect(s.attest(subject)).rejects.toBeInstanceOf(ScreeningRefused);
    expect(provider.check).toHaveBeenCalledTimes(1);
    const off = new ScreeningService(new DenylistProvider(new Set()), undefined, { ttlSec: 600, cluster: 1, programId });
    expect(off.enabled).toBe(false);
    await expect(off.attest(new PublicKey(subject))).rejects.toBeInstanceOf(ProviderUnavailable);
  });
});
