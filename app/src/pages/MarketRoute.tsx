// /market/:id, one route for the two venues (NEAR-PORT §2.8):
//   - a base58 address is a pm-AMM market: PmAmmMarket (web's market page, in this app's theme);
//   - a decimal id is a venue market. The venue is not served on this deployment, so the NEAR MarketDetail page
//     renders it, and shows its own not-found state because no such market exists.
import { useParams } from 'react-router-dom';
import { isSolanaAddress } from '@/lib/solana/config';
import { MarketDetail } from './MarketDetail';
import PmAmmMarket from './PmAmmMarket';

export function MarketRoute() {
  const { marketId } = useParams<{ marketId: string }>();
  if (marketId && isSolanaAddress(marketId) && !/^\d+$/.test(marketId)) return <PmAmmMarket />;
  return <MarketDetail />;
}
