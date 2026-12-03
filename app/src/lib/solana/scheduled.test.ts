// The Trust page's scheduled change comes from /v1/config `pending_change` (the API reads Config.pending), not from
// the Config account over RPC.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ readConfig: vi.fn() }));
vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof import('./api')>()), ...api }));

import { describeChange, readScheduledChange, whenChange } from './scheduled';

beforeEach(() => api.readConfig.mockReset());

describe('readScheduledChange', () => {
  it("is the API's change, or null when none is pending", async () => {
    api.readConfig.mockResolvedValue({ scheduledChange: { eta: 1_796_300_000, maxFee: 500_000 } });
    expect(await readScheduledChange()).toEqual({ eta: 1_796_300_000, maxFee: 500_000 });
    api.readConfig.mockResolvedValue({ scheduledChange: null });
    expect(await readScheduledChange()).toBeNull();
  });

  it('fails (the page says it could not read it) for an API that does not serve it', async () => {
    api.readConfig.mockResolvedValue({});
    await expect(readScheduledChange()).rejects.toThrow(/does not serve/);
  });
});

describe('describeChange and whenChange', () => {
  it('one line per changed value, and when it can apply', () => {
    expect(describeChange({ eta: 0, maxFee: 500_000, attestationMaxTtl: 600 }, { minFee: 10_000, maxFee: 1_000_000 })).toEqual([
      'relayer fee cap 1.00 USDC → 0.50 USDC',
      'attestation lifetime → 10 min',
    ]);
    expect(describeChange({ eta: 0 }, { minFee: 0, maxFee: 0 })).toEqual(['no value changes']);
    expect(whenChange({ eta: 1_000 }, 2_000)).toMatch(/the admin can apply it now/);
  });
});
