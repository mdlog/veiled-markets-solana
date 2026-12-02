import { config } from '@/config'
import { dataSource } from '@/data'
import { type PrivateMode, resolvePrivateMode } from './mode-core'

/** The private mode for the current cluster, asking the API when the config says `auto`. */
export async function currentPrivateMode(): Promise<PrivateMode> {
  if (config.privateEngine !== 'auto' || config.dataSource === 'mock') return resolvePrivateMode(undefined)
  return resolvePrivateMode(await dataSource.config().catch(() => undefined))
}
