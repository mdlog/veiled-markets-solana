// /market/:id, one route for the two venues (NEAR-PORT §2.8):
//   - a base58 address is a pm-AMM market: PmAmmMarket (web's market page, in this app's theme), unless venue markets
//     are on and it is a venue Market PDA: then it redirects to the venue market's decimal id;
//   - a decimal id is a venue market: the NEAR MarketDetail page renders it from /v1/venue/markets/:id, and shows its
//     own not-found state when no such market exists (or venue markets are off).
import { useEffect, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { FEATURES, isSolanaAddress } from '@/lib/solana/config';
import { readVenueMarket } from '@/lib/solana/venue';
import { MarketDetail } from './MarketDetail';
import PmAmmMarket from './PmAmmMarket';

/** A venue Market PDA's decimal id, or null once the venue says it is none (undefined while it is asked). */
function useVenueIdOf(address: string | null): string | null | undefined {
  const [id, setId] = useState<{ address: string; id: string | null } | null>(null);
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    readVenueMarket(address)
      .then((d) => { if (!cancelled) setId({ address, id: d?.market_id ?? null }); })
      .catch(() => { if (!cancelled) setId({ address, id: null }); });
    return () => { cancelled = true; };
  }, [address]);
  if (!address) return null;
  return id?.address === address ? id.id : undefined;
}

export function MarketRoute() {
  const { marketId } = useParams<{ marketId: string }>();
  const address = marketId && isSolanaAddress(marketId) && !/^\d+$/.test(marketId) ? marketId : null;
  const venueId = useVenueIdOf(FEATURES.venueMarkets ? address : null);
  if (address) {
    if (venueId) return <Navigate to={`/market/${venueId}`} replace />;
    if (FEATURES.venueMarkets && venueId === undefined) return null;
    return <PmAmmMarket />;
  }
  return <MarketDetail />;
}
