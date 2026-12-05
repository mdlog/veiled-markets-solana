// Evidence handles: the authored hash, the author's signature and the handle registration (venue/evidence-author.ts).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { recoveredRow, USAGE, parseAgentArgs } from '../src/agent/agent.js';
import {
  type EvidenceItem, evidenceAuthorBlind, evidenceAuthoredHash, evidenceContentHash, evidenceContentJson,
} from '../src/venue/evidence.js';
import {
  checkHandleName, handleKeyOf, signEvidenceContent, signHandle, verifyEvidenceAuthor, verifyHandle,
} from '../src/venue/evidence-author.js';

const seedA = new Uint8Array(32).fill(7);
const seedB = new Uint8Array(32).fill(9);
const base = { market: '42', note: 'a dated, sourced fact', links: ['https://a.example/1'], salt: 'ab'.repeat(32) };
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('evidence handles', () => {
  it('leaves an anonymous item hashed exactly as before', () => {
    const json = JSON.stringify({ v: 1, market: '42', note: base.note, links: base.links, salt: base.salt });
    expect(evidenceContentJson(base)).toBe(json);
    expect(hex(evidenceContentHash(base))).toBe(createHash('sha256').update(json).digest('hex'));
  });

  it('binds a signed item to its key through a per-item blind', () => {
    const keyA = handleKeyOf(seedA);
    const keyB = handleKeyOf(seedB);
    const signed = evidenceContentHash({ ...base, authorKey: keyA });
    expect(hex(signed)).not.toBe(hex(evidenceContentHash(base)));
    expect(hex(signed)).not.toBe(hex(evidenceContentHash({ ...base, authorKey: keyB })));
    // What the judge checks: the base hash and the blind, never the key.
    expect(hex(evidenceAuthoredHash(evidenceContentHash(base), evidenceAuthorBlind(keyA, base.salt)))).toBe(hex(signed));
    // One author, two salts: two unrelated blinds.
    expect(hex(evidenceAuthorBlind(keyA, base.salt))).not.toBe(hex(evidenceAuthorBlind(keyA, 'cd'.repeat(32))));
  });

  it('verifies the author of a signed item, and nothing else', () => {
    const key = handleKeyOf(seedA);
    const { contentHash, author } = signEvidenceContent(seedA, { ...base, authorKey: key });
    expect(author.key).toBe(key);
    expect(verifyEvidenceAuthor(base, author, contentHash)).toBe(true);
    expect(verifyEvidenceAuthor({ ...base, note: 'altered' }, author, contentHash)).toBe(false);
    // Another key cannot claim it: its key changes the hash, and its signature does not verify under the first key.
    const other = signEvidenceContent(seedB, { ...base, authorKey: handleKeyOf(seedB) }).author;
    expect(verifyEvidenceAuthor(base, other, contentHash)).toBe(false);
    expect(verifyEvidenceAuthor(base, { key, sig: other.sig }, contentHash)).toBe(false);
    expect(verifyEvidenceAuthor(base, { key, sig: 'zz' }, contentHash)).toBe(false);
    expect(() => signEvidenceContent(seedB, { ...base, authorKey: key })).toThrow(/not this handle's key/);
  });

  it('registers a name signed by its key, under the naming rule', () => {
    const r = signHandle(seedA, 'satoshi-bot');
    expect(verifyHandle(r)).toBe(true);
    expect(verifyHandle({ ...r, name: 'satoshi-bob' })).toBe(false);
    expect(verifyHandle({ ...r, key: handleKeyOf(seedB) })).toBe(false);
    for (const bad of ['ab', 'Satoshi', '-bot', 'bot-', 'a'.repeat(25), 'with space']) expect(() => checkHandleName(bad)).toThrow(/3–24/);
    expect(() => checkHandleName('veiled')).toThrow(/reserved/);
    expect(checkHandleName('abc')).toBe('abc');
  });

  it('recover keeps the author of a signed item it can rebuild', () => {
    const key = handleKeyOf(seedA);
    const { contentHash, author } = signEvidenceContent(seedA, { ...base, authorKey: key });
    const item: EvidenceItem = {
      itemId: 7n, marketId: 42n, index: 3, contentHash, committedSlot: 1n, committedAt: 1_796_000_000n, stake: 1_000_000n, verdict: 0,
      judged: false, delta: [0n, 0n, 0n, 0n], pRefresh: [0, 0, 0, 0], pAfter: [0, 0, 0, 0], receiptHash: new Uint8Array(32), claimed: false,
      bump: 255, prepaid: 0n,
    };
    const revealed = { note: base.note, links: base.links, salt: base.salt, author: { ...author, name: 'satoshi-bot' } };
    expect(recoveredRow(item, 'ItemAddr', revealed)).toMatchObject({ note: base.note, authorKey: key });
    // Without its author the text does not hash to the committed value: left empty.
    expect(recoveredRow(item, 'ItemAddr', { note: base.note, links: base.links, salt: base.salt })).toMatchObject({ note: '' });
    expect(recoveredRow(item, 'ItemAddr', { ...revealed, author: { key: 'not-a-key' } })).toMatchObject({ note: '' });
  });

  it('the CLI takes --as <handle>, and lists handle and board', () => {
    expect(parseAgentArgs(['send', '42', '--note', 'x', '--as', 'satoshi-bot'])).toEqual({
      cmd: 'send', args: ['42'], flags: { note: ['x'], as: ['satoshi-bot'] },
    });
    expect(USAGE).toMatch(/veiled-agent handle \[<name>\]/);
    expect(USAGE).toMatch(/veiled-agent board/);
    expect(USAGE).toMatch(/--as <handle>/);
  });
});
