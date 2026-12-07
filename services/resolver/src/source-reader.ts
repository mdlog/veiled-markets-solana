// Copied from backend/src/source-reader.ts (pre-hackathon NEAR code).
// How Veiled Markets reads a market's resolution source. The AI resolver reads it this way at resolution, and the
// source check (/check-source) reads it the same way before a market is created, so both see the same text.
//
// - http or https on the default ports only (sourceUrl), and every hop's host must resolve to public addresses only;
// - the connection goes to exactly the addresses that passed that check: there is no second DNS lookup, so a host
//   cannot switch to a private address between the check and the connection;
// - at most 3 redirects, 10 seconds a request and 15 seconds for the whole read (DNS included), 1 MB; the model gets
//   htmlToText of the body, first 20,000 characters.
import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, fetch } from 'undici';
import { htmlToText, isPrivateAddress, sha256Hex, sourceUrl } from './net-utils.js';

export const SOURCE_CHARS = 20_000;
export const SOURCE_BYTES = 1_000_000;
export const SOURCE_UA = 'VeiledMarkets-AIResolver/1.0';
export const TIMEOUT_MS = 10_000;
export const TOTAL_MS = 15_000;
export const MAX_REDIRECTS = 3;

export type ResolveHost = (host: string) => Promise<string[]>;

export interface ReaderDeps {
  resolveHost: ResolveHost;
  allowAddress(ip: string): boolean;
}

export const defaultReaderDeps: ReaderDeps = {
  resolveHost: async host => (await lookup(host, { all: true })).map(a => a.address),
  allowAddress: ip => !isPrivateAddress(ip),
};

/**
 * `text` with every surrogate half that has no partner replaced by U+FFFD. A lone half is not text: JSON carries it as
 * an escape the model API refuses (HTTP 400), so one in a page, a note or a file would fail every call that shows it.
 */
export function wellFormed(text: string): string {
  return text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
}

/** The first `max` characters of `text`, never ending inside a surrogate pair. */
export function cutChars(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

/** DNS answers that say the name does not exist; any other lookup failure may pass. */
const NO_SUCH_HOST = new Set(['ENOTFOUND', 'ENODATA', 'EAI_NONAME', 'EAI_NODATA']);

export class SourceFetchError extends Error {
  constructor(readonly problem: 'private_address' | 'fetch_failed', message: string) {
    super(message);
    this.name = 'SourceFetchError';
  }
}

/**
 * At most `max` lookups of `resolveHost` pending at once, counted until each one settles, even after its caller gave
 * up at the deadline. dns.lookup runs on libuv's small thread pool, which the voting loop needs too, so the public
 * source check must not be able to fill it with lookups of hosts whose DNS never answers.
 */
export function limitLookups(resolveHost: ResolveHost, max: number): ResolveHost {
  let pending = 0;
  return async host => {
    if (pending >= max) throw new SourceFetchError('fetch_failed', 'too many sources are being looked up right now; try again in a few seconds');
    pending++;
    try {
      return await resolveHost(host);
    } finally {
      pending--;
    }
  };
}

/** A `lookup` for net/tls.connect that answers only `host`, and only with the addresses already vetted for it. */
export function pinnedLookup(host: string, addresses: string[]): LookupFunction {
  const want = host.replace(/^\[|\]$/g, '').toLowerCase();
  const all = addresses.map(address => ({ address, family: isIP(address) }));
  return (hostname, options, callback) => {
    const notFound = (why: string) => callback(Object.assign(new Error(why), { code: 'ENOTFOUND' }), '', 0);
    if (hostname.replace(/^\[|\]$/g, '').toLowerCase() !== want) return notFound(`not a vetted host: ${hostname}`);
    const f = options?.family;
    const family = f === 'IPv4' ? 4 : f === 'IPv6' ? 6 : Number(f) || 0;
    const usable = family ? all.filter(a => a.family === family) : all;
    if (!usable.length) return notFound(`no IPv${family} address vetted for ${hostname}`);
    if (options?.all) return callback(null, usable);
    callback(null, usable[0].address, usable[0].family);
  };
}

const TOO_SLOW = `the source did not answer in time (${TIMEOUT_MS / 1000} seconds a request, ${TOTAL_MS / 1000} in all)`;

function describe(e: unknown): string {
  const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string; name?: string } };
  if (err?.name === 'TimeoutError' || err?.cause?.name === 'TimeoutError') return TOO_SLOW;
  const why = err?.cause?.code ?? err?.cause?.message ?? err?.message ?? 'unknown error';
  return `the source could not be fetched (${why})`;
}

/** `p`, or a TOO_SLOW SourceFetchError once `deadline` (ms since the epoch) passes. `p` itself is not stopped. */
function beforeDeadline<T>(p: Promise<T>, deadline: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SourceFetchError('fetch_failed', TOO_SLOW)), Math.max(0, deadline - Date.now()));
    p.then(
      value => (clearTimeout(timer), resolve(value)),
      error => (clearTimeout(timer), reject(error)),
    );
  });
}

/**
 * Fetches a public page: every hop's host must resolve to public addresses only; at most 3 redirects and 1 MB; each
 * request stops after 10 seconds and the whole read, DNS and redirects included, at `deadline`.
 */
export async function fetchSource(
  url: URL,
  deps: ReaderDeps = defaultReaderDeps,
  hops = 0,
  deadline = Date.now() + TOTAL_MS,
): Promise<{ final: URL; status: number; body: Buffer; truncated?: true }> {
  if (Date.now() >= deadline) throw new SourceFetchError('fetch_failed', TOO_SLOW);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await beforeDeadline(deps.resolveHost(host), deadline);
    } catch (e) {
      if (e instanceof SourceFetchError) throw e;
      // "Could not be found" is final (mayReadLater); a resolver that did not answer or failed for now is not.
      const code = (e as NodeJS.ErrnoException | null)?.code;
      if (typeof code === 'string' && !NO_SUCH_HOST.has(code)) {
        throw new SourceFetchError('fetch_failed', `the source's host ${host} could not be looked up just now (${code.slice(0, 24)})`);
      }
      throw new SourceFetchError('fetch_failed', `the source's host ${host} could not be found`);
    }
  }
  if (!addresses.length || addresses.some(a => !deps.allowAddress(a))) {
    throw new SourceFetchError('private_address', 'the source resolves to a private address');
  }
  const agent = new Agent({ connect: { lookup: pinnedLookup(host, addresses) } });
  try {
    let res: Awaited<ReturnType<typeof fetch>>;
    try {
      res = await fetch(url, {
        dispatcher: agent,
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT_MS, deadline - Date.now()))),
        headers: { 'user-agent': SOURCE_UA, accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' },
      });
    } catch (e) {
      throw new SourceFetchError('fetch_failed', describe(e));
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      let next: URL | null = null;
      try {
        next = sourceUrl(new URL(location, url).toString());
      } catch {
        next = null;
      }
      if (!next || hops >= MAX_REDIRECTS) throw new SourceFetchError('fetch_failed', 'the source redirects somewhere it may not be fetched');
      return await fetchSource(next, deps, hops + 1, deadline);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    try {
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > SOURCE_BYTES) {
          truncated = true;
          break;
        }
        chunks.push(Buffer.from(chunk));
      }
    } catch (e) {
      throw new SourceFetchError('fetch_failed', describe(e));
    }
    return { final: url, status: res.status, body: Buffer.concat(chunks), ...(truncated ? { truncated: true as const } : {}) };
  } finally {
    agent.destroy().catch(() => {});
  }
}

/**
 * The OutLayer call that read the source inside OutLayer's TEE (outlayer.ts), when it was not read on this server. Its
 * input and output are kept as they were sent: the call's attestation holds the SHA-256 of both.
 */
export interface OutLayerRead {
  api: string;
  project: string;
  version_key?: string;
  call_id: string;
  attestation_url: string | null;
  compute_cost: string | null;
  time_ms: number | null;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
}

export interface Source {
  url: string;
  final_url?: string;
  status?: number;
  sha256?: string;
  bytes?: number;
  fetched_at: string;
  error?: string;
  outlayer?: OutLayerRead;
}

/** The text the model is given: the body without markup, first 20,000 characters. */
export const sourceTextOf = (body: Buffer): string => cutChars(wellFormed(htmlToText(body.toString('utf8'))), SOURCE_CHARS);

/**
 * Whether a read that failed may succeed when tried again soon: no answer in time, a network error, or HTTP 408, 425,
 * 429 or 5xx. Anything else will not change by waiting: another 4xx (the site refuses the reader), a host that does
 * not exist, a private address, a redirect out of bounds, or text that is not a public URL at all (`source` null).
 */
export function mayReadLater(source: Source | null): boolean {
  if (!source || source.error === undefined) return false;
  const status = source.status ?? Number(/^HTTP (\d{3})$/.exec(source.error)?.[1]);
  if (!Number.isNaN(status)) return status === 408 || status === 425 || status === 429 || status >= 500;
  return !/private address|redirects somewhere|could not be found/.test(source.error);
}

/**
 * Reads a public page. `sourceText` is what a vote or a review is given (the first 20,000 characters without markup);
 * `fullText` is the whole of it (of at most 1 MB of body), which the evidence judge cuts its own excerpt from
 * (page-excerpt.ts). Both are absent when the page could not be read. `truncated`: the page is longer than that 1 MB,
 * so the end of `fullText` is not the page's end.
 */
export async function readSource(
  text: string,
  deps: ReaderDeps = defaultReaderDeps,
  fetchImpl: typeof fetchSource = fetchSource,
): Promise<{ source: Source | null; sourceText: string | null; fullText?: string; truncated?: true }> {
  const url = sourceUrl(text);
  if (!url) return { source: null, sourceText: null };
  const fetched_at = new Date().toISOString();
  try {
    const { final, status, body, truncated } = await fetchImpl(url, deps);
    const source: Source = { url: url.toString(), final_url: final.toString(), status, sha256: sha256Hex(body), bytes: body.length, fetched_at };
    if (status >= 400) return { source: { ...source, error: `HTTP ${status}` }, sourceText: null };
    const fullText = wellFormed(htmlToText(body.toString('utf8')));
    return { source, sourceText: cutChars(fullText, SOURCE_CHARS), fullText, ...(truncated ? { truncated: true as const } : {}) };
  } catch (e) {
    return { source: { url: url.toString(), fetched_at, error: (e as Error).message }, sourceText: null };
  }
}
