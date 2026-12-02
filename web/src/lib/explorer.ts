import { config, type Cluster } from '@/config'

const clusterParam = (c: Cluster) => (c === 'mainnet' ? '' : c === 'devnet' ? '?cluster=devnet' : '?cluster=custom')

export function explorerTx(signature: string, cluster: Cluster = config.cluster): string {
  return `https://explorer.solana.com/tx/${signature}${clusterParam(cluster)}`
}

export function explorerAddress(address: string, cluster: Cluster = config.cluster): string {
  return `https://explorer.solana.com/address/${address}${clusterParam(cluster)}`
}
