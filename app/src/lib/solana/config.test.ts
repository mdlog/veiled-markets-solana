// Config and feature flags: Solana devnet addresses, explorer links and the §4.3 flags.
import { describe, expect, it } from 'vitest';
import { AI_RESOLVER_URL, API_URL, CLUSTER, FEATURES, PMAMM_PROGRAM, RELAYER_URL, TOKEN, TURBO_ORACLE_URL, USDC_MINT, VEILED_PROGRAM } from './config';
import { explorerTx, explorerAddress } from './explorer';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

describe('solana config', () => {
  it('names devnet and base58 program accounts', () => {
    expect(CLUSTER).toBe('devnet');
    expect(VEILED_PROGRAM).toMatch(BASE58);
    expect(USDC_MINT).toMatch(BASE58);
    expect(PMAMM_PROGRAM).toMatch(BASE58);
    expect(TOKEN.USDCX).toBe(3);
  });

  it('calls the services API on this site by default, where the dev, preview and deploy servers proxy /v1', () => {
    expect(API_URL).toBe('');
    expect(RELAYER_URL).toBe(API_URL);
  });

  it('builds Solana Explorer links for devnet', () => {
    expect(explorerTx('abc')).toBe('https://explorer.solana.com/tx/abc?cluster=devnet');
    expect(explorerAddress(VEILED_PROGRAM)).toBe(`https://explorer.solana.com/address/${VEILED_PROGRAM}?cluster=devnet`);
  });
});

describe('FEATURES flags (§4.3)', () => {
  it('enables only pm-AMM on this deployment', () => {
    expect(FEATURES.pmamm).toBe(true);
    for (const [key, value] of Object.entries(FEATURES)) {
      if (key !== 'pmamm') expect(value, key).toBe(false);
    }
  });
});

describe('venue services behind their flags', () => {
  it('has no Turbo oracle or AI resolver URL while those features are off, so no page calls them', () => {
    expect(FEATURES.turbo).toBe(false);
    expect(TURBO_ORACLE_URL).toBe('');
    expect(FEATURES.aiResolver).toBe(false);
    expect(AI_RESOLVER_URL).toBe('');
  });
});
