// The market reads the flagged governance workspace imports, in the names it uses.
//
// NEAR-origin: the market readers of src/lib/aleo-client.ts (fetchAllMarkets, fetchMarketById, getMarketDispute,
// getOutcomeLabels, getQuestionText, MARKET_STATUS, TOKEN_SYMBOLS). On Solana the market record comes from the
// services API; disputes are a venue feature that this deployment does not serve, so there is none to read.
import { getMarketDetail, listNearMarkets } from './chain';
import { getMarketDispute } from './market-extras';
import { getOutcomeLabels, getQuestionText } from './market-registry-client';
import { MARKET_STATUS } from './market-client';
import { TOKEN_SYMBOL } from './config';

export { MARKET_STATUS, getMarketDispute, getOutcomeLabels, getQuestionText };
export const TOKEN_SYMBOLS = TOKEN_SYMBOL;

/** Every market, as the page's list. */
export const fetchAllMarkets = listNearMarkets;

/** One market's full record, or null. */
export const fetchMarketById = async (marketId: string) => getMarketDetail(marketId).catch(() => null);
