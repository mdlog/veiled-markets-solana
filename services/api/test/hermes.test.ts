import { describe, expect, it } from 'vitest';
import { HermesStream, parseHermesEvent } from '../src/venue/hermes.js';

const SOL = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
const BTC = 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43';
const KEY = 'test-pyth-key-not-real';

const event = (id: string, price: string, publishTime: number) =>
  `data: ${JSON.stringify({ binary: { encoding: 'base64', data: ['AA=='] }, parsed: [{ id, price: { price, conf: '1200', expo: -8, publish_time: publishTime } }] })}\n\n`;

/** A fetch whose stream body sends `chunks`, then stays open until the request is aborted. */
function streamFetch(chunks: string[], calls: { url: string; headers: Record<string, string> }[], status = 200) {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string> });
    if (status !== 200) return new Response('unauthorized', { status });
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const x of chunks) c.enqueue(enc.encode(x));
        init.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as unknown as typeof fetch;
}

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('parseHermesEvent', () => {
  it('reads every parsed price, with the id lowercased and without 0x', () => {
    const data = JSON.stringify({ parsed: [{ id: `0x${SOL.toUpperCase()}`, price: { price: '6689405509', conf: '3100000', expo: -8, publish_time: 1796384953 } }] });
    expect(parseHermesEvent(data)).toEqual([{ id: SOL, price: 6689405509n, conf: 3100000n, expo: -8, publishTime: 1796384953 }]);
  });

  it('skips what is not a price update', () => {
    expect(parseHermesEvent('not json')).toEqual([]);
    expect(parseHermesEvent(JSON.stringify({ parsed: [{ id: SOL }] }))).toEqual([]);
    expect(parseHermesEvent(JSON.stringify({}))).toEqual([]);
  });
});

describe('HermesStream', () => {
  it('streams the feeds with the key as a bearer token and keeps the latest price of each', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const now = 1_796_385_000;
    const half = event(SOL, '6600000000', now - 2);
    const s = new HermesStream({
      url: 'https://hermes.example',
      apiKey: KEY,
      feedIds: async () => [SOL, `0x${BTC}`],
      fetchImpl: streamFetch([half.slice(0, 40), half.slice(40), event(BTC, '5098215891200', now - 1), event(SOL, '6610000000', now)], calls),
    });
    s.start();
    await until(() => s.latest(SOL, now)?.price === 6610000000n);
    expect(s.latest(BTC, now)).toEqual({ price: 5098215891200n, conf: 1200n, expo: -8, publishTime: now - 1 });
    expect(s.latest(`0x${SOL.toUpperCase()}`, now)?.publishTime).toBe(now);
    expect(calls[0]!.url).toBe(`https://hermes.example/v2/updates/price/stream?ids[]=${SOL}&ids[]=${BTC}&parsed=true&encoding=base64&ignore_invalid_price_ids=true`);
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    await s.stop();
  });

  it('answers null for a price older than maxAgeSec, and for a feed it never saw', async () => {
    const now = 1_796_385_000;
    const s = new HermesStream({ url: 'https://h', apiKey: KEY, feedIds: async () => [SOL], maxAgeSec: 10, fetchImpl: streamFetch([event(SOL, '1', now - 30)], []) });
    s.start();
    await until(() => s.latest(SOL, now - 30) !== null);
    expect(s.latest(SOL, now)).toBeNull();
    expect(s.latest(BTC, now)).toBeNull();
    await s.stop();
  });

  it('retries after a refusal, and its log never carries the key', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const logged: string[] = [];
    const ok = streamFetch([event(SOL, '7', 100)], calls);
    const refused = streamFetch([], calls, 401);
    let n = 0;
    const s = new HermesStream({
      url: 'https://h',
      apiKey: KEY,
      feedIds: async () => [SOL],
      retryMs: [1],
      log: { warn: (o, m) => logged.push(JSON.stringify(o) + m), info: (o, m) => logged.push(JSON.stringify(o) + m) },
      fetchImpl: ((u: string, i: RequestInit) => (n++ === 0 ? refused(u, i) : ok(u, i))) as typeof fetch,
    });
    s.start();
    await until(() => s.latest(SOL, 100) !== null);
    expect(calls.length).toBe(2);
    expect(logged.some((l) => l.includes('401'))).toBe(true);
    expect(logged.join('\n')).not.toContain(KEY);
    await s.stop();
  });

  it('does not connect without feeds, and stop() ends the loop', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const s = new HermesStream({ url: 'https://h', apiKey: KEY, feedIds: async () => [], retryMs: [1], fetchImpl: streamFetch([], calls) });
    s.start();
    await new Promise((r) => setTimeout(r, 30));
    await s.stop();
    expect(calls).toHaveLength(0);
  });
});
