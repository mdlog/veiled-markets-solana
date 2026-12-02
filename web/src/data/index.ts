import { config } from '@/config'
import { ApiDataSource, HttpPoolGateway } from './http'
import { MockDataSource } from './mock/source'
import { ChainDataSource } from './rpc/source'
import type { PoolGateway, PublicDataSource } from './source'

export * from './types'
export type { PublicDataSource, PoolGateway, QuoteParams } from './source'

function createSource(): PublicDataSource {
  switch (config.dataSource) {
    case 'api':
      return new ApiDataSource()
    case 'chain':
      return new ChainDataSource({ url: config.rpcUrl })
    default:
      return new MockDataSource()
  }
}

/** The one public data source for the app, chosen by VITE_DATA_SOURCE (or ?source=). */
export const dataSource: PublicDataSource = createSource()

/** Services gateway for the SDK engine (tree, screening, relay). The mock engine does not use it. */
export const poolGateway: PoolGateway = new HttpPoolGateway()
