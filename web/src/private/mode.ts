/**
 * Which private engine runs: the real one (proofs to the services relayer, notes from the indexer) or the demo pool
 * (the same keys, notes and proofs, against an in-browser stand-in for the program). With VITE_PRIVATE_ENGINE=auto
 * (the default) the real engine is used as soon as the API says the program is deployed and the relayer is on.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { config } from '@/config'
import { useApiConfig } from '@/data/hooks'
import { mockChain } from '@/data/mock/chain'
import { mockConfig } from '@/data/mock/source'
import type { ApiConfig } from '@/data/types'
import { type PrivateMode, resolvePrivateMode } from './mode-core'

export { type PrivateMode, resolvePrivateMode }

const MODE_KEY = 'veiled:private-mode'

/** Until the config arrives, assume the mode this browser saw last, so the demo banner does not pop in (CLS). */
function lastMode(): PrivateMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'sdk' ? 'sdk' : 'mock'
  } catch {
    return 'mock'
  }
}

export function usePrivateMode(): PrivateMode {
  const { data } = useApiConfig()
  const mode = data ? resolvePrivateMode(data) : config.privateEngine === 'auto' && config.dataSource !== 'mock' ? lastMode() : resolvePrivateMode(undefined)
  useEffect(() => {
    if (!data) return
    try {
      localStorage.setItem(MODE_KEY, mode)
    } catch {
      // storage blocked: the banner may appear a moment late
    }
  }, [data, mode])
  return mode
}

/** The config private actions are checked against: the demo pool's in demo mode, the program's otherwise. */
export function usePrivateConfig(): ApiConfig | undefined {
  const mode = usePrivateMode()
  const { data } = useApiConfig()
  const chain = useSyncExternalStore(mockChain.subscribe, mockChain.get, mockChain.get)
  return useMemo(() => (mode === 'mock' ? mockConfig() : data), [mode, data, chain])
}
