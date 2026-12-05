// Config and feature flags: Solana devnet addresses, explorer links and the §4.3 flags.
import { describe, expect, it } from 'vitest';
import { AI_RESOLVER_URL, AI_VOTER, API_URL, BUILDABLE_FEATURES, CLUSTER, FEATURES, KIND, PMAMM_PROGRAM, RELAYER_URL, TOKEN, TURBO_ORACLE_URL, USDC_MINT, VEILED_PROGRAM, parseFeatures } from './config';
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
  it('turns nothing on when the build lists nothing, pm-AMM included (sunset 3 Dec)', () => {
    for (const [key, value] of Object.entries(FEATURES)) expect(value, key).toBe(false);
  });
});

describe('VITE_FEATURES', () => {
  it('keeps every venue flag off when the build lists nothing', () => {
    for (const value of [undefined, null, '', ' , ']) {
      const f = parseFeatures(value);
      expect(f.pmamm).toBe(false);
      for (const flag of BUILDABLE_FEATURES) expect(f[flag], flag).toBe(false);
    }
  });

  it('turns on the listed venue flags, trimming spaces', () => {
    const f = parseFeatures(' pmamm, venueMarkets, create ,liquidity,resolution,committee, governance, turbo,parlays, aiResolver, evidence, launches');
    for (const flag of BUILDABLE_FEATURES) expect(f[flag], flag).toBe(true);
    expect(parseFeatures('venueMarkets').pmamm).toBe(false);
  });

  it('shows the Govern page only when the build names it, and only with the committee it serves', () => {
    expect(parseFeatures('venueMarkets,resolution,committee').governance).toBe(false);
    expect(parseFeatures('venueMarkets,resolution,committee').committee).toBe(true);
    expect(parseFeatures('governance').governance).toBe(false);
    expect(parseFeatures('committee,governance').governance).toBe(true);
  });

  it('turns on only what is listed', () => {
    const f = parseFeatures('venueMarkets,resolution');
    expect(f.venueMarkets).toBe(true);
    expect(f.resolution).toBe(true);
    expect(f.create).toBe(false);
    expect(f.liquidity).toBe(false);
    expect(f.committee).toBe(false);
  });

  it('turns on turbo and parlays when listed', () => {
    const f = parseFeatures('turbo,parlays');
    expect(f.turbo).toBe(true);
    expect(f.parlays).toBe(true);
    expect(f.venueMarkets).toBe(false);
  });

  it('turns on the AI resolver when listed (drafting still shows only when its /health says a model key is set)', () => {
    const f = parseFeatures('aiResolver');
    expect(f.aiResolver).toBe(true);
    expect(f.create).toBe(false);
  });

  it('turns on evidence pots when listed, alone', () => {
    const f = parseFeatures('evidence');
    expect(f.evidence).toBe(true);
    expect(f.venueMarkets).toBe(false);
    expect(parseFeatures('venueMarkets').evidence).toBe(false);
  });

  it('turns on the launches section when listed, alone', () => {
    expect(parseFeatures('launches').launches).toBe(true);
    expect(parseFeatures('launches').turbo).toBe(false);
    expect(parseFeatures('venueMarkets,turbo').launches).toBe(false);
  });

  it('cannot turn on proposals, and ignores unknown names', () => {
    const f = parseFeatures('proposals,nonsense,VENUEMARKETS');
    expect(f.turbo).toBe(false);
    expect(f.parlays).toBe(false);
    expect(f.proposals).toBe(false);
    expect(f.venueMarkets).toBe(false);
    expect('nonsense' in f).toBe(false);
  });

  it('returns a fresh object and leaves the defaults alone', () => {
    const a = parseFeatures('create');
    expect(a).not.toBe(parseFeatures('create'));
    expect(parseFeatures('').create).toBe(false);
  });

  it('numbers venue shares as kind 6 and LP as kind 3', () => {
    expect(KIND.VENUE_SHARE).toBe(6);
    expect(KIND.EVIDENCE).toBe(7);
    expect(KIND.LP).toBe(3);
  });
});

describe('the AI resolver key', () => {
  it('names no AI voter unless the build sets VITE_AI_VOTER', () => {
    expect(AI_VOTER).toBe('');
  });
});

describe('venue services behind their flags', () => {
  it('has no Turbo oracle (turbo reads the API) and no AI resolver URL while that feature is off', () => {
    expect(TURBO_ORACLE_URL).toBe('');
    expect(FEATURES.aiResolver).toBe(false);
    expect(AI_RESOLVER_URL).toBe('');
  });
});
