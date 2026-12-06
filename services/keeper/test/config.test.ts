// Env parsing and the keypair reader. Keypairs here are throwaway ones generated into a temp directory.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import { afterAll, describe, expect, test } from 'vitest';
import { ConfigError, DEFAULT_PROGRAM_ID, loadConfig, readKeypair, readTokenFile } from '../src/config.js';

const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;

describe('loadConfig', () => {
  test('defaults', () => {
    const c = loadConfig(env({ KEEPER_KEYPAIR_PATH: '/keys/devnet-keeper.json' }));
    expect(c).toMatchObject({
      rpcUrl: 'https://api.devnet.solana.com', wsUrl: undefined, keypairPath: '/keys/devnet-keeper.json', symbols: null,
      dryRun: false, port: 18792, host: '127.0.0.1', priorityFeeMicroLamports: 10_000, rpcRequestsPer10s: 40, logLevel: 'info',
      graduate: { enabled: true, everySec: 15 },
    });
    expect(c.programId.toBase58()).toBe(DEFAULT_PROGRAM_ID);
    expect(DEFAULT_PROGRAM_ID).toBe('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
  });

  test('parses every variable', () => {
    const c = loadConfig(env({
      RPC_URL: 'https://devnet.helius-rpc.com/?api-key=k', RPC_WS_URL: 'wss://devnet.helius-rpc.com/?api-key=k',
      KEEPER_KEYPAIR_PATH: '/k.json', VENUE_PROGRAM_ID: 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i',
      KEEPER_SYMBOLS: ' SOL, BTC ,SOL', KEEPER_DRY_RUN: '1', KEEPER_PORT: '9000', KEEPER_PRIORITY_FEE: '0',
      KEEPER_RPC_PER_10S: '90', LOG_LEVEL: 'debug', KEEPER_GRADUATE: '1', KEEPER_GRADUATE_EVERY_S: '30',
    }));
    expect(c).toMatchObject({
      rpcUrl: 'https://devnet.helius-rpc.com/?api-key=k', wsUrl: 'wss://devnet.helius-rpc.com/?api-key=k', symbols: ['SOL', 'BTC'],
      dryRun: true, port: 9000, priorityFeeMicroLamports: 0, rpcRequestsPer10s: 90, logLevel: 'debug',
      graduate: { enabled: true, everySec: 30 },
    });
    expect(c.programId.toBase58()).toBe('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
  });

  test('the launch graduation crank is on unless KEEPER_GRADUATE=0', () => {
    for (const off of ['0', 'false', 'no']) {
      expect(loadConfig(env({ KEEPER_KEYPAIR_PATH: '/k.json', KEEPER_GRADUATE: off })).graduate).toEqual({ enabled: false, everySec: 15 });
    }
    expect(loadConfig(env({ KEEPER_KEYPAIR_PATH: '/k.json', KEEPER_GRADUATE: '' })).graduate.enabled).toBe(true);
  });

  test('a dry run needs no keypair; a live run does', () => {
    expect(loadConfig(env({ KEEPER_DRY_RUN: '1' })).keypairPath).toBeUndefined();
    expect(() => loadConfig(env({}))).toThrow(/KEEPER_KEYPAIR_PATH is required/);
  });

  test.each([
    [{ KEEPER_SYMBOLS: 'SOL,S O L' }, /KEEPER_SYMBOLS/],
    [{ KEEPER_SYMBOLS: 'ABCDEFGHIJKLMNOPQ' }, /KEEPER_SYMBOLS/],
    [{ VENUE_PROGRAM_ID: 'not-a-key' }, /VENUE_PROGRAM_ID/],
    [{ KEEPER_PORT: '70000' }, /KEEPER_PORT/],
    [{ KEEPER_PORT: '12ab' }, /KEEPER_PORT/],
    [{ KEEPER_PRIORITY_FEE: '5000000' }, /KEEPER_PRIORITY_FEE/],
    [{ KEEPER_RPC_PER_10S: '500' }, /KEEPER_RPC_PER_10S/],
    [{ RPC_URL: 'ftp://x' }, /RPC_URL must use/],
    [{ RPC_URL: 'nope' }, /RPC_URL is not a URL/],
    [{ KEEPER_DRY_RUN: 'maybe' }, /KEEPER_DRY_RUN/],
    [{ KEEPER_GRADUATE: 'maybe' }, /KEEPER_GRADUATE must be 1 or 0/],
    [{ KEEPER_GRADUATE_EVERY_S: '2' }, /KEEPER_GRADUATE_EVERY_S must be between 5 and 600/],
    [{ KEEPER_GRADUATE_EVERY_S: '15s' }, /KEEPER_GRADUATE_EVERY_S must be an integer/],
  ])('refuses %o', (bad, msg) => {
    expect(() => loadConfig(env({ KEEPER_KEYPAIR_PATH: '/k.json', ...bad }))).toThrow(msg);
  });

  test('an RPC URL with a key is never echoed in an error', () => {
    try {
      loadConfig(env({ KEEPER_KEYPAIR_PATH: '/k.json', RPC_URL: 'ws://host/?api-key=SECRET' }));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as Error).message).not.toContain('SECRET');
    }
  });
});

describe('readKeypair', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keeper-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('reads a Solana CLI keypair file', () => {
    const kp = Keypair.generate();
    const path = join(dir, 'ok.json');
    writeFileSync(path, JSON.stringify([...kp.secretKey]), { mode: 0o600 });
    const warnings: string[] = [];
    expect(readKeypair(path, (m) => warnings.push(m)).publicKey.equals(kp.publicKey)).toBe(true);
    expect(warnings).toEqual([]);
  });

  test('warns when the file is readable by others', () => {
    const path = join(dir, 'open.json');
    writeFileSync(path, JSON.stringify([...Keypair.generate().secretKey]));
    chmodSync(path, 0o644);
    const warnings: string[] = [];
    readKeypair(path, (m) => warnings.push(m));
    expect(warnings[0]).toMatch(/chmod 600/);
  });

  test('refuses malformed files without echoing their content', () => {
    const cases: Array<[string, string, RegExp]> = [
      ['short.json', JSON.stringify([1, 2, 3]), /64 bytes/],
      ['text.json', 'SECRET-not-json', /not a JSON keypair/],
      ['range.json', JSON.stringify(new Array(64).fill(256)), /64 bytes/],
      ['mismatch.json', JSON.stringify([...new Array(32).fill(1), ...Keypair.generate().publicKey.toBytes()]), /does not match/],
    ];
    for (const [name, body, msg] of cases) {
      const path = join(dir, name);
      writeFileSync(path, body, { mode: 0o600 });
      let err: unknown;
      try {
        readKeypair(path);
      } catch (e) {
        err = e;
      }
      expect(err, name).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toMatch(msg);
      expect((err as Error).message).not.toContain('SECRET');
      expect((err as Error).message).not.toContain(dir);
    }
    expect(() => readKeypair(join(dir, 'missing.json'))).toThrow(/not found/);
    expect(() => readKeypair(dir)).toThrow(/not a regular file/);
  });
});

describe('the AI agent (AI_AGENT=1)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keeper-ai-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const base = { KEEPER_KEYPAIR_PATH: '/k.json' };

  test('off by default; on, it needs the judge key and the token file, with local API and resolver defaults', () => {
    expect(loadConfig(env(base)).ai).toEqual({ enabled: false });
    const c = loadConfig(env({ ...base, AI_AGENT: '1', AI_JUDGE_KEYPAIR: '/keys/devnet-ai-judge.json', AI_INTERNAL_TOKEN_FILE: '/run/token' }));
    expect(c.ai).toEqual({
      enabled: true, judgeKeypairPath: '/keys/devnet-ai-judge.json', tokenFile: '/run/token', apiUrl: 'http://127.0.0.1:8787', resolverUrl: 'http://127.0.0.1:18791',
      teamVoterKeypairPaths: [],
    });
    const urls = loadConfig(env({
      ...base, AI_AGENT: '1', AI_JUDGE_KEYPAIR: '/j.json', AI_INTERNAL_TOKEN_FILE: '/t', VEILED_API_URL: 'https://api.example/', AI_RESOLVER_URL: 'http://127.0.0.1:9000',
    }));
    expect(urls.ai).toMatchObject({ apiUrl: 'https://api.example/', resolverUrl: 'http://127.0.0.1:9000' });
    expect(() => loadConfig(env({ ...base, AI_AGENT: '1', AI_INTERNAL_TOKEN_FILE: '/t' }))).toThrow(/AI_JUDGE_KEYPAIR is required/);
    expect(() => loadConfig(env({ ...base, AI_AGENT: '1', AI_JUDGE_KEYPAIR: '/j.json' }))).toThrow(/AI_INTERNAL_TOKEN_FILE is required/);
    expect(() => loadConfig(env({ ...base, AI_AGENT: '1', AI_JUDGE_KEYPAIR: '/j.json', AI_INTERNAL_TOKEN_FILE: '/t', VEILED_API_URL: 'ftp://x' }))).toThrow(/VEILED_API_URL/);
    expect(() => loadConfig(env({ ...base, AI_AGENT: 'maybe' }))).toThrow(/AI_AGENT/);
    // The team voters' key files: comma-separated, at most three, each once.
    const ai = { ...base, AI_AGENT: '1', AI_JUDGE_KEYPAIR: '/j.json', AI_INTERNAL_TOKEN_FILE: '/t' };
    const team = loadConfig(env({ ...ai, TEAM_VOTER_KEYPAIRS: ' /s/v1.json, /s/v2.json,,/s/v3.json ' })).ai;
    expect(team.enabled && team.teamVoterKeypairPaths).toEqual(['/s/v1.json', '/s/v2.json', '/s/v3.json']);
    expect(() => loadConfig(env({ ...ai, TEAM_VOTER_KEYPAIRS: '/a,/b,/c,/d' }))).toThrow(/at most 3/);
    expect(() => loadConfig(env({ ...ai, TEAM_VOTER_KEYPAIRS: '/a,/a' }))).toThrow(/twice/);
  });

  test('readKeypair names the variable it was given; readTokenFile never echoes the token', () => {
    expect(() => readKeypair(join(dir, 'missing.json'), () => {}, 'AI_JUDGE_KEYPAIR')).toThrow(/^AI_JUDGE_KEYPAIR: file not found/);
    const ok = join(dir, 'token');
    writeFileSync(ok, 'SECRET-token-0123456789\n', { mode: 0o600 });
    expect(readTokenFile(ok, 'AI_INTERNAL_TOKEN_FILE')).toBe('SECRET-token-0123456789');
    const short = join(dir, 'short');
    writeFileSync(short, 'SECRET', { mode: 0o600 });
    for (const path of [short, join(dir, 'missing')]) {
      let err: unknown;
      try {
        readTokenFile(path, 'AI_INTERNAL_TOKEN_FILE');
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toMatch(/^AI_INTERNAL_TOKEN_FILE/);
      expect((err as Error).message).not.toContain('SECRET');
    }
  });
});
