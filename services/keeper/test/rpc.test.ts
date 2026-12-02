// The request budget and the 429 backoff, with a fake fetch, clock and sleep. No network.
import { describe, expect, test } from 'vitest';
import { memoryLogger } from '../src/log.js';
import { RequestBudget, politeFetch } from '../src/rpc.js';

function fakeTime() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    clock: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
    advance: (ms: number) => (t += ms),
  };
}

const res = (status: number, headers: Record<string, string> = {}) => new Response(status === 200 ? '{"ok":1}' : 'slow down', { status, headers });

describe('RequestBudget', () => {
  test('lets `max` requests through per window, then waits for the oldest to age out', async () => {
    const time = fakeTime();
    const b = new RequestBudget(3, 10_000, time.clock, time.sleep);
    await b.take();
    time.advance(1_000);
    await b.take();
    await b.take();
    expect(time.sleeps).toEqual([]);
    expect(b.used()).toBe(3);
    await b.take(); // the first stamp (t = 0) ages out at t = 10,000
    expect(time.clock()).toBeGreaterThanOrEqual(10_000);
    expect(time.sleeps).toHaveLength(1);
    expect(b.used()).toBe(3);
  });

  test('refuses a non-positive budget', () => {
    expect(() => new RequestBudget(0)).toThrow(RangeError);
  });
});

describe('politeFetch', () => {
  test('backs off on 429, honouring Retry-After, and returns the first good response', async () => {
    const time = fakeTime();
    const replies = [res(429, { 'retry-after': '3' }), res(429), res(200)];
    let calls = 0;
    let limited = 0;
    const f = politeFetch({
      budget: new RequestBudget(100, 10_000, time.clock, time.sleep),
      fetchImpl: (async () => replies[calls++]!) as typeof fetch,
      sleep: time.sleep,
      log: memoryLogger(),
      onRateLimited: () => limited++,
    });
    const r = await f('https://rpc.example', { method: 'POST', body: '{}' });
    expect(r.status).toBe(200);
    expect(calls).toBe(3);
    expect(limited).toBe(2);
    expect(time.sleeps).toEqual([3_000, 1_000]);
  });

  test('gives up after a bounded number of retries and returns the last 429', async () => {
    const time = fakeTime();
    let calls = 0;
    const f = politeFetch({
      budget: new RequestBudget(100, 10_000, time.clock, time.sleep),
      fetchImpl: (async () => {
        calls++;
        return res(429);
      }) as typeof fetch,
      sleep: time.sleep,
      maxRetries: 4,
    });
    const r = await f('https://rpc.example');
    expect(r.status).toBe(429);
    expect(calls).toBe(5);
    expect(time.sleeps).toEqual([500, 1_000, 2_000, 4_000]);
  });

  test('retries network errors a bounded number of times, then throws', async () => {
    const time = fakeTime();
    let calls = 0;
    const f = politeFetch({
      budget: new RequestBudget(100, 10_000, time.clock, time.sleep),
      fetchImpl: (async () => {
        calls++;
        throw new Error('ECONNRESET');
      }) as typeof fetch,
      sleep: time.sleep,
      maxRetries: 2,
    });
    await expect(f('https://rpc.example')).rejects.toThrow('ECONNRESET');
    expect(calls).toBe(3);
  });

  test('a 400 is returned at once (not a rate limit)', async () => {
    const time = fakeTime();
    let calls = 0;
    const f = politeFetch({
      budget: new RequestBudget(100, 10_000, time.clock, time.sleep),
      fetchImpl: (async () => {
        calls++;
        return res(400);
      }) as typeof fetch,
      sleep: time.sleep,
    });
    expect((await f('https://rpc.example')).status).toBe(400);
    expect(calls).toBe(1);
  });

  test('every attempt takes a budget slot', async () => {
    const time = fakeTime();
    const budget = new RequestBudget(2, 10_000, time.clock, time.sleep);
    const replies = [res(429), res(200), res(200)];
    let calls = 0;
    const f = politeFetch({ budget, fetchImpl: (async () => replies[calls++]!) as typeof fetch, sleep: time.sleep, baseDelayMs: 1 });
    await f('https://rpc.example');
    expect(budget.used()).toBe(2);
    await f('https://rpc.example'); // the third request waits for a slot
    expect(time.clock()).toBeGreaterThanOrEqual(10_000);
  });
});
