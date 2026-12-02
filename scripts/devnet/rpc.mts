// The public devnet RPC rate-limits per IP ("429 Connection rate limits exceeded"), and the running service, the web
// app and these scripts share that IP. web3.js gives up after ~7.5 s of 429s; this connection keeps retrying with
// capped backoff for about a minute before it does.
import { Connection } from '@solana/web3.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function patientFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> {
  const tries = 14;
  for (let i = 0; ; i++) {
    let res: Response | null = null;
    try {
      res = await fetch(input, init);
    } catch (e) {
      if (i >= tries) throw e;
    }
    if (res && ((res.status !== 429 && res.status < 500) || i >= tries)) return res;
    await sleep(Math.min(500 * 2 ** i, 6_000));
  }
}

export function patientConnection(rpc: string): Connection {
  return new Connection(rpc, {
    commitment: 'confirmed', confirmTransactionInitialTimeout: 90_000, disableRetryOnRateLimit: true,
    fetch: patientFetch as unknown as typeof fetch,
  });
}
