import { config } from '@/config'
import type { ApiConfig } from '@/data/types'

export type PrivateMode = 'mock' | 'sdk'

/** The demo pool unless the API says the program is deployed and the relayer is on (VITE_PRIVATE_ENGINE=auto). */
export function resolvePrivateMode(cfg: ApiConfig | undefined): PrivateMode {
  if (config.privateEngine === 'mock' || config.dataSource === 'mock') return 'mock'
  if (config.privateEngine === 'sdk') return 'sdk'
  return cfg?.deployed && cfg.relayerEnabled ? 'sdk' : 'mock'
}
