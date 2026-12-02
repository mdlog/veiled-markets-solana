// Solana Explorer links, on this app's cluster.
//
// NEAR-origin: web/src/lib/explorer.ts. On NEAR the links went to testnet.nearblocks.io; here every link names the
// cluster, so a devnet transaction is never looked up on mainnet.
import { CLUSTER } from './config';

export type Cluster = 'devnet' | 'mainnet' | 'localnet';

const clusterParam = (c: Cluster) => (c === 'mainnet' ? '' : c === 'devnet' ? '?cluster=devnet' : '?cluster=custom')

export function explorerTx(signature: string, cluster: Cluster = CLUSTER): string {
  return `https://explorer.solana.com/tx/${signature}${clusterParam(cluster)}`;
}

export function explorerAddress(address: string, cluster: Cluster = CLUSTER): string {
  return `https://explorer.solana.com/address/${address}${clusterParam(cluster)}`;
}
