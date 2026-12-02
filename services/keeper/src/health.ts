// GET /health on 127.0.0.1:${KEEPER_PORT:-18792}: the keeper's state as JSON (see README "Health"). Always 200 when
// the process answers; `ok` and `warnings` carry the verdict (stale feed, low balance, failed discovery, stuck
// rounds, pause). Nothing else is served.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Health } from './keeper.js';

const json = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x));

export function healthHandler(snapshot: () => Health): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path !== '/health') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(json({ error: 'Not found.' }));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'application/json', allow: 'GET, HEAD' });
      res.end(json({ error: 'Use GET.' }));
      return;
    }
    let body: string;
    try {
      body = json(snapshot());
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(json({ ok: false, error: (e as Error).message }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
