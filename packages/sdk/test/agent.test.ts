// The evidence agent's pure parts: its command line, its settings, and the prover files it fetches and checks.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTO_DEPOSIT, DEFAULT_API, DEFAULT_RPC, USAGE, autoDeposit, configFromEnv, parseAgentArgs, privateCover, recoveredRow } from '../src/agent/agent.js';
import { KIND, USDC_ASSET } from '../src/constants.js';
import type { OwnedNote } from '../src/wallet.js';
import { type EvidenceItem, evidenceContentHash } from '../src/venue/evidence.js';
import { SPEND_ARTIFACTS, loadProverFiles } from '../src/agent/artifacts.js';

describe('veiled-agent', () => {
  it('parses a command, its arguments and repeatable flags', () => {
    expect(parseAgentArgs(['send', '42', '--note', 'a fact', '--link', 'https://a.example', '--link', 'https://b.example'])).toEqual({
      cmd: 'send', args: ['42'], flags: { note: ['a fact'], link: ['https://a.example', 'https://b.example'] },
    });
    expect(parseAgentArgs([])).toEqual({ cmd: 'help', args: [], flags: {} });
    expect(parseAgentArgs(['claim'])).toEqual({ cmd: 'claim', args: [], flags: {} });
  });

  it('reads its settings from the environment, with devnet defaults', () => {
    const d = configFromEnv({});
    expect(d).toMatchObject({ api: DEFAULT_API, rpc: DEFAULT_RPC });
    expect(d.keypair).toBeUndefined();
    expect(d.dir).toMatch(/\.veiled-agent$/);
    expect(configFromEnv({ VEILED_API: 'http://127.0.0.1:8787/', DEVNET_RPC: 'http://rpc', AGENT_KEYPAIR: '/k.json', AGENT_DIR: '/a' }))
      .toEqual({ api: 'http://127.0.0.1:8787', rpc: 'http://rpc', keypair: '/k.json', dir: '/a' });
    expect(configFromEnv({ AGENT_MODEL: 'claude-sonnet-5-5', AGENT_SOFTWARE: 'my-agent/1.2' })).toMatchObject({ model: 'claude-sonnet-5-5', software: 'my-agent/1.2' });
    // SOLANA_RPC wins over DEVNET_RPC.
    expect(configFromEnv({ SOLANA_RPC: 'http://s', DEVNET_RPC: 'http://d' }).rpc).toBe('http://s');
  });

  it('recover: rebuilds a sent.json row from an item account, keeping only a text that hashes to the committed hash', () => {
    const content = { market: '42', note: 'a dated, sourced fact', links: ['https://a.example/1'], salt: 'ab'.repeat(32) };
    const item: EvidenceItem = {
      itemId: 7n, marketId: 42n, index: 3, contentHash: evidenceContentHash(content), committedSlot: 1n, committedAt: 1_796_000_000n,
      stake: 1_000_000n, verdict: 0, judged: false, delta: [0n, 0n, 0n, 0n], pRefresh: [0, 0, 0, 0], pAfter: [0, 0, 0, 0],
      receiptHash: new Uint8Array(32), claimed: false, bump: 255, prepaid: 0n,
    };
    const revealed = { note: content.note, links: content.links, salt: content.salt };
    expect(recoveredRow(item, 'ItemAddr', revealed, 'sig')).toEqual({
      marketId: '42', itemId: '7', item: 'ItemAddr', contentHash: Buffer.from(item.contentHash).toString('hex'),
      note: content.note, links: content.links, salt: content.salt, tx: 'sig', at: new Date(1_796_000_000_000).toISOString(), recovered: true,
    });
    // An altered text, a wrong salt or no text yet (before the cutoff): the chain's fields only.
    for (const r of [{ ...revealed, note: 'altered' }, { ...revealed, salt: 'cd'.repeat(32) }, null]) {
      expect(recoveredRow(item, 'ItemAddr', r)).toMatchObject({ marketId: '42', itemId: '7', note: '', links: [], salt: '', tx: '', recovered: true });
    }
    expect(USAGE).toMatch(/veiled-agent recover/);
    expect(parseAgentArgs(['recover'])).toEqual({ cmd: 'recover', args: [], flags: {} });
  });

  it('spends two private notes before it asks for a public deposit', () => {
    const note = (amount: bigint, index: number, tree = 0, extra: Partial<OwnedNote> = {}) =>
      ({ kind: KIND.USDC, asset: USDC_ASSET, sub: 0, amount, tree, index, status: 'unspent', ...extra }) as unknown as OwnedNote;
    const send = 5_102_580n; // a 5 mUSDC stake and its relayer fee
    // One deposit of 10, two sends: each leaves a change note below a stake.
    const change = 10_000_000n - send;
    const two = privateCover([note(change, 1), note(change, 2)], send);
    expect(two.status).toBe('ready');
    expect(two.status === 'ready' && two.notes.map((n) => n.index)).toEqual([1, 2]);
    // A single note that covers is preferred, the smallest one.
    const one = privateCover([note(change, 1), note(20_000_000n, 2), note(6_000_000n, 3)], send);
    expect(one.status === 'ready' && one.notes.map((n) => n.index)).toEqual([3]);
    // A deposit is needed only when the balance is short, or spread wider than one action spends.
    expect(privateCover([note(change, 1)], send).status).toBe('insufficient');
    expect(privateCover([note(2_000_000n, 1), note(2_000_000n, 2), note(2_000_000n, 3)], send).status).toBe('split');
    expect(privateCover([note(change, 1, 0), note(change, 2, 1)], send).status).toBe('split');
    // Spent notes, other classes and the founder LP class do not count.
    expect(privateCover([note(change, 1), note(change, 2, 0, { status: 'spent' } as Partial<OwnedNote>)], send).status).toBe('insufficient');
    expect(privateCover([note(change, 1), note(change, 2, 0, { kind: KIND.SHARES } as Partial<OwnedNote>)], send).status).toBe('insufficient');
  });

  it('deposits enough for several sends, or what the wallet can spare for this one', () => {
    const send = 5_102_580n;
    expect(autoDeposit(send, 1_000_000_000n)).toBe(AUTO_DEPOSIT);
    expect(autoDeposit(send, 10_000_000n)).toBe(6_000_000n);
    expect(autoDeposit(send, 5_000_000n)).toBeNull();
    expect(autoDeposit(80_100_000n, 1_000_000_000n)).toBe(81_000_000n);
    // A send's balance after one auto deposit: nine 5 mUSDC items before the next deposit, not one.
    let left = AUTO_DEPOSIT;
    let sends = 0;
    while (left >= send) { left -= send; sends++; }
    expect(sends).toBe(9);
  });

  it('pins the ceremony files the site serves (app/public/zk/MANIFEST.json)', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../../app/public/zk/MANIFEST.json', import.meta.url), 'utf8')) as { sha256: Record<string, string> };
    expect(SPEND_ARTIFACTS.wasm.sha256).toBe(manifest.sha256['spend_v2.wasm']);
    expect(SPEND_ARTIFACTS.zkey.sha256).toBe(manifest.sha256['spend_v2_final.zkey']);
  });

  it('keeps a prover file whose hash matches and refuses a download whose hash does not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'veiled-agent-'));
    const urls: string[] = [];
    const bad = (async (url: string) => {
      urls.push(url);
      return new Response(new Uint8Array([1, 2, 3]));
    }) as unknown as typeof fetch;
    await expect(loadProverFiles('https://site.example/', dir, { fetch: bad })).rejects.toThrow(/refused/);
    expect(urls).toEqual(['https://site.example/zk/spend_v2.wasm']);
    // Files already cached with the right hash (the repository's copies) are not fetched again.
    const wasm = readFileSync(new URL('../../../app/public/zk/spend_v2.wasm', import.meta.url));
    const zkey = readFileSync(new URL('../../../app/public/zk/spend_v2_final.zkey', import.meta.url));
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(SPEND_ARTIFACTS.wasm.sha256);
    writeFileSync(join(dir, 'spend_v2.wasm'), wasm);
    writeFileSync(join(dir, 'spend_v2_final.zkey'), zkey);
    const none = (async () => { throw new Error('no fetch expected'); }) as unknown as typeof fetch;
    expect(await loadProverFiles('https://site.example', dir, { fetch: none })).toEqual({
      wasmUrl: join(dir, 'spend_v2.wasm'), zkeyUrl: join(dir, 'spend_v2_final.zkey'),
    });
    rmSync(dir, { recursive: true, force: true });
  });
});
