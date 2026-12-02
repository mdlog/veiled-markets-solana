// Which private engine runs: the real one (proofs to the services relayer, notes from the indexer) or the demo pool
// (the same keys, notes and proofs, against an in-browser stand-in for the program).
//
// NEAR-origin: web/src/private/{mode-core.ts, mode.ts, current-mode.ts}. VITE_PRIVATE_ENGINE=auto (the default) uses
// the real engine as soon as the API says the program is deployed and the relayer is on. The app reads the mode once
// and caches it, like the NEAR app's `cachedView`.
import { useEffect, useState } from 'react';
import { mockChain } from './mock/chain';
import { mockConfig } from './mock/source';
import { readConfig, type ApiConfig } from './api';

export type PrivateMode = 'mock' | 'sdk';

const MODE_KEY = 'veiled:private-mode';
const env = import.meta.env as Record<string, string | undefined>;

type Forced = { source: 'mock' | 'api' | 'chain'; engine: 'auto' | 'mock' | 'sdk' };

function readForced(): Forced {
  const q = typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(window.location.search);
  const source = q.get('source') ?? env.VITE_DATA_SOURCE ?? 'api';
  const engine = q.get('engine') ?? env.VITE_PRIVATE_ENGINE ?? 'auto';
  return {
    source: source === 'mock' || source === 'chain' ? source : 'api',
    engine: engine === 'mock' || engine === 'sdk' ? engine : 'auto',
  };
}

/**
 * `?source=mock` or `VITE_DATA_SOURCE=mock` runs the whole app on the demo data; `?engine=` forces the engine. Read
 * once, when this module loads (before the first render), as web/src/config.ts does: in-app links and redirects drop
 * the query string, and the data source must not change under a page the user is on.
 */
const forced: Forced = readForced();

export const forcedMode = (): Forced => forced;

export const isMockData = () => forcedMode().source === 'mock';

/** The demo pool unless the API says the program is deployed and the relayer is on. */
export function resolvePrivateMode(cfg: ApiConfig | undefined): PrivateMode {
  const { source, engine } = forcedMode();
  if (engine === 'mock' || source === 'mock') return 'mock';
  if (engine === 'sdk') return 'sdk';
  return cfg?.deployed && cfg.relayerEnabled ? 'sdk' : 'mock';
}

let resolved: Promise<PrivateMode> | null = null;

/** The private mode, read once per page load from the API (or from the URL/env overrides). */
export function currentPrivateMode(): Promise<PrivateMode> {
  resolved ??= readConfig()
    .then(resolvePrivateMode)
    .catch(() => resolvePrivateMode(undefined));
  return resolved;
}

/** React hook: the mode, 'mock' until the config arrives. */
export function usePrivateMode(): PrivateMode {
  const [mode, setMode] = useState<PrivateMode>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === 'sdk' ? 'sdk' : 'mock';
    } catch {
      return 'mock';
    }
  });
  useEffect(() => {
    let live = true;
    void currentPrivateMode().then((m) => {
      if (!live) return;
      setMode(m);
      try {
        localStorage.setItem(MODE_KEY, m);
      } catch {
        // storage blocked: the mode is just not remembered
      }
    });
    return () => {
      live = false;
    };
  }, []);
  return mode;
}

/** The config private actions are checked against: the demo pool's in demo mode, the program's otherwise. */
export function usePrivateConfig(): ApiConfig | undefined {
  const mode = usePrivateMode();
  const [cfg, setCfg] = useState<ApiConfig | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = mode === 'mock' ? Promise.resolve(mockConfig()) : readConfig().catch(() => undefined);
    void read.then((c) => live && setCfg(c));
    // The demo pool changes in this browser: its config (paused, pending change) follows it.
    const off = mode === 'mock' ? mockChain.subscribe(() => setCfg(mockConfig())) : () => undefined;
    return () => {
      live = false;
      off();
    };
  }, [mode]);
  return cfg;
}
