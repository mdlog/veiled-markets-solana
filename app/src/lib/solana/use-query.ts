// A minimal stand-in for the query hook the ported pages were written against (TanStack Query on web).
//
// NEAR-origin: web's useQuery from @tanstack/react-query. This app has no query library, so this keeps the same call
// shape (key, fetch function, options) and the result fields the pages read, with a cache keyed by the query key.

import { useCallback, useEffect, useState } from 'react';

const cache = new Map<string, { at: number; value: unknown }>();

export interface UseQueryResult<T> {
  data: T | undefined;
  isLoading: boolean;
  isSuccess: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

export function useQuery<T>(
  key: readonly unknown[],
  fn: () => Promise<T>,
  opts: { enabled?: boolean; staleTime?: number } = {},
): UseQueryResult<T> {
  const id = JSON.stringify(key);
  const [data, setData] = useState<T | undefined>(() => cache.get(id)?.value as T | undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(opts.enabled !== false && data === undefined);
  const [tick, setTick] = useState(0);
  const refetch = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (opts.enabled === false) return;
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < (opts.staleTime ?? 0)) {
      setData(hit.value as T);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    fn().then(
      (v) => {
        if (!live) return;
        cache.set(id, { at: Date.now(), value: v });
        setData(v);
        setError(null);
      },
      (e) => live && setError(e),
    ).finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // `fn` is rebuilt each render on purpose; the key decides when to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick, opts.enabled]);
  return { data, isLoading: loading, isSuccess: data !== undefined && !error, isError: !!error, error, refetch };
}
