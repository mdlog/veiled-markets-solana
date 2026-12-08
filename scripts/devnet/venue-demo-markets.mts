// Creates the devnet demo markets on the venue, privately, as the demo user: post the metadata, then a private
// MKT_CREATE through veiled → veiled_venue, relayed by the local service (the user's key and mUSDC account never
// appear in the venue transactions). Every question resolves from a public Pyth price at a stated UTC time, and every
// market stays open past the hackathon's judging, so visitors and parlays have live legs.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-demo-markets --dry   # print the plan
//   node scripts/devnet/run.mjs venue-demo-markets         # create the ones not created yet
//   node scripts/devnet/run.mjs venue-demo-markets --short # one SOL market closing ~75 min from now, for a full
//                                                          # evidence + vote + claim cycle before the event deadline
//   node scripts/devnet/run.mjs venue-demo-markets --events --review  # the real-world event markets: the AI review only
//   node scripts/devnet/run.mjs venue-demo-markets --events           # create those whose review is ready (all scores ≥ 7)
//   node scripts/devnet/run.mjs venue-demo-markets --events --open    # move each untraded one to the AI forecast
//   add --only=<key>,<key> to create, review or open just those specs; --open --resume continues an interrupted open
//
// --open asks the resolver for the evidence judge's house forecast (POST /internal/judge with no item, the token in
// $DEVNET_DIR/ai-internal-token read by path; the same prompt as the public POST /forecast) and makes the private buys
// (MKT_BUY, as the demo user) that move the FPMM there: packages/sdk/src/venue/opening.ts, split under max_buy_bps.
// Forecasts are kept in $DEVNET_DIR/venue-event-forecasts.json; a market that already has trades is left alone.
//
// The event markets (3 Dec 2026) are questions about public events whose answer appears at a source the AI resolver
// reads (checked with its own /check-source), so evidence pots and the AI's bonded vote can settle them. Several are
// decided on 4-7 December, before the hackathon deadline; the rest during judging. Each is reviewed by the same AI
// review the create page uses (services/resolver /review), and one that is not ready is skipped unless --force.
//
// Created markets are recorded in $DEVNET_DIR/venue-demo-markets.json and skipped on a rerun. A deposit runs first
// only when the private USDC balance is too small (that step is public by design). Keys are read by path, never printed.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, USDC_ASSET } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { PROGRAM_ID, eventsFromTransaction, ix, screeningInstruction, type LeavesEvent } from '../../packages/sdk/src/program/index.js';
import { planOpeningBuys } from '../../packages/sdk/src/venue/opening.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, withProof } from '../../packages/sdk/src/wallet.js';
import { patientConnection } from './rpc.mjs';

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: source scripts/devnet/env.sh first`);
  return v;
};
const RPC = need('DEVNET_RPC');
const KEYS = need('DEVNET_KEYS');
const DIR = need('DEVNET_DIR');
const API = need('DEVNET_API');
const REPO = need('REPO');
const DRY = process.argv.includes('--dry');
const SHORT = process.argv.includes('--short');
const EVENTS = process.argv.includes('--events');
const REVIEW = process.argv.includes('--review');
const FORCE = process.argv.includes('--force');
const OPEN = process.argv.includes('--open');
/** --only=key1,key2: limit the run to these specs (saves the review's hourly AI calls). */
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length).split(',').filter(Boolean) ?? null;
/** --resume: with --open, keep moving a market this script already started to move (its only trades are ours). */
const RESUME = process.argv.includes('--resume');
const RESOLVER_URL = (process.env.RESOLVER_URL ?? 'http://127.0.0.1:18791').replace(/\/$/, '');
const conn = patientConnection(RPC);
const api = new VeiledApi({ baseUrl: API, timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const CLUSTER = 1;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const USDC_CLASS = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
const LIQUIDITY = 50_000_000n; // per market: deep enough for 25 % parlay leg caps (the live creation fee is spent on top)
/** --deposit=<mUSDC>: the private top-up made when the demo user's notes run short (default 250). */
const DEPOSIT = BigInt(Math.round(Number(process.argv.find((a) => a.startsWith('--deposit='))?.slice('--deposit='.length) ?? '250') * 1e6));
const OUT = EVENTS ? `${DIR}/venue-event-markets.json` : `${DIR}/venue-demo-markets.json`;
const utc = (iso: string) => BigInt(Date.parse(iso) / 1000);
const DAY = 86_400n;
const PYTH = {
  sol: 'https://pyth.network/price-feeds/crypto-sol-usd',
  btc: 'https://pyth.network/price-feeds/crypto-btc-usd',
  eth: 'https://pyth.network/price-feeds/crypto-eth-usd',
};

interface Spec {
  key: string;
  question: string;
  outcomeLabels: string[];
  description: string;
  resolutionSource: string;
  closeTs: bigint;
  resolutionDeadline: bigint;
  /**
   * The earliest moment the result can be final and shown by the source, "YYYY-MM-DDTHH:MM:SSZ" (the metadata's
   * decidesAt): not before closeTs, at least 3 hours before resolutionDeadline. The AI resolver and the team cast no
   * vote before it. Set it on every new spec. A spec that already has a market keeps its text as it is: the market id
   * is the hash of the metadata, so adding the field would name a different market.
   */
  decidesAt?: string;
  /** The contract's category (1 Politics, 2 Sports, 3 Crypto, 4 Culture, 5 AI & Tech, 6 Macro, 7 Science, 8 Climate). */
  category?: number;
}
const SPECS: Spec[] = [
  {
    key: 'sol-70-dec15',
    question: 'Will SOL/USD be above $70 at 00:00 UTC on 15 Dec 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: 'Resolves Yes if the Pyth SOL/USD price published closest to 00:00 UTC on 15 December 2026 is above $70.00, else No. Trading closes at 23:00 UTC on 14 December. Devnet demo market with toy collateral (mUSDC).',
    resolutionSource: PYTH.sol,
    closeTs: utc('2026-12-14T23:00:00Z'),
    resolutionDeadline: utc('2026-12-14T23:00:00Z') + 7n * DAY,
  },
  {
    key: 'sol-80-dec31',
    question: 'Will SOL/USD be above $80 at 00:00 UTC on 31 Dec 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: 'Resolves Yes if the Pyth SOL/USD price published closest to 00:00 UTC on 31 December 2026 is above $80.00, else No. Trading closes at 23:00 UTC on 30 December. Devnet demo market with toy collateral (mUSDC).',
    resolutionSource: PYTH.sol,
    closeTs: utc('2026-12-30T23:00:00Z'),
    resolutionDeadline: utc('2026-12-30T23:00:00Z') + 7n * DAY,
  },
  {
    key: 'btc-buckets-jan1',
    question: 'Where will BTC/USD be at 00:00 UTC on 1 Jan 2027?',
    outcomeLabels: [], // set from the live price in main(): three buckets around it
    description: '',
    resolutionSource: PYTH.btc,
    closeTs: utc('2026-12-31T23:00:00Z'),
    resolutionDeadline: utc('2026-12-31T23:00:00Z') + 7n * DAY,
  },
  {
    key: 'best-december',
    question: 'Which of SOL, BTC and ETH gains the most in December 2026?',
    outcomeLabels: ['SOL', 'BTC', 'ETH', 'None: all three fall'],
    description: 'Compares each Pyth USD price published closest to 00:00 UTC on 1 December 2026 with the one closest to 00:00 UTC on 31 December 2026. Resolves to the asset with the largest percentage gain, or to "None: all three fall" if none of the three gained. Trading closes at 23:00 UTC on 30 December. Devnet demo market with toy collateral (mUSDC).',
    resolutionSource: `${PYTH.sol} · ${PYTH.btc} · ${PYTH.eth}`,
    closeTs: utc('2026-12-30T23:00:00Z'),
    resolutionDeadline: utc('2026-12-30T23:00:00Z') + 7n * DAY,
  },
];

const TOY = 'Devnet demo market with toy collateral (mUSDC).';
/** Real-world event markets: each source passed the resolver's /check-source on 3 Dec 2026. */
const EVENT_SPECS: Spec[] = [
  {
    key: 'us-payrolls-nov',
    question: 'Will US nonfarm payrolls for November 2026 show a gain of 75,000 or more in the first estimate?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the first estimate of the November 2026 change in total nonfarm payrolls, from the BLS Employment Situation release due at 13:30 UTC on 4 December 2026, is +75,000 or more, else No. Only FRED counts: the resolver reads series PAYEMS (thousands, seasonally adjusted), and the November 2026 level minus the October 2026 level, both as FRED shows them after that release, is the change (75 or more = Yes). If FRED shows no November 2026 value by 11 December 2026, No. Trading closes at 12:00 UTC on 4 December 2026, before the release. ${TOY}`,
    resolutionSource: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=PAYEMS&cosd=2025-10-01',
    closeTs: utc('2026-12-04T12:00:00Z'),
    resolutionDeadline: utc('2026-12-11T12:00:00Z'),
    category: 6,
  },
  {
    key: 'sol-coinbase-dec6-65',
    question: 'Will SOL-USD close at or above $65.00 on Coinbase on Sunday 6 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the close of Coinbase Exchange's SOL-USD daily candle for 6 December 2026 is 65.00 or more, else No. In the source each row is [time, low, high, open, close, volume]: the candle is the row whose time is 1796515200 (00:00 UTC on 6 December 2026) and its close is the fifth number, the last trade before 00:00 UTC on 7 December. That row is final only after 00:00 UTC on 7 December 2026; a row read earlier, or one with volume 0 (Coinbase's placeholder for a day not traded yet), does not count. If the source shows no final row for that day by the resolution deadline, no outcome is voted and the market is cancelled. SOL traded near $66 on 3 December. Trading closes at 23:00 UTC on 6 December 2026. ${TOY}`,
    resolutionSource: 'https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=86400&start=2026-11-25T00:00:00Z&end=2026-12-08T00:00:00Z',
    closeTs: utc('2026-12-06T23:00:00Z'),
    resolutionDeadline: utc('2026-12-08T12:00:00Z'),
    category: 3,
  },
  {
    key: 'nvda-close-dec4-150',
    question: 'Will Nvidia (NVDA) close at or above $150.00 on Friday 4 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if Nvidia's official Nasdaq closing price (Close/Last) for 4 December 2026 is $150.00 or more, else No. The resolver reads Nasdaq's daily history for NVDA from 4 to 5 December 2026; the row dated 12/04/2026 decides. If Nasdaq shows no row for 4 December 2026 by the resolution deadline (for example, a market closure), the market is cancelled. NVDA closed at $151.72 on 2 December 2026. Trading closes at 14:00 UTC on 4 December 2026, before the US market opens. ${TOY}`,
    resolutionSource: 'https://api.nasdaq.com/api/quote/NVDA/historical?assetclass=stocks&fromdate=2026-12-04&todate=2026-12-05&limit=10',
    closeTs: utc('2026-12-04T14:00:00Z'),
    resolutionDeadline: utc('2026-12-06T12:00:00Z'),
    category: 5,
  },
  {
    key: 'eurusd-ecb-dec7',
    question: "Will the ECB's euro reference rate for 7 December 2026 be at or above 1.0850 US dollars?",
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the European Central Bank's euro foreign exchange reference rate against the US dollar for Monday 7 December 2026 (set around 13:15 UTC) is 1.0850 or more, else No. The resolver reads the Frankfurter API for that date; its "date" field must be 2026-12-07, and if it shows an earlier date (no rate set on 7 December) the market is cancelled. The rate was 1.0856 on 2 December 2026. Trading closes at 12:00 UTC on 7 December 2026. ${TOY}`,
    resolutionSource: 'https://api.frankfurter.dev/v1/2026-12-07?from=EUR&to=USD',
    closeTs: utc('2026-12-07T12:00:00Z'),
    resolutionDeadline: utc('2026-12-09T00:00:00Z'),
    category: 6,
  },
  {
    key: 'kp-storm-dec5-10',
    question: 'Will a geomagnetic storm (planetary Kp 5.00 or more, G1 or higher) occur between 5 and 10 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if NOAA SWPC's planetary K-index JSON (noaa-planetary-k-index, the last seven days of 3-hour values) lists a Kp of 5.00 or more for any interval starting from 00:00 UTC on 5 December 2026 to 21:00 UTC on 10 December 2026, else No. "5-" is listed as 4.67 and does not count; intervals missing from the feed count as below 5. The values in the feed when the resolver reads it decide, even if SWPC revises them later. Trading closes at 23:00 UTC on 4 December 2026, before the window opens. ${TOY}`,
    resolutionSource: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json',
    closeTs: utc('2026-12-04T23:00:00Z'),
    resolutionDeadline: utc('2026-12-11T12:00:00Z'),
    category: 7,
  },
  {
    key: 'slovenia-ziurs-turnout',
    question: "Will turnout reach 50% in Slovenia's referendum on the ZIURS law on 6 December 2026?",
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if turnout in the referendum on the Act on Intervention Measures for the Development of Slovenia (ZIURS), held on 6 December 2026, is 50.0% or more, else No. The resolver reads the State Election Commission's turnout file udelezba_ZIURS.json: the national figure slovenija.prc (0.5 = 50%), not rounded, in the latest version DVK has published by the resolution deadline. A version dated before 6 December 2026 (the file holds a 2022 template until election day) does not count; if none is dated 6 December or later, No. Trading closes at 06:00 UTC on 6 December 2026, when polls open. ${TOY}`,
    resolutionSource: 'https://www.dvk-rs.si/fileadmin/user_upload/udelezba_ZIURS.json',
    closeTs: utc('2026-12-06T06:00:00Z'),
    resolutionDeadline: utc('2026-12-09T00:00:00Z'),
    category: 1,
  },
  {
    key: 'f1-2026-russell-third',
    question: "Will George Russell finish third in the 2026 Formula 1 Drivers' Championship?",
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if formula1.com's 2026 Drivers' Championship standings, updated with the Abu Dhabi Grand Prix (the last race, starting about 13:00 UTC on 6 December 2026), show George Russell in position 3, else No. The position number decides, ties included (the FIA countback). Before the race: Russell 282 points, Hamilton 275, Norris 274. Standings that do not yet include Abu Dhabi do not count; if none appear by the resolution deadline, the market is cancelled. Later penalties are ignored. Trading closes at 12:00 UTC on 6 December 2026. ${TOY}`,
    resolutionSource: 'https://www.formula1.com/en/results/2026/drivers',
    closeTs: utc('2026-12-06T12:00:00Z'),
    resolutionDeadline: utc('2026-12-10T00:00:00Z'),
    category: 2,
  },
  {
    key: 'kaub-dec7-85cm',
    question: 'Will the Rhine at Kaub read below 85 cm at 12:00 UTC on 7 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the water level (W) of gauge KAUB in WSV PEGELONLINE is below 85 cm in the measurement for 12:00 UTC (13:00+01:00) on 7 December 2026, else No; exactly 85 cm is No. If that measurement is missing, the nearest one within 15 minutes decides (the earlier one if two are equally near). The value as PEGELONLINE publishes it when the resolver reads it decides, even if corrected later. The level fell from about 177 cm on 28 November to about 107 cm on 3 December 2026. Trading closes at 06:00 UTC on 7 December 2026. ${TOY}`,
    resolutionSource: 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/KAUB/W/measurements.json?start=P2D',
    closeTs: utc('2026-12-07T06:00:00Z'),
    resolutionDeadline: utc('2026-12-08T06:00:00Z'),
    category: 8,
  },
  {
    key: 'wcc-2026-sindarov',
    question: 'Will Javokhir Sindarov win the 2026 World Chess Championship match against Gukesh Dommaraju?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if Javokhir Sindarov wins the 2026 World Chess Championship match against the champion, Gukesh Dommaraju, else No: a Gukesh win resolves No. A win on the board (7½ of the 14 classical games, or the tiebreaks scheduled for 12 December after 7–7), a forfeit or a withdrawal all count. The deciding source is the match result in the English Wikipedia article "World Chess Championship 2026" (its Results table and lead), read at least 6 hours after the match ends; if the article contradicts FIDE's own announcement of the winner (fide.com), FIDE's announcement decides. If no winner of the match is known by 00:00 UTC on 15 December 2026, no outcome is voted and the market is cancelled, refunding every position. After seven games Sindarov led 4½–2½; no result is possible before game 10 on 6 December. Trading closes at 12:00 UTC on 5 December 2026. ${TOY}`,
    resolutionSource: 'https://en.wikipedia.org/wiki/World_Chess_Championship_2026',
    closeTs: utc('2026-12-05T12:00:00Z'),
    resolutionDeadline: utc('2026-12-15T00:00:00Z'),
    category: 2,
  },

  {
    key: 'swiss-fc-aeschi',
    question: 'Will the Federal Assembly elect Thomas Aeschi to the Swiss Federal Council on 9 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Federal Assembly elects Thomas Aeschi (SVP) to the Federal Council seat of Guy Parmelin in any ballot on 9 December 2026, else No: anyone else elected that day resolves No. Winning the decisive ballot counts even if he then declines. The deciding source is the result in the English Wikipedia article "2026 Swiss Federal Council election", read at least 6 hours after the vote; if the article contradicts the Federal Assembly's official result (parlament.ch, the Official Bulletin), the official result decides. If the election is postponed past 9 December 2026 or the vacancy is withdrawn, no outcome is voted and the market is cancelled, refunding every position. Trading closes at 23:00 UTC on 8 December 2026, before the ballots. ${TOY}`,
    resolutionSource: 'https://en.wikipedia.org/wiki/2026_Swiss_Federal_Council_election',
    closeTs: utc('2026-12-08T23:00:00Z'),
    resolutionDeadline: utc('2026-12-15T00:00:00Z'),
    category: 1,
  },

  {
    key: 'boc-dec9-hold',
    question: "Will the Bank of Canada's overnight rate target be 2.50% for 10 December 2026, after its 9 December decision?",
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Bank of Canada's target for the overnight rate (Valet series V39079) is 2.50 for the date 10 December 2026, else No (a cut or a raise). Only the Valet value dated 2026-12-10 counts, whatever caused a change, including an unscheduled move before the decision announced at 14:45 UTC on 9 December 2026. The rate has been 2.50% since 29 October 2026. If Valet shows no value dated 2026-12-10 by the resolution deadline, no outcome is voted and the market is cancelled. Trading closes at 13:45 UTC on 9 December 2026. ${TOY}`,
    resolutionSource: 'https://www.bankofcanada.ca/valet/observations/V39079/json?start_date=2026-11-15',
    closeTs: utc('2026-12-09T13:45:00Z'),
    resolutionDeadline: utc('2026-12-16T00:00:00Z'),
    category: 6,
  },

  {
    key: 'fomc-dec9-hold',
    question: 'Will the upper limit of the Fed funds target range (FRED DFEDTARU) be 4.00% for 10 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the first value FRED publishes for 2026-12-10 in series DFEDTARU (the upper limit of the federal funds target range) is 4.00, else No (a cut or a hike); later revisions are ignored. The FOMC statement is due at 19:00 UTC on 9 December 2026; any change before trading closes, scheduled or not, also counts through the 10 December value. If the meeting moves so that its statement comes before trading closes, no outcome is voted and the market is cancelled. The upper limit has been 4.00% since 17 September 2026. If FRED shows no value for 2026-12-10 by the resolution deadline, the market is cancelled. Trading closes at 18:00 UTC on 9 December 2026. ${TOY}`,
    resolutionSource: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DFEDTARU&cosd=2026-11-01',
    closeTs: utc('2026-12-09T18:00:00Z'),
    resolutionDeadline: utc('2026-12-16T00:00:00Z'),
    category: 6,
  },

  {
    key: 'sol-coinbase-dec20-70',
    question: 'Will SOL-USD close at or above $70.00 on Coinbase on Sunday 20 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the close of Coinbase Exchange's SOL-USD daily candle for 20 December 2026 is 70.00 or more, else No. In the source each row is [time, low, high, open, close, volume]: the candle is the row whose time is 1797724800 (00:00 UTC on 20 December 2026) and its close is the fifth number, the last trade before 00:00 UTC on 21 December 2026. That row is final only after 00:00 UTC on 21 December 2026; a row read earlier, or one with volume 0 (Coinbase's placeholder for a day not traded yet), does not count. If the source shows no final row for that day by the resolution deadline, no outcome is voted and the market is cancelled. SOL closed at 70.47 on 2 December and traded near 68 on 3 December. Trading closes at 00:00 UTC on 20 December 2026, when that day's candle opens. ${TOY}`,
    resolutionSource: 'https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=86400&start=2026-12-01T00:00:00Z&end=2026-12-22T00:00:00Z',
    closeTs: utc('2026-12-20T00:00:00Z'),
    resolutionDeadline: utc('2026-12-22T12:00:00Z'),
    category: 3,
  },
  {
    key: 'eth-coinbase-dec25-1600',
    question: 'Will ETH-USD close at or above $1,600 on Coinbase on Friday 25 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the close of Coinbase Exchange's ETH-USD daily candle for 25 December 2026 is 1,600.00 or more, else No. In the source each row is [time, low, high, open, close, volume]: the candle is the row whose time is 1798156800 (00:00 UTC on 25 December 2026) and its close is the fifth number, the last trade before 00:00 UTC on 26 December 2026. That row is final only after 00:00 UTC on 26 December 2026; a row read earlier, or one with volume 0 (Coinbase's placeholder for a day not traded yet), does not count. If the source shows no final row for that day by the resolution deadline, no outcome is voted and the market is cancelled. ETH closed at 1,644.88 on 2 December and traded near 1,610 on 3 December. Trading closes at 00:00 UTC on 25 December 2026, when that day's candle opens. ${TOY}`,
    resolutionSource: 'https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=86400&start=2026-12-01T00:00:00Z&end=2026-12-27T00:00:00Z',
    closeTs: utc('2026-12-25T00:00:00Z'),
    resolutionDeadline: utc('2026-12-27T12:00:00Z'),
    category: 3,
  },
  {
    key: 'btc-coinbase-dec31-55k',
    question: 'Will BTC-USD close at or above $55,000 on Coinbase on Thursday 31 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the close of Coinbase Exchange's BTC-USD daily candle for 31 December 2026 is 55,000.00 or more, else No. In the source each row is [time, low, high, open, close, volume]: the candle is the row whose time is 1798675200 (00:00 UTC on 31 December 2026) and its close is the fifth number, the last trade before 00:00 UTC on 1 January 2027. That row is final only after 00:00 UTC on 1 January 2027; a row read earlier, or one with volume 0 (Coinbase's placeholder for a day not traded yet), does not count. If the source shows no final row for that day by the resolution deadline, no outcome is voted and the market is cancelled. BTC closed at 58,856.59 on 2 December and traded near 54,500 on 3 December. Trading closes at 00:00 UTC on 31 December 2026, when that day's candle opens. ${TOY}`,
    resolutionSource: 'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400&start=2026-12-01T00:00:00Z&end=2027-01-02T00:00:00Z',
    closeTs: utc('2026-12-31T00:00:00Z'),
    resolutionDeadline: utc('2027-01-02T12:00:00Z'),
    category: 3,
  },
  {
    key: 'kp-storm-dec20-25',
    question: 'Will a geomagnetic storm (planetary Kp 5.00 or more, G1 or higher) occur between 20 and 25 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if NOAA SWPC's planetary K-index JSON (noaa-planetary-k-index, the last seven days of 3-hour values) lists a Kp of 5.00 or more for any interval starting from 00:00 UTC on 20 December 2026 to 21:00 UTC on 25 December 2026, else No. "5-" is listed as 4.67 and does not count; intervals missing from the feed count as below 5. Only a read made after 00:00 UTC on 26 December 2026, once the 21:00 UTC interval of 25 December is published, decides, and the value shown at the time of that read counts, whether SWPC's first estimate or a later update. The feed keeps about seven days, so it still covers the whole window at the resolution deadline. Trading closes at 23:00 UTC on 19 December 2026, before the window opens. ${TOY}`,
    resolutionSource: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json',
    closeTs: utc('2026-12-19T23:00:00Z'),
    resolutionDeadline: utc('2026-12-26T18:00:00Z'),
    category: 7,
  },

  // AI & Tech and Culture, 2 to 4 days out (added 5 Dec 2026): the AI-chip sell-off of 4 December into Broadcom's
  // earnings week, the Golden Globe nominations and the Hot 100's holiday turn.
  {
    key: 'nvda-close-dec7-140',
    question: 'Will Nvidia (NVDA) close at or above $140.00 on Monday 7 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if Nvidia's official Nasdaq closing price (Close/Last) for 7 December 2026 is $140.00 or more, else No. The resolver reads Nasdaq's daily history for NVDA from 7 to 8 December 2026; the row dated 12/07/2026 decides. If Nasdaq shows no row for 7 December 2026 by the resolution deadline (for example, a market closure), the market is cancelled. NVDA closed at $138.81 on 4 December 2026, down 7.8% that day in a broad sell-off of AI chip stocks. Trading closes at 14:00 UTC on 7 December 2026, before the US market opens. ${TOY}`,
    resolutionSource: 'https://api.nasdaq.com/api/quote/NVDA/historical?assetclass=stocks&fromdate=2026-12-07&todate=2026-12-08&limit=10',
    closeTs: utc('2026-12-07T14:00:00Z'),
    resolutionDeadline: utc('2026-12-09T12:00:00Z'),
    category: 5,
  },
  {
    key: 'amd-close-dec8-460',
    question: 'Will Advanced Micro Devices (AMD) close at or above $460.00 on Tuesday 8 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if AMD's official Nasdaq closing price (Close/Last) for 8 December 2026 is $460.00 or more, else No. The resolver reads Nasdaq's daily history for AMD from 8 to 9 December 2026; the row dated 12/08/2026 decides. If Nasdaq shows no row for 8 December 2026 by the resolution deadline (for example, a market closure), the market is cancelled. AMD closed at $451.14 on 4 December 2026, down 8.0% that day in a broad sell-off of AI chip stocks. Trading closes at 14:00 UTC on 8 December 2026, before the US market opens. ${TOY}`,
    resolutionSource: 'https://api.nasdaq.com/api/quote/AMD/historical?assetclass=stocks&fromdate=2026-12-08&todate=2026-12-09&limit=10',
    closeTs: utc('2026-12-08T14:00:00Z'),
    resolutionDeadline: utc('2026-12-10T12:00:00Z'),
    category: 5,
  },
  {
    key: 'avgo-close-dec9-320',
    question: 'Will Broadcom (AVGO) close at or above $320.00 on Wednesday 9 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Close/Last value in the row dated 12/09/2026 of Nasdaq's daily history for AVGO is $320.00 or more, else No. That value is the official close of the regular session (16:00 ET, 21:00 UTC); after-hours prices and later corrections are ignored, and only the row dated 12/09/2026 counts, whatever other rows the response holds. If Nasdaq shows no row dated 12/09/2026 by the resolution deadline (for example, a market closure), no outcome is voted and the market is cancelled. Trading closes at 14:00 UTC on 9 December 2026, before the US market opens at 14:30 UTC, so the whole session that decides is still ahead when trading ends. Background, not part of the rule: AVGO closed at $317.18 on 4 December 2026, down 7.8% in a sell-off of AI chip stocks, and Broadcom reports its fiscal fourth-quarter results after the close on 9 December. ${TOY}`,
    resolutionSource: 'https://api.nasdaq.com/api/quote/AVGO/historical?assetclass=stocks&fromdate=2026-12-09&todate=2026-12-10&limit=10',
    closeTs: utc('2026-12-09T14:00:00Z'),
    resolutionDeadline: utc('2026-12-12T12:00:00Z'),
    category: 5,
  },
  {
    key: 'globes-84-disclosure-day-drama',
    question: 'Will Disclosure Day (2026) be nominated for Best Motion Picture – Drama at the 84th Golden Globes?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if Steven Spielberg's Disclosure Day (Universal, released June 2026) is one of the nominees for Best Motion Picture – Drama at the 84th Golden Globes, whose nominations are announced on 7 December 2026 (scheduled for 13:00 UTC), else No; a nomination in any other category, including Best Motion Picture – Musical or Comedy, does not count. The deciding source is the "Best Motion Picture - Drama" list on goldenglobes.com/nominations/, the first category on that page. That page counts only once it shows the 84th nominations: a list of nominees with no "Winner" label, under a heading that names 2027 or the 84th Golden Globes. Today it still shows the 83rd ceremony's list, with its winners marked, and that list never counts. If the page has not switched to the 84th list by the resolution deadline, the English Wikipedia article "84th Golden Globes" (its Best Motion Picture – Drama nominees) decides instead. If neither shows the 84th nominations by the resolution deadline, no outcome is voted and the market is cancelled. Trading closes at 23:00 UTC on 6 December 2026, 14 hours before the announcement. ${TOY}`,
    resolutionSource: 'https://goldenglobes.com/nominations/',
    closeTs: utc('2026-12-06T23:00:00Z'),
    resolutionDeadline: utc('2026-12-14T00:00:00Z'),
    category: 4,
  },
  {
    key: 'hot100-dec12-mariah',
    question: 'Will Mariah Carey\'s "All I Want for Christmas Is You" be No. 1 on the Billboard Hot 100 dated 12 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the song at No. 1 on the Billboard Hot 100 chart dated 12 December 2026 is "All I Want for Christmas Is You" by Mariah Carey, in any version Billboard credits to it, else No. The chart date decides, not the day the chart is published; the Hot 100 has one song at No. 1, so there are no ties. The deciding source is the English Wikipedia article "List of Billboard Hot 100 number ones of 2026": its table of number ones lists each chart date with its No. 1 song, and its lead names the latest chart date (today "December 5", with "Choosin' Texas" by Ella Langley). The row for December 12 is added when Billboard publishes that chart, expected 7–8 December 2026, and stays. If that row disagrees with Billboard's own chart page for 12 December 2026 (billboard.com/charts/hot-100/2026-12-12/), Billboard's page decides. If no Hot 100 dated 12 December 2026 is published by the resolution deadline, no outcome is voted and the market is cancelled. Trading closes at 23:00 UTC on 6 December 2026, before Billboard reveals that chart's top 10. The chart counts streaming, sales and airplay from 27 November to 3 December 2026, data its tracker holds before the reveal: an accepted insider risk, as on any chart market. Background: on the chart dated 5 December 2026 the song rose from No. 4 to No. 2. ${TOY}`,
    resolutionSource: 'https://en.wikipedia.org/wiki/List_of_Billboard_Hot_100_number_ones_of_2026',
    closeTs: utc('2026-12-06T23:00:00Z'),
    resolutionDeadline: utc('2026-12-14T00:00:00Z'),
    category: 4,
  },

  // Politics and culture, 6 Dec 2026: trading runs about 4 days (Sarawak, the Hot 100 of 19 December) or about 8 days
  // (the Avengers: Doomsday opening). Each source passed /check-source on 6 Dec 2026.
  {
    key: 'sarawak-2026-gps-76',
    question: 'Will Gabungan Parti Sarawak (GPS) win at least 76 of the 82 seats in the Sarawak state election of 12 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if candidates standing for Gabungan Parti Sarawak (GPS: PBB, SUPP, PRS and PDP) win 76 or more of the 82 seats of the Sarawak State Legislative Assembly in the 13th Sarawak state election, polling on 12 December 2026, else No. The 29 seats the Election Commission (SPR) declared GPS won unopposed on 28 November count. The party label the source gives each winner decides; a winner who joins GPS after polling day does not count. The deciding source is the summary of the BERNAMA Election Portal page for PRN Sarawak 2026, the national news agency's relay of SPR results: its official ("Rasmi") seat total for GPS; unofficial ("Tidak Rasmi") early counts do not count. Results are expected late on 12 December (about 10:00-16:00 UTC). If polling in a seat is deferred past 12 December, the market waits for it until the resolution deadline; if a seat is still undeclared then, the declared seats decide only if they already settle it (GPS at 76 or more: Yes; GPS unable to reach 76: No), else no outcome is voted and the market is cancelled, as it is if the whole election is postponed. Background: GPS won 76 of 82 seats in 2021; it now needs 47 of the 53 contested seats. Later court petitions are ignored. Trading closes at 07:00 UTC on 10 December 2026. ${TOY}`,
    resolutionSource: 'https://election.bernama.com/prn/sarawak/2026/',
    closeTs: utc('2026-12-10T07:00:00Z'),
    resolutionDeadline: utc('2026-12-19T00:00:00Z'),
    category: 1,
  },
  {
    key: 'hot100-dec19-mariah',
    question: 'Will Mariah Carey\'s "All I Want for Christmas Is You" be No. 1 on the Billboard Hot 100 dated 19 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the song at No. 1 on the Billboard Hot 100 chart dated 19 December 2026 is "All I Want for Christmas Is You" by Mariah Carey, in any version Billboard credits to it, else No. The chart date decides, not the day the chart is published; the Hot 100 has one No. 1, so there are no ties. The deciding source is the English Wikipedia article "List of Billboard Hot 100 number ones of 2026": its table of number ones gives each chart date with its No. 1 song, and its lead names the latest chart date (today "December 5", with "Choosin' Texas" by Ella Langley). The row for December 19 is added when Billboard publishes that chart, expected 14-15 December 2026, and is read at least 24 hours after it first appears. If no Hot 100 dated 19 December 2026 is published by the resolution deadline, no outcome is voted and the market is cancelled. Trading closes at 07:00 UTC on 10 December 2026, before the chart's tracking week (4-10 December) ends and five days before Billboard reveals its top 10. Background: on the chart dated 5 December 2026 the song rose to No. 2, behind "Choosin' Texas"; the chart dated 12 December is published around 8 December. ${TOY}`,
    resolutionSource: 'https://en.wikipedia.org/wiki/List_of_Billboard_Hot_100_number_ones_of_2026',
    closeTs: utc('2026-12-10T07:00:00Z'),
    resolutionDeadline: utc('2026-12-24T00:00:00Z'),
    category: 4,
  },
  {
    key: 'avengers-doomsday-record-opening',
    question: "Will Avengers: Doomsday beat Spider-Man: Brand New Day's $360.1 million record for the biggest domestic opening weekend?",
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if Avengers: Doomsday (Marvel Studios / Disney), released in North America on Friday 18 December 2026, ranks No. 1 on Box Office Mojo's all-time domestic Top Opening Weekends chart with an opening above Spider-Man: Brand New Day's $360,091,572 (the record today, from 31 July 2026), else No. The opening is the Friday 18 - Sunday 20 December 2026 domestic (US and Canada) gross, Thursday previews included, as Box Office Mojo records it. The deciding source is that chart, read at or after 00:00 UTC on 22 December 2026, once Monday's actual figures replace Sunday's studio estimates; the actuals shown then decide, and later revisions are ignored. If the film's domestic release moves off 18 December 2026, no outcome is voted and the market is cancelled. Background: published tracking ranges from about $260 million to $450 million, with Box Office Pro at $370-400 million. Trading closes at 07:00 UTC on 14 December 2026, before previews begin. ${TOY}`,
    resolutionSource: 'https://www.boxofficemojo.com/chart/top_opening_weekend/',
    closeTs: utc('2026-12-14T07:00:00Z'),
    resolutionDeadline: utc('2026-12-29T00:00:00Z'),
    category: 4,
  },
  {
    key: 'boxoffice-2026w50-no1',
    question: 'Which film will be No. 1 at the domestic box office on the weekend of 11-13 December 2026?',
    outcomeLabels: ['Sunrise on the Reaping', 'Zero A.D.', 'Hexed', 'Another film'],
    description: `Resolves to the film ranked No. 1 on Box Office Mojo's domestic (US and Canada) weekend chart for 2026 weekend 50, Friday 11 - Sunday 13 December 2026, by three-day weekend gross. "Sunrise on the Reaping" is The Hunger Games: Sunrise on the Reaping (Lionsgate), "Zero A.D." is Zero A.D.: The Birth of Christ (Angel Studios, opening wide on 11 December), "Hexed" is Disney's Hexed; any other film is "Another film". The deciding source is that weekend chart (Rank 1), read at or after 00:00 UTC on 15 December 2026, once Monday's actual figures replace Sunday's studio estimates; the ranking shown then decides, and later revisions are ignored. The page shows "No data available" until the weekend's figures arrive; the chart for weekend 48 (boxofficemojo.com/weekend/2026W48/) shows the layout. If the chart has no data for that weekend by the resolution deadline, no outcome is voted and the market is cancelled. Background: on 27-29 November Sunrise on the Reaping was No. 1 for the third weekend with $56.2 million (down 52.9%), ahead of Focker In-Law ($25.6 million) and Hexed ($20.1 million); Box Office Pro tracks Zero A.D. at a $10-15 million opening. Trading closes at 07:00 UTC on 10 December 2026, before Thursday previews. ${TOY}`,
    resolutionSource: 'https://www.boxofficemojo.com/weekend/2026W50/',
    closeTs: utc('2026-12-10T07:00:00Z'),
    resolutionDeadline: utc('2026-12-22T00:00:00Z'),
    category: 4,
  },
  {
    key: 'indonesia-vp-2026',
    question: 'Who will the MPR elect Vice President of Indonesia at the plenary set for 11 December 2026: Sugiono or Amran Sulaiman?',
    outcomeLabels: ['Sugiono', 'Amran Sulaiman'],
    description: `Resolves to the candidate the People's Consultative Assembly (MPR) declares elected Vice President of Indonesia, for the rest of the 2024-2029 term, at its plenary session (Sidang Paripurna) set for Friday 11 December 2026, or at a postponed session held by 18 December 2026. The seat has been vacant since Gibran Rakabuming Raka resigned on 12 November 2026; on 2 December the MPR confirmed the two candidates President Prabowo Subianto proposed, Amran Sulaiman (No. 1) and Sugiono (No. 2). Election by consensus (musyawarah mufakat, the mechanism the MPR's ad hoc committee prefers) or by a vote of the 732 members both count, and the candidate declared elected decides, whether or not he is sworn in that day; if one candidate withdraws and the MPR elects the other, the market resolves to the other. The deciding source is the MPR's own news page (mpr.go.id/berita), the official record of the assembly: its headlines dated 11 to 18 December 2026 that say the MPR declared or determined a candidate elected Vice President (for example "MPR RI Tetapkan ... sebagai Wakil Presiden"), read at least 12 hours after the plenary ends. A headline that only reports the nomination, the candidates' speeches or the voting procedure does not count. If headlines conflict, the one reporting the plenary's formal decision decides. If the plenary is not held by 18 December 2026, or the MPR declares neither candidate elected, or no such headline appears by the resolution deadline, no outcome is voted and the market is cancelled. Background: on 3 December PDI-P signalled support for candidate No. 2; a Median survey on 4 December found 46.9% of respondents rated Amran fit for the post. Trading closes at 17:00 UTC on 10 December 2026 (00:00 WIB on 11 December). ${TOY}`,
    resolutionSource: 'https://www.mpr.go.id/berita',
    closeTs: utc('2026-12-10T17:00:00Z'),
    resolutionDeadline: utc('2026-12-23T00:00:00Z'),
    category: 1,
  },
  {
    key: 'senate-fy27-funding-dec10-11',
    question: 'Will the Senate pass a government funding bill in a roll call vote on 10 or 11 December 2026, as current funding runs out?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the U.S. Senate's official list of roll call votes for the 119th Congress, 2nd session, shows a vote dated 10 or 11 December 2026 whose result is "Passed" or "Agreed to" on final Senate passage of a bill or joint resolution making appropriations for fiscal year 2027, either a stopgap (continuing appropriations) or full-year funding, else No; a passage dated before 10 December, or on 12 December or later, resolves No. Final passage means a vote "On Passage of the Bill", "On the Joint Resolution", "On the Motion to Concur in the House Amendment" or "On the Conference Report" whose description says the measure makes continuing or full-year appropriations for fiscal year 2027. Cloture votes, motions to proceed and votes on amendments do not count, and a measure passed by voice vote or unanimous consent has no roll call and does not count. The market is about Senate passage only, not enactment. Dates are as the list gives them (Washington time); the newest votes are listed first. The deciding source is that list, read at or after 06:00 UTC on 12 December 2026. If the list is unreachable until the resolution deadline, no outcome is voted and the market is cancelled. Background: a stopgap enacted in September 2026 funds the government through 11 December 2026; the newest vote on the list on 6 December is No. 293, of 3 December. Trading closes at 05:00 UTC on 10 December 2026 (midnight in Washington), when the window opens. ${TOY}`,
    resolutionSource: 'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.htm',
    closeTs: utc('2026-12-10T05:00:00Z'),
    resolutionDeadline: utc('2026-12-19T00:00:00Z'),
    category: 1,
  },
  {
    key: 'senate-fy27-full-year-dec14-23',
    question: 'Will the Senate pass full-year fiscal 2027 funding for the whole federal government in a roll call vote between 14 and 23 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the U.S. Senate's official list of roll call votes for the 119th Congress, 2nd session, shows a vote dated 14 to 23 December 2026 whose result is "Passed" or "Agreed to" on final Senate passage of one bill or joint resolution that funds every federal agency through 30 September 2027, the end of fiscal year 2027, else No; a passage dated before 14 December resolves No. It may be an omnibus of all twelve regular appropriations bills, a full-year continuing resolution, or a package that combines full-year bills for some agencies with a full-year continuing resolution for the rest. A stopgap ending before 30 September 2027 or a minibus that leaves any agency unfunded for the full year does not count. Final passage means a vote "On Passage of the Bill", "On the Joint Resolution", "On the Motion to Concur in the House Amendment" or "On the Conference Report"; cloture votes, motions to proceed and votes on amendments do not count, and a measure passed by voice vote or unanimous consent has no roll call and does not count. The market is about Senate passage only, not enactment. Dates are as the list gives them (Washington time); the newest votes are listed first, and each links to its vote page with the measure's title. The deciding source is that list, read at or after 06:00 UTC on 24 December 2026. If the list is unreachable until the resolution deadline, no outcome is voted and the market is cancelled. Background: a stopgap enacted in September 2026 runs through 11 December 2026; Congress is in its lame-duck session after the 3 November midterms. Trading closes at 05:00 UTC on 14 December 2026 (midnight in Washington), when the window opens. ${TOY}`,
    resolutionSource: 'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.htm',
    closeTs: utc('2026-12-14T05:00:00Z'),
    resolutionDeadline: utc('2027-01-02T00:00:00Z'),
    category: 1,
  },
  // 8 Dec 2026: three more markets per category, closing about 4, 6 and 10 days after they were made (12, 14 and
  // 18 December). Every source was read through the live resolver's /check-source first.
  {
    key: 'epl-mci-che-dec12',
    question: 'Will Manchester City beat Chelsea in the Premier League on Saturday 12 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if Manchester City win their Premier League home match against Chelsea, kick-off 17:30 UTC on 12 December 2026, else No (a draw or a Chelsea win). The source is the Premier League's Fantasy feed of fixtures for gameweek 15, a JSON list: the match is the entry with "id":149 (kickoff_time 2026-12-12T17:30:00Z, team_h 15 is Manchester City, team_a 6 is Chelsea). It decides once that entry shows "finished_provisional":true, which the feed sets shortly after full time: Yes if team_h_score is greater than team_a_score, else No. The scores at the first read that shows it count, and later corrections do not. The score is the result after 90 minutes and stoppage time. An entry that is not finished does not decide. If the match is postponed or abandoned, so that the entry is not finished by the resolution deadline or has left this list, no outcome is voted and the market is cancelled. Background, not part of the rule: on 5 December 2026 Chelsea beat Liverpool 3-0 and Manchester City drew 1-1 at Brentford. Trading closes at 17:30 UTC on 12 December 2026, at kick-off. ${TOY}`,
    resolutionSource: 'https://fantasy.premierleague.com/api/fixtures/?event=15',
    closeTs: utc('2026-12-12T17:30:00Z'),
    decidesAt: '2026-12-12T21:00:00Z',
    resolutionDeadline: utc('2026-12-15T12:00:00Z'),
    category: 2,
  },
  {
    key: 'nfl-buf-gb-dec13',
    question: 'Will the Buffalo Bills beat the Green Bay Packers on Sunday Night Football on 13 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Buffalo Bills win their NFL regular-season game at the Green Bay Packers, kick-off 01:20 UTC on 14 December 2026 (20:20 Eastern on Sunday 13 December), else No. The source is ESPN's record of that game (event 401873122): in "competitors", the entry with "id":"2" is the Bills (away) and the entry with "id":"9" is the Packers (home). The game decides once one of the two entries shows "winner":true: Yes if it is the Bills' entry, No if it is the Packers'. Overtime counts. Before the game ends the entries carry no winner field, and that does not decide. If the game ends in a tie (both entries show "winner":false), or is not played to a result by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: on 8 December 2026 ESPN listed the Bills at 10-2 and the Packers at 7-5. Trading closes at 01:20 UTC on 14 December 2026, at kick-off. ${TOY}`,
    resolutionSource: 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/events/401873122/competitions/401873122?lang=en&region=us',
    closeTs: utc('2026-12-14T01:20:00Z'),
    decidesAt: '2026-12-14T05:00:00Z',
    resolutionDeadline: utc('2026-12-16T12:00:00Z'),
    category: 2,
  },
  {
    key: 'bl-fcb-svw-dec18',
    question: 'Will Bayern Munich beat Werder Bremen in the Bundesliga on Friday 18 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if FC Bayern München win their Bundesliga home match against SV Werder Bremen, kick-off 19:30 UTC on 18 December 2026 (matchday 14), else No (a draw or a Werder win). The source is OpenLigaDB's record of that match (matchID 83273), in which team1 is FC Bayern München and team2 is SV Werder Bremen. It decides once the record shows "matchIsFinished":true: the final score is the entry of "matchResults" named "Endergebnis" (resultTypeID 2), and the market resolves Yes if its pointsTeam1 is greater than its pointsTeam2, else No. The half-time entry ("Halbzeitergebnis") and a record that is not finished do not decide. If the match is postponed or abandoned and the record is not finished by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: after 12 matches Bayern were second with 26 points and Werder sixth with 19; on 4 and 5 December 2026 Bayern beat Paderborn 1-0 and Werder lost 2-1 at Frankfurt. Trading closes at 19:30 UTC on 18 December 2026, at kick-off. ${TOY}`,
    resolutionSource: 'https://api.openligadb.de/getmatchdata/83273',
    closeTs: utc('2026-12-18T19:30:00Z'),
    decidesAt: '2026-12-18T22:00:00Z',
    resolutionDeadline: utc('2026-12-21T12:00:00Z'),
    category: 2,
  },
  {
    key: 'btc-coinbase-dec12-47k',
    question: 'Will BTC-USD close at or above $47,000 on Coinbase on Saturday 12 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the close of Coinbase Exchange's BTC-USD daily candle for 12 December 2026 is 47000.00 or more, else No. In the source each row is [time, low, high, open, close, volume]: the candle is the row whose time is 1797033600 (00:00 UTC on 12 December 2026) and its close is the fifth number, the last trade before 00:00 UTC on 13 December 2026. That row is final only after 00:00 UTC on 13 December 2026; a row read earlier, or one with volume 0 (Coinbase's placeholder for a day not traded yet), does not count. Other exchanges and other pairs do not count. If the source shows no final row for that day by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: BTC closed at 59,626.54 on 1 December, 43,023.47 on 5 December and 47,399.07 on 7 December 2026. Trading closes at 00:00 UTC on 12 December 2026, when that day's candle opens. ${TOY}`,
    resolutionSource: 'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400&start=2026-12-08T00:00:00Z&end=2026-12-14T00:00:00Z',
    closeTs: utc('2026-12-12T00:00:00Z'),
    decidesAt: '2026-12-13T00:05:00Z',
    resolutionDeadline: utc('2026-12-15T12:00:00Z'),
    category: 3,
  },
  {
    key: 'eth-coinbase-dec14-1450',
    question: 'Will ETH-USD close at or above $1,450 on Coinbase on Monday 14 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the close of Coinbase Exchange's ETH-USD daily candle for 14 December 2026 is 1450.00 or more, else No. In the source each row is [time, low, high, open, close, volume]: the candle is the row whose time is 1797206400 (00:00 UTC on 14 December 2026) and its close is the fifth number, the last trade before 00:00 UTC on 15 December 2026. That row is final only after 00:00 UTC on 15 December 2026; a row read earlier, or one with volume 0 (Coinbase's placeholder for a day not traded yet), does not count. Other exchanges and other pairs do not count. If the source shows no final row for that day by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: ETH closed at 1,661.60 on 1 December, 1,328.01 on 5 December and 1,441.86 on 7 December 2026. Trading closes at 00:00 UTC on 14 December 2026, when that day's candle opens. ${TOY}`,
    resolutionSource: 'https://api.exchange.coinbase.com/products/ETH-USD/candles?granularity=86400&start=2026-12-08T00:00:00Z&end=2026-12-16T00:00:00Z',
    closeTs: utc('2026-12-14T00:00:00Z'),
    decidesAt: '2026-12-15T00:05:00Z',
    resolutionDeadline: utc('2026-12-17T12:00:00Z'),
    category: 3,
  },
  {
    key: 'xrp-coinbase-dec18-080',
    question: 'Will XRP-USD close at or above $0.80 on Coinbase on Friday 18 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the close of Coinbase Exchange's XRP-USD daily candle for 18 December 2026 is 0.8000 or more, else No. In the source each row is [time, low, high, open, close, volume]: the candle is the row whose time is 1797552000 (00:00 UTC on 18 December 2026) and its close is the fifth number, the last trade before 00:00 UTC on 19 December 2026. That row is final only after 00:00 UTC on 19 December 2026; a row read earlier, or one with volume 0 (Coinbase's placeholder for a day not traded yet), does not count. Other exchanges and other pairs do not count. If the source shows no final row for that day by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: XRP closed at 0.9462 on 1 December, 0.7348 on 4 December and 0.7871 on 7 December 2026. Trading closes at 00:00 UTC on 18 December 2026, when that day's candle opens. ${TOY}`,
    resolutionSource: 'https://api.exchange.coinbase.com/products/XRP-USD/candles?granularity=86400&start=2026-12-12T00:00:00Z&end=2026-12-20T00:00:00Z',
    closeTs: utc('2026-12-18T00:00:00Z'),
    decidesAt: '2026-12-19T00:05:00Z',
    resolutionDeadline: utc('2026-12-21T12:00:00Z'),
    category: 3,
  },
  {
    key: 'msft-close-dec11-455',
    question: 'Will Microsoft (MSFT) close at or above $455.00 on Friday 11 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Close/Last value in the row dated 12/11/2026 of Nasdaq's daily history for MSFT is $455.00 or more, else No. That value is the official close of the regular session (16:00 ET, 21:00 UTC); after-hours prices and later corrections are ignored, and only the row dated 12/11/2026 counts, whatever other rows the response holds. The row appears some hours after the close; a read without it does not decide. If Nasdaq shows no row dated 12/11/2026 by the resolution deadline (for example, a market closure), no outcome is voted and the market is cancelled. Trading closes at 14:00 UTC on 11 December 2026, before the US market opens at 14:30 UTC, so the whole session that decides is still ahead when trading ends. Background, not part of the rule: MSFT closed at $487.20 on 30 November, $467.11 on 3 December and $450.00 on 4 December 2026. ${TOY}`,
    resolutionSource: 'https://api.nasdaq.com/api/quote/MSFT/historical?assetclass=stocks&fromdate=2026-12-11&todate=2026-12-12&limit=10',
    closeTs: utc('2026-12-11T14:00:00Z'),
    decidesAt: '2026-12-12T03:00:00Z',
    resolutionDeadline: utc('2026-12-15T12:00:00Z'),
    category: 5,
  },
  {
    key: 'googl-close-dec14-290',
    question: 'Will Alphabet (GOOGL) close at or above $290.00 on Monday 14 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Close/Last value in the row dated 12/14/2026 of Nasdaq's daily history for GOOGL is $290.00 or more, else No. That value is the official close of the regular session (16:00 ET, 21:00 UTC); after-hours prices and later corrections are ignored, and only the row dated 12/14/2026 counts, whatever other rows the response holds. The row appears some hours after the close; a read without it does not decide. If Nasdaq shows no row dated 12/14/2026 by the resolution deadline (for example, a market closure), no outcome is voted and the market is cancelled. Trading closes at 14:00 UTC on 14 December 2026, before the US market opens at 14:30 UTC, so the whole session that decides is still ahead when trading ends. Background, not part of the rule: GOOGL closed at $299.98 on 1 December, $291.71 on 3 December and $285.39 on 4 December 2026. ${TOY}`,
    resolutionSource: 'https://api.nasdaq.com/api/quote/GOOGL/historical?assetclass=stocks&fromdate=2026-12-14&todate=2026-12-15&limit=10',
    closeTs: utc('2026-12-14T14:00:00Z'),
    decidesAt: '2026-12-15T03:00:00Z',
    resolutionDeadline: utc('2026-12-17T12:00:00Z'),
    category: 5,
  },
  {
    key: 'tsla-close-dec18-415',
    question: 'Will Tesla (TSLA) close at or above $415.00 on Friday 18 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Close/Last value in the row dated 12/18/2026 of Nasdaq's daily history for TSLA is $415.00 or more, else No. That value is the official close of the regular session (16:00 ET, 21:00 UTC); after-hours prices and later corrections are ignored, and only the row dated 12/18/2026 counts, whatever other rows the response holds. The row appears some hours after the close; a read without it does not decide. If Nasdaq shows no row dated 12/18/2026 by the resolution deadline (for example, a market closure), no outcome is voted and the market is cancelled. Trading closes at 14:00 UTC on 18 December 2026, before the US market opens at 14:30 UTC, so the whole session that decides is still ahead when trading ends. Background, not part of the rule: TSLA closed at $413.73 on 30 November, $424.76 on 3 December and $410.65 on 4 December 2026. ${TOY}`,
    resolutionSource: 'https://api.nasdaq.com/api/quote/TSLA/historical?assetclass=stocks&fromdate=2026-12-18&todate=2026-12-19&limit=10',
    closeTs: utc('2026-12-18T14:00:00Z'),
    decidesAt: '2026-12-19T03:00:00Z',
    resolutionDeadline: utc('2026-12-22T12:00:00Z'),
    category: 5,
  },
  {
    key: 'ust10y-dec11-500',
    question: 'Will the 10-year US Treasury yield be 5.00% or higher on Friday 11 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the 10-year Treasury constant maturity rate for 11 December 2026 (FRED series DGS10, from the Federal Reserve's H.15 release) is 5.00 or more, else No. The source is FRED's CSV of that series, which is the authority for this market, with one row per day, "observation_date,DGS10": the deciding value is the number, in percent, in the row that starts with 2026-12-11. A missing row, or a row with no number after the comma, does not decide. The value for a day is published on the next business day at about 21:15 UTC, so this row is due on Monday 14 December 2026; the value shown when the source is read at or after 23:00 UTC on 14 December counts. Intraday quotes and other sources of yields do not count. If the row has no value by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: the series stood at 4.93 on 30 November, 5.08 on 3 December and 5.01 on 4 December 2026, and the Federal Reserve's rate statement is due on 9 December. Trading closes at 13:00 UTC on 11 December 2026, hours before the New York afternoon market that the series records. ${TOY}`,
    resolutionSource: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10&cosd=2026-11-16',
    closeTs: utc('2026-12-11T13:00:00Z'),
    decidesAt: '2026-12-14T23:00:00Z',
    resolutionDeadline: utc('2026-12-21T12:00:00Z'),
    category: 6,
  },
  {
    key: 'us-jobless-claims-dec12-200k',
    question: 'Will US initial jobless claims for the week ending 12 December 2026 be 200,000 or higher?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the first published figure of seasonally adjusted initial claims for unemployment insurance for the week ending Saturday 12 December 2026 (FRED series ICSA, from the US Department of Labor's weekly report) is 200,000 or more, else No. The source is a CSV with one row per week, "observation_date,ICSA": the deciding value is the number in the row that starts with 2026-12-12. The Department of Labor publishes it at 13:30 UTC on Thursday 17 December 2026 and FRED adds the row soon after; a read without that row does not decide. The value shown when the source is read at or after 16:00 UTC on 17 December and before the resolution deadline counts; the deadline falls before the next weekly report, which revises the figure. Unadjusted claims, continued claims and the four-week average do not count. If the row is missing at the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: the weekly figures were 202,000 (7 and 14 November), 191,000 (21 November) and 181,000 (28 November 2026, the Thanksgiving week). Trading closes at 12:00 UTC on 14 December 2026, three days before the report. ${TOY}`,
    resolutionSource: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=ICSA&cosd=2026-10-03',
    closeTs: utc('2026-12-14T12:00:00Z'),
    decidesAt: '2026-12-17T16:00:00Z',
    resolutionDeadline: utc('2026-12-20T12:00:00Z'),
    category: 6,
  },
  {
    key: 'eur-idr-ecb-dec18-20000',
    question: "Will the ECB's euro reference rate be at or above 20,000 Indonesian rupiah on Friday 18 December 2026?",
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the European Central Bank's euro foreign exchange reference rate against the Indonesian rupiah for Friday 18 December 2026 (set around 13:15 UTC and published about 15:00 UTC) is 20000.00 or more, else No. The resolver reads the Frankfurter API for that date: the deciding value is rates.IDR, and it counts only when the "date" field is 2026-12-18. An answer that shows an earlier date (the rate for 18 December is not out yet) does not decide; if no rate dated 18 December appears by the resolution deadline, no outcome is voted and the market is cancelled. Market quotes and other sources of exchange rates do not count. Background, not part of the rule: the rate was 20,136.83 on 27 November, 19,880.54 on 4 December and 19,963.79 on 7 December 2026. Trading closes at 12:00 UTC on 18 December 2026, before the rate is set. ${TOY}`,
    resolutionSource: 'https://api.frankfurter.dev/v1/2026-12-18?from=EUR&to=IDR',
    closeTs: utc('2026-12-18T12:00:00Z'),
    decidesAt: '2026-12-18T15:30:00Z',
    resolutionDeadline: utc('2026-12-20T12:00:00Z'),
    category: 6,
  },
  {
    key: 'f107-dec12-140',
    question: "Will the Sun's 10.7 cm radio flux be 140 or higher on Saturday 12 December 2026, per NOAA?",
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the 10.7 cm solar radio flux for 12 December 2026 in the Daily Solar Data table of NOAA's Space Weather Prediction Center is 140 or more, else No. The source is a plain-text table of the last 30 days with one row per day: the row starts with the date written "2026 12 12", and the deciding value is the first number after the date (the column "Radio Flux 10.7cm", in solar flux units). The row for a day is added after that UTC day has ended; a read that shows no row for 12 December does not decide. The value shown when the source is read at or after 00:00 UTC on 14 December 2026 counts; forecasts, adjusted values and other observatories' figures do not. If the table shows no row for 12 December by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: the flux rose from 108 on 1 December to 127 on 3 December, 137 on 5 December and 136 on 6 December 2026. Trading closes at 00:00 UTC on 12 December 2026, when that day begins. ${TOY}`,
    resolutionSource: 'https://services.swpc.noaa.gov/text/daily-solar-indices.txt',
    closeTs: utc('2026-12-12T00:00:00Z'),
    decidesAt: '2026-12-14T00:00:00Z',
    resolutionDeadline: utc('2026-12-16T12:00:00Z'),
    category: 7,
  },
  {
    key: 'spacex-launches-dec14-20',
    question: 'Will SpaceX complete at least 3 successful launches between 14 and 20 December 2026 (UTC), per Launch Library 2?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Launch Library 2 API lists 3 or more SpaceX launches with the status "Launch Successful" whose launch time ("net") is from 00:00:00 UTC on 14 December 2026 to 23:59:59 UTC on 20 December 2026, else No. The source is that API's list of SpaceX launches in this window: count the entries of "results" whose status name is "Launch Successful" (status id 3). Launches that are scheduled, on hold, in flight, failed or partial failures do not count, and a launch that slips out of the window leaves the list. Yes is final as soon as the list shows three successful launches. No is final only on a read at or after 06:00 UTC on 21 December 2026, once the window has ended and the status of its last launch is set; the count shown at that read decides. If the source cannot be read until the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: the same API lists five successful SpaceX launches from 28 November to 7 December 2026, and on 8 December it showed two launches scheduled in the window (16 and 18 December). Trading closes at 00:00 UTC on 14 December 2026, when the window opens. ${TOY}`,
    resolutionSource: 'https://ll.thespacedevs.com/2.2.0/launch/?lsp__name=SpaceX&net__gte=2026-12-14T00:00:00Z&net__lt=2026-12-21T00:00:00Z&mode=list&limit=30',
    closeTs: utc('2026-12-14T00:00:00Z'),
    decidesAt: '2026-12-14T00:00:00Z',
    resolutionDeadline: utc('2026-12-24T00:00:00Z'),
    category: 7,
  },
  {
    key: 'ariane6-metop-sgb1-dec18',
    question: 'Will Ariane 6 launch the Metop-SG B1 weather satellite on 18 December 2026 (UTC)?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Launch Library 2 API shows the launch "Ariane 62 | Metop-SG B1" (id 22e117bf-041c-49d5-9d09-7b180036e143) with the status "Launch Successful" and a launch time ("net") dated 2026-12-18 in UTC, else No. The source is that launch's entry in Launch Library 2, the public launch database of The Space Devs, which is the authority for this market: the deciding values are its status name and its net. A liftoff on another day, a net moved to another day at any time, a scrub, a hold, a launch failure and a partial failure all resolve No. The entry is read at or after 06:00 UTC on 19 December 2026, when the day has ended and the status of a launch late in the day is set: the status and the net it shows at that read decide. If the source cannot be read until the resolution deadline, or the entry is deleted or given another id so that the source lists no launch, no outcome is voted and the market is cancelled. Background, not part of the rule: on 8 December 2026 the entry showed "Go for Launch" with liftoff at 00:36 UTC on 18 December from the Guiana Space Centre; Metop-SG B1 is the second of EUMETSAT's second-generation Metop weather satellites. Trading closes at 23:00 UTC on 17 December 2026, 96 minutes before the scheduled liftoff, so the result cannot be known while trading is open. ${TOY}`,
    resolutionSource: 'https://ll.thespacedevs.com/2.2.0/launch/?id=22e117bf-041c-49d5-9d09-7b180036e143&mode=list',
    closeTs: utc('2026-12-17T23:00:00Z'),
    decidesAt: '2026-12-19T06:00:00Z',
    resolutionDeadline: utc('2026-12-22T12:00:00Z'),
    category: 7,
  },
  {
    key: 'elbe-dresden-dec12-70cm',
    question: 'Will the Elbe at Dresden read below 70 cm at 12:00 UTC on Saturday 12 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the water level (W) of gauge DRESDEN on the Elbe in WSV PEGELONLINE, the gauge service of Germany's federal waterways, is below 70 cm in the measurement for 12:00 UTC on 12 December 2026 (timestamp 2026-12-12T13:00:00+01:00), else No; exactly 70 cm is No. The source lists the 15-minute measurements from 11:30 to 12:30 UTC on that day, each with a "timestamp" and a "value" in cm: the deciding value is the one whose timestamp is 2026-12-12T13:00:00+01:00. If that measurement is missing, the nearest one in the list decides (the earlier one if two are equally near). Before the measurements exist the source answers an empty list, "[]", and that does not decide. The value as PEGELONLINE shows it when the source is first read at or after 13:00 UTC on 12 December 2026 counts, even if corrected later. If the list is still empty at the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: the 12:00 UTC readings were 84 cm on 30 November, 67 cm on 1 December, 68 cm on 5 December and 73 cm on 7 December 2026, and the gauge's mean low-water level (MNW) is 67 cm. Trading closes at 06:00 UTC on 12 December 2026, six hours before the measurement. ${TOY}`,
    resolutionSource: 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/DRESDEN/W/measurements.json?start=2026-12-12T11:30:00%2B00:00&end=2026-12-12T12:30:00%2B00:00',
    closeTs: utc('2026-12-12T06:00:00Z'),
    decidesAt: '2026-12-12T13:00:00Z',
    resolutionDeadline: utc('2026-12-16T12:00:00Z'),
    category: 8,
  },
  {
    key: 'usdm-dec15-drought-35',
    question: 'Will less than 35% of the contiguous United States be in drought on the US Drought Monitor map of 15 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the US Drought Monitor's statistics for the map dated 15 December 2026 show less than 35.00% of the area of the contiguous United States in moderate drought or worse (categories D1 to D4), else No; exactly 35.00 resolves No. The source is the Drought Monitor's data service, a CSV with the columns MapDate, AreaOfInterest, None, D0, D1, D2, D3, D4: the deciding value is the D1 column (cumulative: the share of area in D1 or worse) of the row whose MapDate is 20261215 and whose AreaOfInterest is CONUS. Rows for other dates and the "Total" rows (all states and Puerto Rico) do not count. The map is released at 13:30 UTC on Thursday 17 December 2026; a read with no row for 20261215 does not decide, and the value shown when the source is read at or after 16:00 UTC on 17 December counts. If that row does not appear before the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: the CONUS D1 share fell from 49.49% on 27 October to 40.19% on 24 November and 37.83% on 1 December 2026. Trading closes at 12:00 UTC on 14 December 2026, a day before the map's data cut-off. ${TOY}`,
    resolutionSource: 'https://usdmdataservices.unl.edu/api/USStatistics/GetDroughtSeverityStatisticsByAreaPercent?aoi=us&startdate=11/3/2026&enddate=12/21/2026&statisticsType=1',
    closeTs: utc('2026-12-14T12:00:00Z'),
    decidesAt: '2026-12-17T16:00:00Z',
    resolutionDeadline: utc('2026-12-21T12:00:00Z'),
    category: 8,
  },
  {
    key: 'nohrsc-snow-dec18-25',
    question: 'Will snow cover at least 25% of the contiguous United States on 18 December 2026, per NOAA?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the National Snow Analysis of NOAA's National Operational Hydrologic Remote Sensing Center (NOHRSC) for 18 December 2026 gives "Area Covered By Snow" as 25.0% or more, else No. The source is the analysis page for that date: the deciding value is the percentage after "Area Covered By Snow:", and it counts only when the date printed before it reads "December 18, 2026". Asked for a day that has no analysis yet, the page shows the latest analysis under its own date, and that does not decide. "Area Covered Last Month" and the regional pages do not count. The value shown when the source is read at or after 00:00 UTC on 19 December 2026 counts. If the page does not show an analysis dated 18 December 2026 before the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: snow covered 8.2% of the area on 1 December and 19.4% on 7 December 2026; on 18 December it covered 21.6% in 2025, 20.8% in 2024 and 14.3% in 2023. Trading closes at 00:00 UTC on 18 December 2026, when that day begins. ${TOY}`,
    resolutionSource: 'https://www.nohrsc.noaa.gov/nsa/index.html?region=National&year=2026&month=12&day=18&units=e',
    closeTs: utc('2026-12-18T00:00:00Z'),
    decidesAt: '2026-12-19T00:00:00Z',
    resolutionDeadline: utc('2026-12-22T12:00:00Z'),
    category: 8,
  },
  {
    key: 'uk-singles-dec18-step-into-christmas',
    question: 'Will "Step Into Christmas" rank above "All I Want for Christmas Is You" on the UK Official Singles Chart dated 18 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if, on the Official Charts Company's Official Singles Chart Top 100 dated 18 December 2026, the entry titled "STEP INTO CHRISTMAS" has a lower "Number" (a better position) than the entry titled "ALL I WANT FOR CHRISTMAS IS YOU", else No. The source is that chart's page, whose entries read "Number <position> <TITLE> <ARTIST>": match on the song title, whatever the artist credit. If "STEP INTO CHRISTMAS" is in the Top 100 and the other song is not, the market resolves Yes; if "STEP INTO CHRISTMAS" is not in the Top 100, it resolves No. The page counts only when it shows "Official Singles Chart Top 100 on 18/12/2026" with the week "18 December 2026 - 24 December 2026": until that chart is published, on the evening of Friday 18 December, the address shows the latest earlier chart under its own date, and that does not decide. Only the chart's own list counts, not readers' comments further down the page. The chart shown when the source is read at or after 20:00 UTC on 18 December 2026 decides. If the page never shows the chart dated 18 December before the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: the chart is compiled from sales and streams of 11 to 17 December; on the chart dated 4 December 2026 "All I Want for Christmas Is You" was No. 5 and "Step Into Christmas" No. 10, and on 12 December 2025 they were No. 3 and No. 18. Trading closes at 04:00 UTC on 12 December 2026, before any figure for that sales week is published. ${TOY}`,
    resolutionSource: 'https://www.officialcharts.com/charts/singles-chart/20261218/7501/',
    closeTs: utc('2026-12-12T04:00:00Z'),
    decidesAt: '2026-12-18T20:00:00Z',
    resolutionDeadline: utc('2026-12-22T12:00:00Z'),
    category: 4,
  },
  {
    key: 'netflix-bad-day-dec13-30m',
    question: 'Will "Bad Day" reach 30 million views on Netflix\'s global Top 10 of English films for the week of 7-13 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if Netflix's weekly Top 10 data gives the film "Bad Day" 30,000,000 or more weekly views on the global list "Films (English)" for the week of 7 to 13 December 2026, else No. The source is Netflix's tab-separated file of all weekly global lists, newest week first, with the columns week, category, weekly_rank, show_title, season_title, weekly_hours_viewed, runtime, weekly_views, cumulative_weeks_in_top_10: the deciding value is weekly_views in the row whose week is 2026-12-13 (the Sunday that ends the week), whose category is "Films (English)" and whose show_title is "Bad Day". If the file has rows for the week 2026-12-13 but none for "Bad Day" in "Films (English)", the film missed the Top 10 and the market resolves No. Until Netflix publishes that week, due on Tuesday 15 December 2026, the file has no row dated 2026-12-13, and that does not decide. The value shown when the source is read at or after 00:00 UTC on 16 December 2026 counts; hours viewed, other lists and later revisions do not. If the file shows no rows for that week by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: "Bad Day", a comedy with Cameron Diaz, is due on Netflix on 11 December 2026; in the week ending 29 November the top English film had 20.5 million views, and "Guarding Stars" opened with 27.6 million a week earlier. Trading closes at 04:00 UTC on 14 December 2026, more than a day before Netflix publishes the week's figures. ${TOY}`,
    resolutionSource: 'https://www.netflix.com/tudum/top10/data/all-weeks-global.tsv',
    closeTs: utc('2026-12-14T04:00:00Z'),
    decidesAt: '2026-12-16T00:00:00Z',
    resolutionDeadline: utc('2026-12-19T12:00:00Z'),
    category: 4,
  },
  {
    key: 'dune3-opening-2026w51-90m',
    question: 'Will Dune: Part Three gross at least $90 million in its domestic opening weekend, 18-20 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Gross of Dune: Part Three (Warner Bros.) on Box Office Mojo's domestic (US and Canada) weekend chart for 2026 weekend 51, Friday 18 - Sunday 20 December 2026, is $90,000,000 or more, else No. The deciding value is the "Gross" column of the film's row in that weekend's table, the three-day weekend gross as Box Office Mojo records it. The deciding source is that chart, read at or after 12:00 UTC on 22 December 2026, by when Monday's actual figures have replaced Sunday's studio estimates; the figure shown then decides, whether Box Office Mojo marks it as an actual or an estimate, and later revisions are ignored. The page shows "No data available" until the weekend's figures arrive; the chart for weekend 49 (boxofficemojo.com/weekend/2026W49/) shows the layout. If the chart has no data for that weekend by the resolution deadline, or has data but no row for Dune: Part Three (its release moved), no outcome is voted and the market is cancelled. Background, not part of the rule: Dune: Part Two opened with $82,505,391 on 1-3 March 2024; published forecasts for Part Three range from about $75 million to $115 million, and Avengers: Doomsday opens on the same day. Trading closes at 17:00 UTC on 17 December 2026, before Thursday previews. ${TOY}`,
    resolutionSource: 'https://www.boxofficemojo.com/weekend/2026W51/',
    closeTs: utc('2026-12-17T17:00:00Z'),
    decidesAt: '2026-12-22T12:00:00Z',
    resolutionDeadline: utc('2026-12-29T00:00:00Z'),
    category: 4,
  },
  {
    key: 'house-rollcalls-dec14-18-12',
    question: 'Will the US House of Representatives hold at least 12 roll-call votes in the week of 14-18 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Clerk of the US House of Representatives records 12 or more roll-call votes dated from Monday 14 December to Friday 18 December 2026, else No. The source is the Clerk's own table of the House's 2026 roll-call votes from number 300 up, newest first, one row a vote in the form "Roll, Date, Issue, Question, Result, Title/Description", with dates written like "3-Dec" (Washington time). The count is the number of rows dated 14-Dec, 15-Dec, 16-Dec, 17-Dec or 18-Dec: it equals the highest roll number among those rows minus the highest roll number dated 13-Dec or earlier, and it is 0 if no row carries one of those dates, as in a week when the House does not sit, which resolves No. Every numbered row counts, quorum calls included, as the Clerk lists them. If the numbering passes 399, the rows from 400 up are at clerk.house.gov/evslegacy/2026/ROLL_400.asp and count as well. The table shown when the source is read at or after 12:00 UTC on 19 December 2026 decides, by when every vote of Friday 18 December (Washington time) is listed; votes dated 19 December or later do not count, and later corrections are ignored. If the table cannot be read by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: on 8 December the table's newest row was roll 339, dated 3-Dec; by the Clerk's tables the House's 25 voting weeks of 2026 so far had between 4 and 34 roll-call votes, with a median of 13, and the last three had 9, 4 and 12. Trading closes at 04:00 UTC on 12 December 2026, before the week begins. ${TOY}`,
    resolutionSource: 'https://clerk.house.gov/evslegacy/2026/ROLL_300.asp',
    closeTs: utc('2026-12-12T04:00:00Z'),
    decidesAt: '2026-12-19T12:00:00Z',
    resolutionDeadline: utc('2026-12-23T12:00:00Z'),
    category: 1,
  },
  {
    key: 'house-failed-vote-dec14-18',
    question: 'Will the US House of Representatives vote down any question in a roll-call vote in the week of 14-18 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the Clerk of the US House of Representatives records at least one roll-call vote dated from Monday 14 December to Friday 18 December 2026 with the result "F" (Failed), else No. The source is the Clerk's own table of the House's 2026 roll-call votes from number 300 up, newest first, one row a vote in the form "Roll, Date, Issue, Question, Result, Title/Description", with dates written like "3-Dec" (Washington time) and the result as one letter: P for Passed, F for Failed, A for Agreed To. Any question counts: a bill, an amendment, a resolution, a motion to recommit or a motion to suspend the rules; only the letter in the Result column decides. If the House holds no roll-call vote in those five days, or every vote of those days shows P or A, the market resolves No. If the numbering passes 399, the rows from 400 up are at clerk.house.gov/evslegacy/2026/ROLL_400.asp and count as well. The table shown when the source is read at or after 12:00 UTC on 19 December 2026 decides, by when every vote of Friday 18 December is listed; a later reading counts the same, and later corrections are ignored. If the table cannot be read by the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: by the Clerk's tables, 83 of the House's 339 roll-call votes of 2026 up to 3 December failed, most of them motions to recommit and amendments; 20 of its 25 voting weeks had at least one failed vote, but none of the last four (the weeks of 14 September, 9 November, 16 November and 30 November). Trading closes at 04:00 UTC on 14 December 2026, before the week begins in Washington. ${TOY}`,
    resolutionSource: 'https://clerk.house.gov/evslegacy/2026/ROLL_300.asp',
    closeTs: utc('2026-12-14T04:00:00Z'),
    decidesAt: '2026-12-19T12:00:00Z',
    resolutionDeadline: utc('2026-12-23T12:00:00Z'),
    category: 1,
  },
  {
    key: 'senate-rollcall-dec19-23',
    question: 'Will the US Senate hold a roll call vote between 19 and 23 December 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the U.S. Senate's official list of roll call votes for the 119th Congress, 2nd session, shows at least one vote dated 19, 20, 21, 22 or 23 December 2026, else No. Any numbered roll call vote counts, whatever its question or result: on a nomination, a cloture motion, an amendment or a bill. Business done by voice vote or unanimous consent has no roll call and does not count, and neither does a session without votes: if the Senate has left Washington for the year, or meets only in pro forma sessions, the market resolves No. Dates are as the list gives them, in the form "Dec 19" (Washington time); the newest votes are listed first, so the votes of those days, if any, stand at the top of the list. The deciding source is that list on senate.gov, read at or after 12:00 UTC on 24 December 2026, by when every vote of 23 December is listed: Yes if any row carries one of those five dates, No if none does. A later reading counts the same. If the list is unreachable until the resolution deadline, no outcome is voted and the market is cancelled. Background, not part of the rule: on 8 December the newest vote on the list was No. 294, dated Dec 07; a stopgap enacted in September 2026 funds the government through 11 December 2026, and Congress is in its lame-duck session after the 3 November midterms, so how long the Senate stays before Christmas depends on the funding talks. Trading closes at 04:00 UTC on 18 December 2026, a day before the window opens. ${TOY}`,
    resolutionSource: 'https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.htm',
    closeTs: utc('2026-12-18T04:00:00Z'),
    decidesAt: '2026-12-24T12:00:00Z',
    resolutionDeadline: utc('2026-12-30T12:00:00Z'),
    category: 1,
  },
];

/** The latest BTC/USD price from its Pyth PriceUpdateV2 account (the turbo feed's), in whole dollars. */
async function btcUsd(): Promise<number> {
  return pythUsd('4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo', 'BTC/USD');
}

/** The latest price of a Pyth PriceUpdateV2 account. */
async function pythUsd(account: string, name: string): Promise<number> {
  const info = await conn.getAccountInfo(new PublicKey(account), 'confirmed');
  if (!info) throw new Error(`the ${name} Pyth account is missing`);
  const d = info.data;
  let off = 8 + 32;
  off += d[off] === 0 ? 2 : 1; // VerificationLevel: Partial { num_signatures } or Full
  off += 32; // feed id
  const price = d.readBigInt64LE(off);
  const expo = d.readInt32LE(off + 16);
  const publish = Number(d.readBigInt64LE(off + 20));
  const age = Math.floor(Date.now() / 1000) - publish;
  if (age > 3_600) throw new Error(`the ${name} price is ${age} s old`);
  return Number(price) * 10 ** expo;
}

/**
 * A short SOL market for a full cycle on devnet: trading closes ~75 min from now (the venue needs ≥ 1 h), the price is
 * read 10 min after the close from Coinbase's 1-minute candles (a source the AI resolver can read), and votes run until
 * 4 h after that (the vote and dispute windows need ≥ 90 min). The line is today's price rounded to the dollar, so the
 * question is open.
 */
async function shortSpec(): Promise<Spec> {
  const sol = await pythUsd('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE', 'SOL/USD');
  const line = Math.round(sol);
  const close = BigInt(Math.ceil((Date.now() / 1000 + 75 * 60) / 300) * 300);
  const at = close + 600n;
  const when = new Date(Number(at) * 1000);
  const hhmm = when.toISOString().slice(11, 16);
  const day = `${when.getUTCDate()} ${when.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })} ${when.getUTCFullYear()}`;
  const closeAt = new Date(Number(close) * 1000).toISOString().slice(11, 16);
  return {
    key: `sol-short-${when.toISOString().slice(0, 16).replace(/[-:T]/g, '')}`,
    question: `Will SOL be above $${line} at ${hhmm} UTC on ${day}?`,
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the open of the Coinbase SOL-USD 1-minute candle starting at ${hhmm} UTC on ${day} is above $${line}.00, else No. Trading closes at ${closeAt} UTC. Devnet demo market with toy collateral (mUSDC), made to show a full evidence, vote and claim cycle.`,
    resolutionSource: `https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=${at}&end=${at + 600n}`,
    closeTs: close,
    resolutionDeadline: at + 4n * 3_600n,
    // The candle is complete a minute after it starts: no AI or team vote before then.
    decidesAt: `${new Date(Number(at + 60n) * 1000).toISOString().slice(0, 19)}Z`,
  };
}

/** Three buckets around the live price, at round $5,000 marks: the middle one is $10,000 wide and centred near today's price. */
function btcBuckets(spec: Spec, price: number): Spec {
  const step = 5_000;
  const lo = Math.round(price / step) * step - step;
  const hi = lo + 2 * step;
  const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
  return {
    ...spec,
    outcomeLabels: [`Below ${usd(lo)}`, `${usd(lo)} to ${usd(hi)}`, `Above ${usd(hi)}`],
    description: `Resolves on the Pyth BTC/USD price published closest to 00:00 UTC on 1 January 2027: below ${usd(lo)}, from ${usd(lo)} up to ${usd(hi)}, or above ${usd(hi)}. Trading closes at 23:00 UTC on 31 December. Devnet demo market with toy collateral (mUSDC).`,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Retries a call the service refused before sending anything because the public RPC rate-limits it (503/429). */
async function again<T>(what: string, f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      if (i >= 6 || !/^rpc_(rate_limited|unavailable)$/.test(code)) throw e;
      const wait = Math.max(10, (e as { retryAfter?: number }).retryAfter ?? 0) * 1000;
      console.log(`${what}: ${code}; retry in ${wait / 1000} s`);
      await sleep(wait);
    }
  }
}
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 120_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(2_000);
  }
}
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/devnet-demo-user.json`, 'utf8')) as number[]));
if (user.publicKey.toBase58() !== '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4') throw new Error('devnet-demo-user.json is not the expected key');
const userUsdc = spl.getAssociatedTokenAddressSync(MUSDC, user.publicKey);
const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), user.secretKey.subarray(0, 32))), origin: origin(user.publicKey) };

async function sync() {
  const leaves = toWalletLeaves(await api.allTrees());
  return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent: (await api.allNullifiers()).nullifiers }) };
}
const usdcNotes = (notes: OwnedNote[]) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === USDC_CLASS.kind && n.asset === USDC_CLASS.asset && n.sub === USDC_CLASS.sub)
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));

async function ensureNote(amount: bigint) {
  const { notes } = await sync();
  if ((usdcNotes(notes)[0]?.amount ?? 0n) >= amount) return;
  const bal = (await spl.getAccount(conn, userUsdc, 'confirmed').catch(() => null))?.amount ?? 0n;
  if (bal < DEPOSIT) throw new Error(`the demo user holds ${Number(bal) / 1e6} mUSDC, less than the ${Number(DEPOSIT) / 1e6} mUSDC deposit`);
  const cfg = await api.config();
  const screen = await api.screen(user.publicKey.toBase58());
  const dep = prepareDeposit(keys, DEPOSIT);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: user.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: user.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [user], { commitment: 'confirmed', maxRetries: 5 });
  console.log(`deposit ${Number(DEPOSIT) / 1e6} mUSDC (public by design): ${explorer(sig)}`);
  const t = await waitFor('the deposit', () => conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const d = eventsFromTransaction(t).find((e) => e.name === 'Deposited');
  if (!d || d.name !== 'Deposited') throw new Error('no Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(d.index));
}

async function create(spec: Spec) {
  const meta = await again('metadata', () => api.postVenueMetadata({
    question: spec.question, outcomeLabels: spec.outcomeLabels, description: spec.description, category: spec.category ?? 3, resolutionSource: spec.resolutionSource,
    ...(spec.decidesAt ? { decidesAt: spec.decidesAt } : {}),
  }));
  const market = new PublicKey(meta.market_pda);
  const marketId = BigInt(meta.market_id);
  const cfg = await again('config', () => api.config());
  // The venue books its creation fee into the market's fee pot and pools the rest: spend LIQUIDITY + the fee.
  const amount = LIQUIDITY + BigInt(cfg.venue?.creation_fee ?? '0');
  await ensureNote(amount);
  const { trees, notes } = await sync();
  const note = usdcNotes(notes).find((n) => n.amount >= amount)!;
  const n = spec.outcomeLabels.length;
  const q = await again('quote', () => api.quote({ action: 'mkt_create', amount, market: market.toBase58(), side: n, slippageBps: 300 }));
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: ACTION.MKT_CREATE, side: n, market, marketId, outAmount: amount,
    fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER,
    feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
    create: { metadataHash: hexToBytes(meta.hash), closeTs: spec.closeTs, resolutionDeadline: spec.resolutionDeadline },
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market)));
  if (res.status !== 'confirmed') throw new Error(`${spec.key}: relay ${res.status}`);
  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  if (tx.meta?.err) throw new Error(`${spec.key} failed on chain: ${JSON.stringify(tx.meta.err)}`);
  const signers = tx.transaction.message.staticAccountKeys;
  if (signers.some((k) => k.equals(user.publicKey) || k.equals(userUsdc))) throw new Error(`${spec.key}: the user's key or mUSDC account is in the transaction`);
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  if (leaves) await waitFor('the indexer', async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  console.log(`${spec.key}: market ${marketId} ${market.toBase58()}, ${n} outcomes, ${Number(amount) / 1e6} mUSDC (creation fee included): ${explorer(res.signature)}`);
  return { key: spec.key, question: spec.question, outcomes: spec.outcomeLabels, market: market.toBase58(), marketId: marketId.toString(), signature: res.signature };
}

interface Review { scores: Record<string, number>; critiques: string[]; duplicate_of?: string | null; ready: boolean }
/** Reviews already paid for (the resolver allows a client ten AI calls an hour), keyed by spec key + a hash of its text. */
const REVIEWS = `${DIR}/venue-event-reviews.json`;
const specHash = (s: Spec) =>
  createHash('sha256').update(JSON.stringify([s.question, s.outcomeLabels, s.description, s.resolutionSource, String(s.closeTs), String(s.resolutionDeadline)])).digest('hex').slice(0, 16);
function cachedReviews(): Record<string, Review & { hash: string }> {
  return existsSync(REVIEWS) ? JSON.parse(readFileSync(REVIEWS, 'utf8')) : {};
}
/** The venue's open markets, sent with each review for its duplicate check (as the create page sends them). */
let openMarkets: { id: string; question: string }[] | null = null;
async function existingMarkets(): Promise<{ id: string; question: string }[]> {
  if (openMarkets) return openMarkets;
  const listed = await api.venueMarkets({ phase: 'trading', limit: 80 }).catch(() => null);
  openMarkets = (listed?.markets ?? [])
    .map((m) => ({ id: m.market_id, question: (m.metadata?.question ?? '').slice(0, 500) }))
    .filter((m) => m.question);
  return openMarkets;
}

/**
 * The create page's AI review of a spec (services/resolver POST /review): five 1-10 scores (the fifth: manipulation and
 * insider risk), critiques, the open market it duplicates if any; ready = all ≥ 7 and no duplicate.
 */
async function review(spec: Spec): Promise<Review> {
  const iso = (t: bigint) => new Date(Number(t) * 1000).toISOString();
  const existing = await existingMarkets();
  // POST /review takes at most 4 KB: shorten the open markets' questions, then send fewer of them, to fit.
  const bodyOf = (list: { id: string; question: string }[]) => JSON.stringify({
    question: spec.question, rules: spec.description, source: spec.resolutionSource, closes_at: iso(spec.closeTs), resolution_deadline_at: iso(spec.resolutionDeadline),
    ...(spec.decidesAt ? { decides_at: spec.decidesAt } : {}),
    ...(list.length ? { existing: list } : {}),
  });
  let list = existing;
  if (Buffer.byteLength(bodyOf(list)) > 4000) list = list.map((m) => ({ id: m.id, question: m.question.slice(0, 90) }));
  while (list.length && Buffer.byteLength(bodyOf(list)) > 4000) list = list.slice(0, -1);
  const r = await fetch(`${RESOLVER_URL}/review`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: bodyOf(list),
  });
  const j = (await r.json()) as Review & { error?: string };
  if (!r.ok || !j.scores) throw new Error(`${spec.key}: review answered ${r.status}${j.error ? `: ${j.error}` : ''}`);
  return j;
}

const FORECASTS = `${DIR}/venue-event-forecasts.json`;
interface Forecast { bps: number[]; reasoning: string; model: string; promptSha256: string; at: string }

/** The evidence judge's house forecast for a market (no evidence yet): the price it opens at. */
async function houseForecast(spec: Spec, marketId: string): Promise<Forecast> {
  const all: Record<string, Forecast> = existsSync(FORECASTS) ? JSON.parse(readFileSync(FORECASTS, 'utf8')) : {};
  if (all[spec.key]) return all[spec.key]!;
  const at = new Date().toISOString();
  if (/^https:/.test(RESOLVER_URL)) {
    // The site's resolver (RESOLVER_URL=https://veiledmarkets.xyz/ai): its public POST /forecast, the same house
    // forecast the judge refreshes from; /internal/judge is not reachable through the site.
    const iso = (t: bigint) => new Date(Number(t) * 1000).toISOString();
    const r = await fetch(`${RESOLVER_URL}/forecast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        market_id: marketId, question: spec.question, outcomes: spec.outcomeLabels, rules: spec.description, source: spec.resolutionSource,
        closes_at: iso(spec.closeTs), resolution_deadline_at: iso(spec.resolutionDeadline),
      }),
    });
    const j = (await r.json()) as { bps?: number[]; reasoning?: string; model?: string; prompt_sha256?: string; error?: string };
    if (!r.ok || !j.bps) throw new Error(`${spec.key}: forecast answered ${r.status}${j.error ? `: ${j.error}` : ''}`);
    const f = { bps: j.bps, reasoning: j.reasoning ?? '', model: j.model ?? '', promptSha256: j.prompt_sha256 ?? '', at };
    writeFileSync(FORECASTS, JSON.stringify({ ...all, [spec.key]: f }, null, 2));
    return f;
  }
  const token = readFileSync(`${DIR}/ai-internal-token`, 'utf8').trim();
  const r = await fetch(`${RESOLVER_URL}/internal/judge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-token': token },
    body: JSON.stringify({
      market: {
        id: marketId, question: spec.question, outcomes: spec.outcomeLabels, rules: spec.description, source: spec.resolutionSource,
        closeTs: Number(spec.closeTs), resolutionDeadline: Number(spec.resolutionDeadline),
      },
      earlier: [], item: null, now: at,
    }),
  });
  const j = (await r.json()) as { pRefresh?: number[]; refresh?: { reasoning: string }; model?: string; promptSha256?: string[]; error?: string };
  if (!r.ok || !j.pRefresh) throw new Error(`${spec.key}: forecast answered ${r.status}${j.error ? `: ${j.error}` : ''}`);
  const f = { bps: j.pRefresh, reasoning: j.refresh?.reasoning ?? '', model: j.model ?? '', promptSha256: j.promptSha256?.[0] ?? '', at };
  writeFileSync(FORECASTS, JSON.stringify({ ...all, [spec.key]: f }, null, 2));
  return f;
}

/** One private MKT_BUY by the demo user (quote → plan → prove → relay → read back). */
async function privateBuy(key: string, market: PublicKey, marketId: bigint, side: number, amount: bigint) {
  await ensureNote(amount);
  const { trees, notes } = await sync();
  const note = usdcNotes(notes).find((x) => x.amount >= amount)!;
  const cfg = await again('config', () => api.config());
  const q = await again('quote', () => api.quote({ action: 'mkt_buy', amount, market: market.toBase58(), side, slippageBps: 300 }));
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: ACTION.MKT_BUY, side, market, marketId, outAmount: amount,
    fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_output), recipient: null, programId: PROGRAM_ID,
    cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market)));
  if (res.status !== 'confirmed') throw new Error(`${key}: buy relay ${res.status}`);
  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  if (tx.meta?.err) throw new Error(`${key}: buy failed on chain: ${JSON.stringify(tx.meta.err)}`);
  if (tx.transaction.message.staticAccountKeys.some((k) => k.equals(user.publicKey) || k.equals(userUsdc))) throw new Error(`${key}: the user's key is in the buy`);
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  if (leaves) await waitFor('the indexer', async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  return res.signature;
}

/** Moves an untraded event market to the judge's house forecast with private buys (at most 12). */
async function openAtForecast(m: { key: string; market: string; marketId: string }) {
  const spec = EVENT_SPECS.find((s) => s.key === m.key);
  if (!spec) return;
  let v = await again('market', () => api.venueMarket(m.marketId));
  if (!v.trading_open) return void console.log(`${m.key}: trading is closed; not opened`);
  const f = await houseForecast(spec, m.marketId);
  const n = spec.outcomeLabels.length;
  const label = (bps: number[]) => bps.map((b, i) => `${spec.outcomeLabels[i]} ${(b / 100).toFixed(1)}%`).join(', ');
  console.log(`${m.key}: house forecast ${label(f.bps)} (${f.model}): ${f.reasoning.slice(0, 160)}`);
  for (let i = 0; i < 12; i++) {
    const reserves = [0, 1, 2, 3].map((k) => BigInt(v.reserves[k] ?? '0')) as [bigint, bigint, bigint, bigint];
    const venue = v.venue!;
    const plan = planOpeningBuys(reserves, n, f.bps, {
      protocolBps: BigInt(venue.protocol_fee_bps), creatorBps: BigInt(venue.creator_fee_bps), maxBuyBps: venue.max_buy_bps,
      minBuy: BigInt(venue.min_trade), maxSpend: 150_000_000n,
    });
    const first = plan.buys[0];
    if (!first) return void console.log(`${m.key}: at ${label(plan.prices)}, the forecast (target ${label(plan.target)})`);
    if (i === 0 && BigInt(v.trades) > 0n && !RESUME) return void console.log(`${m.key}: already traded; not opened`);
    const sig = await privateBuy(m.key, new PublicKey(m.market), BigInt(m.marketId), first.outcome, first.amountIn);
    console.log(`${m.key}: buy ${spec.outcomeLabels[first.outcome - 1]} ${Number(first.amountIn) / 1e6} mUSDC (${plan.buys.length - 1} more planned): ${explorer(sig)}`);
    const before = v.reserves.join();
    v = await waitFor(`${m.key} reserves to update`, async () => {
      const next = await api.venueMarket(m.marketId);
      return next.reserves.join() !== before ? next : null;
    });
  }
}

async function main() {
  const done: { key: string }[] = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as { markets: { key: string }[] }).markets : [];
  const btc = await btcUsd();
  const specs = SHORT
    ? [await shortSpec()]
    : EVENTS
      ? EVENT_SPECS.filter((s) => !done.some((d) => d.key === s.key) && (!ONLY || ONLY.includes(s.key)))
      : SPECS.map((s) => (s.key === 'btc-buckets-jan1' ? btcBuckets(s, btc) : s)).filter((s) => !done.some((d) => d.key === s.key));
  console.log(`BTC/USD now ${btc.toFixed(0)}; ${specs.length} market(s) to create`);
  for (const s of specs) console.log(`- ${s.key}: ${s.question} [${s.outcomeLabels.join(' | ')}] closes ${new Date(Number(s.closeTs) * 1000).toISOString()}`);
  if (DRY) return;
  const reviews = new Map<string, Review>();
  if (EVENTS || REVIEW) {
    const cache = cachedReviews();
    for (const s of specs) {
      const hit = cache[s.key]?.hash === specHash(s) ? cache[s.key] : undefined;
      let r: Review;
      try {
        r = hit ?? (await review(s));
      } catch (e) {
        if (!/answered 429/.test((e as Error).message)) throw e;
        console.log(`the resolver's AI limit for this hour is reached at ${s.key}: the rest wait for the next run`);
        break;
      }
      if (!hit) writeFileSync(REVIEWS, JSON.stringify({ ...cache, [s.key]: { ...r, hash: specHash(s) } }, null, 2));
      if (!hit) cache[s.key] = { ...r, hash: specHash(s) };
      reviews.set(s.key, r);
      const sc = Object.entries(r.scores).map(([k, v]) => `${k} ${v}`).join(', ') + (r.duplicate_of ? `, duplicates market ${r.duplicate_of}` : '');
      console.log(`${r.ready ? 'READY' : 'NOT READY'} ${s.key}: ${sc}${r.critiques.length ? `\n    - ${r.critiques.join('\n    - ')}` : ''}`);
    }
    if (REVIEW) return;
  }
  const created = [...done];
  for (const s of specs) {
    const r = reviews.get(s.key);
    if (EVENTS && !r) {
      console.log(`skip ${s.key}: not reviewed yet`);
      continue;
    }
    if (r && !r.ready && !FORCE) {
      console.log(`skip ${s.key}: the AI review is not ready (rerun with --force to create it anyway)`);
      continue;
    }
    created.push({ ...(await create(s)), ...(r ? { review: r } : {}) });
    writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), markets: created }, null, 2));
  }
  if (OPEN) {
    for (const m of created as { key: string; market: string; marketId: string }[]) {
      if (!ONLY || ONLY.includes(m.key)) await openAtForecast(m);
    }
  }
  console.log(JSON.stringify({ venueDemoMarkets: 'done', report: OUT }));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
