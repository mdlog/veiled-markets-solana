// RPC connections. URLs may embed API keys (Helius): they are never logged (describeConfig logs the host only).
import { Connection, type Commitment } from '@solana/web3.js';

export function makeConnection(url: string, wsUrl?: string, commitment: Commitment = 'confirmed'): Connection {
  return new Connection(url, {
    commitment,
    wsEndpoint: wsUrl,
    confirmTransactionInitialTimeout: 60_000,
    // Bounded per-request time so one stuck call cannot hang a handler.
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }),
  });
}

export interface RpcStatus {
  ok: boolean;
  latencyMs: number | null;
  slot: number | null;
  error?: string;
}

/** getSlot round trip; errors are reduced to a class name (RPC error texts can echo the URL). */
export async function rpcStatus(conn: Pick<Connection, 'getSlot'>): Promise<RpcStatus> {
  const t = performance.now();
  try {
    const slot = await conn.getSlot('confirmed');
    return { ok: true, latencyMs: Math.round(performance.now() - t), slot };
  } catch (e) {
    return { ok: false, latencyMs: null, slot: null, error: (e as Error).name || 'Error' };
  }
}
