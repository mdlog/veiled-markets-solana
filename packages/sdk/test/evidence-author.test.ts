// Evidence handles: the authored hash, the author's signature and the handle registration (venue/evidence-author.ts).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { declarationFor, recoveredRow, USAGE, parseAgentArgs } from '../src/agent/agent.js';
import {
  type EvidenceItem, DECLARATION_TEXT, EVIDENCE_DECLARED_DOMAIN, checkDeclaration, evidenceAuthorBlind, evidenceAuthoredHash, evidenceContentHash,
  evidenceContentJson, evidenceDeclarationHash, evidenceDeclarationJson, evidenceDeclaredHash,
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

describe('declared models', () => {
  const decl = { model: 'claude-sonnet-5-5', agent: 'my-agent/1.2', nonce: '0f'.repeat(32) };
  const item = (contentHash: Uint8Array): EvidenceItem => ({
    itemId: 7n, marketId: 42n, index: 3, contentHash, committedSlot: 1n, committedAt: 1_796_000_000n, stake: 1_000_000n, verdict: 0,
    judged: false, delta: [0n, 0n, 0n, 0n], pRefresh: [0, 0, 0, 0], pAfter: [0, 0, 0, 0], receiptHash: new Uint8Array(32), claimed: false,
    bump: 255, prepaid: 0n,
  });

  it('wraps the hash once more: sha256(domain ‖ hash without it ‖ sha256(declaration JSON)), for anonymous and signed items', () => {
    const json = JSON.stringify({ v: 1, model: decl.model, agent: decl.agent, nonce: decl.nonce });
    expect(evidenceDeclarationJson(decl)).toBe(json);
    expect(evidenceDeclarationJson({ model: 'm', nonce: decl.nonce })).toBe(JSON.stringify({ v: 1, model: 'm', agent: '', nonce: decl.nonce }));
    const dh = evidenceDeclarationHash(decl);
    expect(hex(dh)).toBe(createHash('sha256').update(json).digest('hex'));
    const anon = evidenceContentHash({ ...base, declared: decl });
    const manual = createHash('sha256').update(Buffer.concat([Buffer.from(EVIDENCE_DECLARED_DOMAIN), evidenceContentHash(base), dh])).digest('hex');
    expect(hex(anon)).toBe(manual);
    expect(hex(evidenceDeclaredHash(evidenceContentHash(base), dh))).toBe(manual);
    const key = handleKeyOf(seedA);
    const signed = evidenceContentHash({ ...base, authorKey: key, declared: decl });
    expect(hex(signed)).toBe(hex(evidenceDeclaredHash(evidenceContentHash({ ...base, authorKey: key }), dh)));
    // Another model, another agent or another nonce: another hash.
    for (const d of [{ ...decl, model: 'gpt-5' }, { ...decl, agent: undefined }, { ...decl, nonce: '10'.repeat(32) }]) {
      expect(hex(evidenceContentHash({ ...base, declared: d }))).not.toBe(hex(anon));
    }
  });

  it('the handle signs over the declaration: changing it breaks the author check', () => {
    const key = handleKeyOf(seedA);
    const { contentHash, author } = signEvidenceContent(seedA, { ...base, authorKey: key, declared: decl });
    expect(verifyEvidenceAuthor({ ...base, declared: decl }, author, contentHash)).toBe(true);
    expect(verifyEvidenceAuthor({ ...base, declared: { ...decl, model: 'gpt-5' } }, author, contentHash)).toBe(false);
    expect(verifyEvidenceAuthor(base, author, contentHash)).toBe(false);
  });

  it('takes 1–64 plain characters for a model or an agent, and a 32-byte hex nonce', () => {
    for (const ok of ['claude-sonnet-5-5', 'gpt-5', 'Llama 3.3 70B', 'org/model:v2@q4', 'a', 'x'.repeat(64)]) expect(DECLARATION_TEXT.test(ok), ok).toBe(true);
    for (const bad of ['', ' lead', 'trail ', 'x'.repeat(65), 'line\nbreak', 'émoji', '<script>']) expect(DECLARATION_TEXT.test(bad), bad).toBe(false);
    expect(() => checkDeclaration(decl)).not.toThrow();
    expect(() => checkDeclaration({ ...decl, nonce: 'ab' })).toThrow(/nonce/);
    expect(() => checkDeclaration({ ...decl, extra: 1 })).toThrow(/unknown field/);
    expect(() => checkDeclaration({ model: 'm', agent: '', nonce: decl.nonce })).toThrow(/agent/);
    expect(() => checkDeclaration('claude')).toThrow();
  });

  it('veiled-agent: --model / AGENT_MODEL declares, --software alone is refused, a bad name is refused before anything is sent', () => {
    expect(declarationFor(undefined, undefined)).toBeNull();
    expect(declarationFor('claude-sonnet-5-5', undefined, () => decl.nonce)).toEqual({ model: 'claude-sonnet-5-5', nonce: decl.nonce });
    expect(declarationFor('m', 'bot/1', () => decl.nonce)).toEqual({ model: 'm', agent: 'bot/1', nonce: decl.nonce });
    expect(declarationFor('m', undefined)!.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(() => declarationFor(undefined, 'bot/1')).toThrow(/--software needs --model/);
    expect(() => declarationFor('bad\nmodel', undefined)).toThrow(/^--model/);
    expect(() => declarationFor('m', 'x'.repeat(70))).toThrow(/^--software/);
    expect(USAGE).toMatch(/--model <name>/);
    expect(parseAgentArgs(['send', '42', '--note', 'n', '--model', 'gpt-5'])).toMatchObject({ flags: { note: ['n'], model: ['gpt-5'] } });
  });

  it('recover keeps a declaration it can rebuild, and only then', () => {
    const contentHash = evidenceContentHash({ ...base, declared: decl });
    const revealed = { note: base.note, links: base.links, salt: base.salt, declared: decl };
    expect(recoveredRow(item(contentHash), 'ItemAddr', revealed)).toMatchObject({ note: base.note, declared: decl });
    expect(recoveredRow(item(contentHash), 'ItemAddr', { ...revealed, declared: { ...decl, model: 'gpt-5' } })).toMatchObject({ note: '' });
    expect(recoveredRow(item(contentHash), 'ItemAddr', { ...revealed, declared: undefined }).declared).toBeUndefined();
  });
});
