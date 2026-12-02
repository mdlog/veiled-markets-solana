# 02: Problem evidence, competitive landscape, hackathon census

Researched 2026-12-02 for the Solana Foundation "Perps and Prediction Markets" hackathon (1 to 8 Dec 2026).
All URLs were accessed 2026-12-02. Each claim carries its source's publication date.

Marking conventions:
- **(snippet)**: I took the fact from a search-result summary and did not open the article. The fact is plausible, but check it before quoting to judges.
- **UNVERIFIED**: I could not confirm the fact.
- Every other claim comes from a page I opened directly.

Third-party text is quoted as data only.

---

## 0. Key findings

1. **Perps problem: strong evidence, recognized instantly.** On 1 June 2025, after James Wynn's ~$100M Hyperliquid liquidation, CZ posted that "if others can see your liquidation point, they could try to push the market to liquidate you" ([DL News, 2 Jun 2025](https://www.dlnews.com/articles/defi/cz-says-the-time-has-come-to-hide-some-trades-in-dark-pools)). Since then, at least six venues or tools have shipped some form of private perps: Aster, Paradex, GRVT, NEAR, Avail ShieldTX and xenonite. **None of them is on Solana.**
2. **Prediction-market problem: real, but the public story points the other way.** Most famous Polymarket "privacy" stories are insider-trading cases that were caught because the chain is public. These include:
   - the US soldier and the Maduro bet
   - the Israeli reservists
   - the Google engineer "AlphaRaccoon"

   Polymarket's CEO calls it "the least anonymous financial market of all time" (snippet, Aug 2026). A judge's first reaction to "private prediction market" will probably be "insider haven". The pitch has to answer that up front, for example with viewing keys and compliance disclosure.
3. **A direct analog launched seven weeks ago on another chain.** StarkWare's **OffMarket** opened to the public on 14 Oct 2026. It puts a Starknet ZK pool in front of Polymarket so positions are not linked to the user's account. It is capped at $1,000 per account and publishes no user numbers. It routes into existing liquidity instead of building a new venue ([The Block, 14 Oct 2026](https://theblock.co/news/ecosystems/2026-10-14-starkware-launches-offmarket-to-let-polymarket-users-trade-more-privately-418567)). Its weakness: each position still sits in a fresh, public Polygon wallet with visible P&L. Veiled Markets keeps positions as notes inside the pool.
4. **No live Solana product offers private positions for general prediction markets or perps.** The nearest ones:
   - **Benchdot Markets** (Arcium): a hiring "opportunity market" on mainnet since 24 Aug 2026, with stakes encrypted until close.
   - Four Arcium-listed confidential prediction-market projects (Melee, Epoch, Flew, Pythia): status unknown.
   - **GoDark** (planned Solana private perps): launch **UNVERIFIED**.
   - **Darklake** (ZK perps): never launched; acquired for $1.2M in April 2026.
5. **Solana privacy infrastructure went mainstream in November 2026.**
   - Helius **Privacy Rings** went live on 10 Nov.
   - **Solflare Private Mode**, built on Privacy Rings, went live on 15 Nov. Solflare is a judging partner.

   Private balances **cannot yet be used in dApps** ("swaps, staking, Earn and dApps currently work with your regular public balance") ([Solana Compass, 15 Nov 2026](https://solanacompass.com/news/solflare-launches-private-mode-with-helius-hiding-wallet-balances-and-payment-amounts)). Solflare also embeds Phoenix perps, and Phoenix is also a judging partner. "Spend a private balance into a private position" is an open gap in both judges' products.
6. **Hackathon census: zero privacy entries so far.** I found about 65 repos created since 20 Nov that fit this event, 47 of which name it in their README. Of those 47, 36 use the PREDICT pm-AMM. The field is crowded with plain YES/NO pm-AMM markets, 5- and 15-minute price rounds, and perps-plus-prediction-market hedging terminals. **None offers private positions.** Veiled's own AMM, turbo rounds and parlays are therefore undifferentiated. Privacy is the only clear gap. A separate wave of Privacy Rings builders exists (lending, wallets, payments) but is not targeting this event yet.

---

## 1. Problem evidence: harm from public positions

### 1.1 Ranked by how instantly a global judge recognizes it

| Rank | Evidence | Market | Strength | Cuts for or against privacy |
|---|---|---|---|---|
| 1 | **James Wynn liquidations and CZ's "dark pool perp DEX" call** (May–Jun 2025) | Perps | Very famous; CZ quote is explicit | **For** (but Hyperliquid's founder publicly disagreed, see 1.5) |
| 2 | **Prediction-market insider-trading cases**: Maduro soldier, Israeli reservists, Google engineer, MrBeast editor, Bloomberg's $200M of flagged trades (2026) | PM | Very famous, mainstream press | **Against.** Public chains helped catch them. Must be handled head-on. |
| 3 | **Théo, the French Trump whale**: Chainalysis linked 9 accounts, ~$79M profit (Nov 2024) | PM | Famous | Mixed. Shows a big trader split activity across accounts and was de-anonymized anyway. |
| 4 | **Copy-trading cost to copied traders**: ShieldTX study, median **63 bps** per trade (Oct 2026). GoQuant: market makers "rotate strategies every three weeks because they get copied" (Apr 2026) | Perps | Quantified, but vendor-sourced | **For** |
| 5 | **Crowd liquidation hunt**: 4,442 BTC 40x short targeted publicly; BTC +2.5% within minutes (Mar 2025, 10x Research) | Perps | Concrete | **For** |
| 6 | **Product launches validating demand**: OffMarket (Oct 2026), NEAR confidential perps (Sep 2026), ShieldTX (Oct 2026), Paradex Privacy Perps (Dec 2025), Aster hidden orders (Jun 2025), Solflare Private Mode (Nov 2026) | Both | Strong market signal | **For** |
| 7 | **Insider bets get copied by bots and whales**: an "Orca" bet before the June 2025 Iran strikes drew $300K of copycat bets (ACDC, Aug 2026) | PM | Concrete | Mixed. Copying is harmful only to an informed trader. |
| 8 | **Whale-tracking ecosystem**: Unusual Whales (3M+ X followers) launched Polymarket whale and insider tracking; @PolyWhaleAlerts and Hyperliquid whale/liquidation trackers | Both | Shows how much surveillance exists, not the harm | For |
| 9 | **Surveys**: none found on traders wanting hidden positions. Closest: CoinRabbit internal data, ~50% of high-net-worth clients targeted by scams linked to visible wallets | Both | Weak | For |

### 1.2 Perps: concrete cases

- **James Wynn, May–June 2025.**
  - He built a BTC long of ~$1.25B (11,588 BTC) by 24 May 2025.
  - About $110M was lost over the week, including 1,044.63 BTC liquidated on Friday 30 May ([The Block, 30 May 2025](https://www.theblock.co/news/ecosystems/2025-05-30-hyperliquid-trader-james-wynn-hit-with-over-100-million-loss-as-leveraged-bitcoin-trade-unravels-356341)).
  - Further liquidations: 240 BTC (~$25M) on 4 Jun, and 379 BTC (~$39M) on 6 Jun (snippet: [The Block, 4 Jun 2025](https://www.theblock.co/news/ecosystems/2025-06-04-crypto-trader-james-wynn-partial-liquidation-bitcoin-357056); [Arkham, 5 Jun 2025](https://info.arkm.com/research/james-wynn-out-of-the-market)).
  - Willy Woo argued that visible liquidation levels made large positions targets (snippet).
  - **Caveat:** Wynn publicised his own liquidation levels. An analyst also alleged he was counter-trading himself (snippet, 14 Jun 2025). I found no statement from Wynn himself that he was "hunted".
- **CZ, 1 Jun 2025** ([DL News, 2 Jun 2025](https://www.dlnews.com/articles/defi/cz-says-the-time-has-come-to-hide-some-trades-in-dark-pools)):
  - "Given recent events, I think now might be a good time for someone to launch a dark pool perp DEX"
  - "If others can see your liquidation point, they could try to push the market to liquidate you"
  - "Even if you got a billion dollars, others can gang up on you"
- **Crowd hunt, 16–18 Mar 2025** ([ForkLog, 18 Mar 2025](https://forklog.com/en/news/hyperliquid-opens-the-door-to-a-crowd-led-whale-hunt-says-10x-research)):
  - A trader opened a 4,442 BTC short at 40x with liquidation near $85.6K.
  - Trader CBB called for a collective squeeze, and BTC rose 2.5% within minutes.
  - The whale was **not** liquidated. He closed with ~$7.9M profit.
  - 10x Research: "Such transparency enables coordinated action by groups of traders, who can deliberately target those stop levels."
- **"Trump insider whale," Oct 2025.**
  - On Hyperliquid, the trader's last short was placed one minute before Trump's tariff post; profit was $150–200M.
  - Arkham labelled the wallet. On-chain sleuths tied it, tenuously, to Garrett Jin, who said CZ had shared "personal and private information" ([The Block, Oct 2025](https://www.theblock.co/post/374383/alleged-hyperliquid-whale-denies-trump-ties-thanks-cz-for-doxing-and-pitches-market-stabilization-fund); snippet).
  - This shows public positions lead to doxxing. It is also an insider-trading optics case.
- **Copy-trading cost, quantified (vendor study)** ([The Block, 28 Oct 2026](https://theblock.co/news/defi/2026-10-28-avail-launches-shieldtx-privacy-tool-targeting-copy-trading-bots-on-hyperliquid-431977)):
  - Avail's ShieldTX scanned 332,317 Hyperliquid wallets over 30 days.
  - The sample was 7 random top-100 traders and up to 175 follower wallets. A "copier" was defined as same coin and direction within 60 seconds, at least 10 times.
  - Result: a median **63 bps** added execution cost per copied trade.
  - 29% of the top 150 leaderboard accounts use subaccounts (self-help privacy).
  - An unnamed fund founder: "We had no idea the wallets had already been linked to us and were being actively copied."
  - Beta: 75 traders, ~$50M volume, 3,800+ wallets.
  - Caveat: n=7, vendor's own study.
- **Market makers' "alpha problem"** ([CoinDesk via KuCoin, 12 Apr 2026](https://www.kucoin.com/news/flash/market-makers-shift-to-private-exchanges-to-conceal-trading-strategies)):
  - GoQuant co-founder Denis Dariotis: a top Hyperliquid market maker has "to rotate their trading strategies every three weeks because they get copied."
  - [DL News, 24 Apr 2026](https://dlnews.com/articles/defi/godark-to-offer-crypto-dark-pools/): "You're basically just playing poker with your cards on the table, face up."

### 1.3 Prediction markets: concrete cases

- **Théo, the French whale (2024 US election).**
  - Four accounts (Fredi9999, Theo4, PrincessCaro, Michie) bet ~$45M on Trump.
  - Chainalysis linked **nine** accounts through funding patterns, timing and cash-outs to exchange deposit addresses, and estimated ~$79M net profit ([The Block, 7 Nov 2024](https://www.theblock.co/post/324996/french-polymarket-whale-us-election-profit-france-ban)).
  - France's ANJ opened an investigation into Polymarket (same source).
  - He spread bets across accounts to avoid moving prices (snippet: [Fortune, 2 Nov 2024](https://fortune.com/2024/11/02/french-whale-polymarket-30-million-donald-trump-election-bet-kamala-harris/)). This was self-help privacy, and chain analysis defeated it.
- **Insider bets get mirrored** ([Finance Magnates, 20 Aug 2026](https://financemagnates.com/fintech/polymarket-military-trades-may-be-broadcasting-insider-signals-to-bots-and-whales)):
  - The Anti-Corruption Data Collective (ACDC) flagged 556 "Orca" wallets. 152 of them made ~$8M on military markets with a 97.2% win rate.
  - One Orca bet placed hours before the June 2025 Iran strikes was followed by **$300K** of copycat bets from a bot and a large trader.
  - ACDC co-founder: unusual activity is "all right there on the internet."
- **Bloomberg Businessweek** ([Crypto Briefing, 29 Jul 2026](https://cryptobriefing.com/bloomberg-prediction-markets-manipulation-risks/)):
  - About 34,000 flagged trades, Aug 2025 to Jun 2026; ~$200M of suspicious volume in H1 2026.
  - The top 1% of flagged wallets took more than half the winnings.
  - **57% of flagged wallets were created less than 24h before the trade.** Fresh-wallet privacy is weak and is itself a signal.
- **Whale-tracking products.**
  - Unusual Whales (3M+ X followers) launched "Unusual Predictions": whale tracking, "smart money" filters, and insider-style flags, with Polymarket and Hashdive ([Finance Magnates, 20 Jan 2026](https://www.financemagnates.com/cryptocurrency/unusual-whales-extends-insider-radar-to-prediction-markets-with-unusual-predictions/)).
  - Others include @PolyWhaleAlerts, Edge Market (alerts for $500K+ trades), PolyTrack and Polymarket Sight Whale (snippet, product pages).
  - **No usage numbers found.** One Apify tracker listing shows 9 users.
- **Taiwan, May 2026.** A small Polymarket bet on a local election was tied to a real person, and the result was deferred prosecution ([Focus Taiwan, 6 May 2026](https://focustaiwan.tw/society/202605060009), snippet). Crypto press says police went from Polygonscan to exchange KYC (snippet; not confirmed by police).

### 1.4 Who explicitly asks for, or ships, private positions

| Who | What they said or did | Source |
|---|---|---|
| CZ (Binance co-founder) | Called for a dark pool perp DEX; "important to not let others know/see your orders" | [DL News, 2 Jun 2025](https://www.dlnews.com/articles/defi/cz-says-the-time-has-come-to-hide-some-trades-in-dark-pools) |
| Aster (YZi-backed perp DEX) | Hidden Orders shipped <3 weeks after CZ's call; later a privacy-default L1 (date not shown) | [The Defiant, undated](https://thedefiant.io/news/defi/aster-dex-launches-hidden-orders-following-cz-s-call-for-dark-pool-perpetuals-trading); snippet: GlobeNewswire, 23 Jun 2025 |
| Paradex | "Privacy Perps": only the account holder and Paradex see orders, positions and balances | [Crypto Briefing, 15 Dec 2025](https://cryptobriefing.com/paradex-privacy-perps-upgrade/) |
| GRVT (ZKsync validium) | $19M Series A for "privacy-first" trading. CEO: "privacy gaps … expose users to exploitation"; "we've seen those cases where they do get hunted" (snippet) | [PR Newswire, 19 Sep 2025](https://www.prnewswire.com/in/news-releases/grvt-raises-19m-to-pioneer-privacy-first-onchain-finance-and-unlock-trillion-dollar-markets-302561232.html) |
| NEAR | Perps on near.com "Confidential by Default" (Hyperliquid execution). Cites front-running, strategy copying and liquidation hunting | [CoinPedia, 18 Sep 2026](https://coinpedia.org/news/near-surges-21-as-it-launches-confidential-perps-powered-by-hyperliquid/amp/) |
| Avail ShieldTX | One wallet per Hyperliquid position. Targets wallets trading $500K+ | [The Block, 28 Oct 2026](https://theblock.co/news/defi/2026-10-28-avail-launches-shieldtx-privacy-tool-targeting-copy-trading-bots-on-hyperliquid-431977) |
| StarkWare (Eli Ben-Sasson) | OffMarket for Polymarket: "privacy matters and people would come to value it — even if it took years" | [The Block, 14 Oct 2026](https://theblock.co/news/ecosystems/2026-10-14-starkware-launches-offmarket-to-let-polymarket-users-trade-more-privately-418567) |
| GoQuant / GoDark | Market makers copied every ~3 weeks; planned Solana private perps | [DL News, 24 Apr 2026](https://dlnews.com/articles/defi/godark-to-offer-crypto-dark-pools/) |
| Solflare (judging partner) | Privacy Aggregator (2 Mar 2026), then Private Mode (15 Nov 2026). Co-CEO: "Privacy in crypto has been fragmented…"; "the layer that connects privacy supply to user demand" | [FF News, 2 Mar 2026](https://ffnews.com/news/solflare-launches-solanas-first-wallet-native-privacy-aggregator); [Solana Compass, 15 Nov 2026](https://solanacompass.com/news/solflare-launches-private-mode-with-helius-hiding-wallet-balances-and-payment-amounts) |
| a16z crypto | "Privacy will prove the key competitive moat in 2026" | snippet: [The Block, 7 Jan 2026](https://www.theblock.co/news/business/2026-01-07-andreessen-horowitz-crypto-privacy-2026-384590) |
| Public figures or employees betting on their own industry | **No explicit request found.** The only examples are insider cases (MrBeast editor, Google engineer), which hurt the narrative | see 1.5 |

### 1.5 Counter-evidence a judge will raise

- **Hyperliquid founder Jeff Yan** (reply to CZ): "Users are less likely to be successfully hunted if everyone knows liquidation and stop prices…" and "even dark pools can be gamed by insiders and operators" ([AMBCrypto, 3 Jun 2025](https://ambcrypto.com/hyperliquid-founder-fires-back-at-czs-dark-pools-proposal-details/)).
  - Implication: a private-perps design needs a clear answer on who can see liquidation levels. For example, xenonite encrypts margin to the keeper ("Not private from: the keeper") ([xenonite README](https://github.com/xenonitetrade/xenonite), repo created 1 Dec 2026).
- **Insider-trading enforcement depends on transparency.**
  - **US soldier Van Dyke (Maduro bet):** SDNY and CFTC parallel actions on 23 Apr 2026. This was the first CFTC insider case on event contracts. He allegedly routed funds through a foreign wallet and asked Polymarket to delete his account (snippet: [Skadden, Apr 2026](https://www.skadden.com/insights/publications/2026/04/sdny-cftc-announce-parallel-enforcement-actions); [NPR, 5 Jan 2026](https://npr.org/2026/01/05/nx-s1-5667232/polymarket-maduro-bet-insider-trading)).
  - **Google engineer Michele Spagnuolo ("AlphaRaccoon"):** charged 27 May 2026 with ~$1.2M in winnings. Prosecutors say he used "a privacy service for crypto transactions to cover up his bets" (snippet: [NPR, 27 May 2026](https://www.npr.org/2026/05/27/nx-s1-5836659/google-polymarket-insider-trading-doj-charges); [Cointelegraph, 28 May 2026](https://cointelegraph.com/news/us-charges-google-employee-with-insider-trading-on-polymarket)). **This is the worst-case story for a privacy pitch.**
  - **Israeli reservist and civilian:** indicted 12 Feb 2026 over Polymarket bets on IDF operations (snippet: [Bloomberg, 12 Feb 2026](https://www.bloomberg.com/news/articles/2026-02-12/israelis-charged-with-using-classified-intel-for-polymarket-bets)).
  - **Kalshi:** fined and suspended a MrBeast editor; 200 insider investigations in one year (snippet: [NPR, 25 Feb 2026](https://www.npr.org/2026/02/25/nx-s1-5726050/kalshi-insider-trading-enforcement-actions)). Kalshi catches insiders through **KYC and surveillance, not public positions.** That is the model a private-but-compliant design can point to.
- **Polymarket CEO Shayne Coplan** at the CFTC Innovation Advisory Committee (20 Aug 2026): "It's all public. It's all on chain. It's the least anonymous financial market of all time." He cited 315+ wallet records handed to authorities, 90+ referrals and 2 arrests (snippet: [BeInCrypto](https://beincrypto.com/polymarket-surveillance-ex-fbi-traders/); primary transcript [CFTC IAC](https://www.cftc.gov/sites/default/files/2026/10/1792179761/IAC_Transcript082026.pdf) does not include his remarks in the part I saw).
- **ACDC recommends** mandatory KYC and withholding payouts on suspicious trades ([Finance Magnates, 20 Aug 2026](https://financemagnates.com/fintech/polymarket-military-trades-may-be-broadcasting-insider-signals-to-bots-and-whales)).
- **Short-duration markets are manipulable regardless of privacy.** A Stanford finding (15 Jul 2026): one-sided Binance bursts moved BTC seconds before Polymarket's 5-minute resolutions ([Crypto Briefing, 29 Jul 2026](https://cryptobriefing.com/bloomberg-prediction-markets-manipulation-risks/)). This is relevant to Veiled's 5-minute turbo rounds.

### 1.6 Surveys

- **No survey found** that measures demand for hidden trading positions.
- Closest: a CoinRabbit/ChangeNOW report (Aug 2026, internal data). Roughly 50% of high-net-worth clients faced targeted scams linked to visible wallet activity, and 30% use data-removal services (snippet: [Analytics Insight](https://www.analyticsinsight.net/cryptocurrency-analytics-insight/crypto-privacy-tools-support-both-security-and-compliance-coinrabbit-changenow-report-finds)). Weak: internal data, wealthy-client sample.

---

## 2. Competitive landscape

### 2a. Solana prediction markets and perps venues (as of Dec 2026)

**None of these offers private positions** unless noted.

| Venue | Status | Privacy | Source |
|---|---|---|---|
| **Jupiter Predict / Forecast** | Polymarket integration Feb 2026 (Kalshi integration earlier, per snippet). Forecast launched 4 Jun 2026 as "Solana's first fully native prediction market": multiple Prop AMMs quote, settles in JupUSD, starts with 15-min crypto markets, outcome tokens are native and integrable. Jup Predict ~$17M cumulative volume before Forecast ($5.3M in Apr 2026). | None mentioned. Jupiter is **"actively integrating" Privacy Rings** (no live date). | [Solana Compass, 5 Jun 2026](https://solanacompass.com/news/jupiter-launches-forecast-solanas-first-native-prediction-market-with-multi-market-maker-quoting); [Helius blog](https://www.helius.dev/blog/solana-privacy-rings) |
| **DFlow (Kalshi tokenized on Solana)** | Launched ~1 Dec 2025; Kalshi passed $2.8M Solana volume by Dec 2025 (snippet). DefiLlama later shows near-zero 30-day activity (snippet, undated). | None. DFlow is integrating Privacy Rings. | snippet: [The Block, 1 Dec 2025](https://www.theblock.co/news/business/2025-12-01-kalshi-tokenizes-thousands-of-its-prediction-markets-using-solana-380983) |
| **Drift BET to Velocity** | Drift was exploited on 1 Apr 2026 (~$280–295M) and rebranded to Velocity on 1 Jul 2026. Public access ~21 or 29 Sep 2026; source code released 17 Sep with an OtterSec audit (snippets). **Whether BET survived the relaunch: UNVERIFIED.** | None | snippet: [The Defiant](https://thedefiant.io/news/defi/drift-protocol-rebrands-to-velocity-dex-ahead-of-relaunch) |
| **Hedgehog Markets** | Listed as an active Solana prediction-market protocol, Q2 2026. GitHub activity only to Dec 2024. Current status UNVERIFIED. | None | [Solana Compass, 17 Sep 2026](https://solanacompass.com/news/prediction-market-monthly-volume-surged-to-437b-by-june-as-solana-earns-14mmonth) |
| **Triad Markets** | Brazil-focused; 15-min "Fast Markets"; fee table dated Oct 2026 (snippet, MadeOnSol) | None | snippet |
| **Melee Markets** | $3.5M seed (Variant, Sep 2025); open beta or waitlist. Arcium lists it as "Solana prediction markets with confidential order flow". Confidential order flow live? **UNVERIFIED.** | Claimed (Arcium list) | [Arcium ecosystem](https://www.arcium.com/ecosystem) (undated) |
| **PREDICT pm-AMM** (bounty sponsor) | Open-source pm-AMM used by 36 of the 47 event repos | None | census, section 3 |
| **Jupiter Perps** | Largest Solana perp venue. Q3 2026 volume $16.7B (−13% QoQ), ~60–80% share (snippets) | None | snippet: [Crypto Briefing](https://cryptobriefing.com/jupiter-top-dex-aggregator-q3-2026/) |
| **Phoenix (PhoenixTrade) perps** (judging partner) | Private beta Dec 2025. OI passed $10M on 28 Jul 2026; cumulative volume >$5B by mid-Nov (snippets). Embedded in **Solflare** (24 Aug 2026; 65+ markets, 25x) and **Decrypt** (11 Nov 2026). | None. Decrypt article mentions no position privacy. | [Solana Compass, 24 Aug 2026](https://solanacompass.com/news/solflare-adds-native-phoenixtrade-perps-giving-users-65-leveraged-markets-inside-the-wallet); [Crypto Briefing, 11 Nov 2026](https://cryptobriefing.com/decrypt-perpetual-futures-phoenix-solana/) |
| **Velocity (ex-Drift perps)** | See above | None | snippet |
| Solana-wide | Perps volume record $147B in Q2 2026 (snippet). Prediction-market protocols earn ~$1.4M/month in revenue (Apr–Jun 2026); global prediction-market volume $43.7B in June 2026 (CoinShares) | n/a | [Solana Compass, 17 Sep 2026](https://solanacompass.com/news/prediction-market-monthly-volume-surged-to-437b-by-june-as-solana-earns-14mmonth) |

### 2b. Privacy technology and projects on Solana

| Project | Status (date) | What it hides | Relevance | Source |
|---|---|---|---|---|
| **Helius Solana Privacy Rings** | **Mainnet 10 Nov 2026** (default ring). Custom rings, including "anonymous" ones that hide counterparties, are in audit with Q4 2026 target. | Default ring: asset and amount hidden, **wallets visible**. Supports SOL, SPL and Token-2022. Proofs via Helius prover; XARK toolchain for custom circuits. Live integrations: Decrypt, ORE, Aurora Intents. Integrating: Backpack, **DFlow, Jupiter**, Squads, Titan. | **Biggest platform threat and biggest opportunity.** Veiled could build on it instead of its own pool. It does not yet hide *who* holds a position. | [Helius blog](https://www.helius.dev/blog/solana-privacy-rings); [Solana Foundation, 10 Nov 2026](https://solana.com/news/solana-privacy-rings-bring-programmable-privacy-onchain) (fetch rate-limited; date via search) |
| **Solflare Private Mode** (judging partner) | Live 15 Nov 2026 on Privacy Rings | Balance, assets and payment amounts hidden; who paid whom is visible. **Cannot be used for swaps, staking or dApps.** | Gap Veiled can fill | [Solana Compass, 15 Nov 2026](https://solanacompass.com/news/solflare-launches-private-mode-with-helius-hiding-wallet-balances-and-payment-amounts) |
| **Arcium** (MPC) | Mainnet Alpha 2 Feb 2026 (snippet). Benchdot Markets live 24 Aug 2026. | Encrypted compute | Five confidential prediction-market projects listed (Bench, Melee, Epoch, Flew, Pythia); **no perps listed** | [Solana Compass, 25 Aug 2026](https://solanacompass.com/news/arciums-benchdot-markets-goes-live-on-solana-with-767m-in-alpha-stake-volume); [Arcium ecosystem](https://www.arcium.com/ecosystem) |
| **Benchdot Markets** (Arcium) | **Mainnet 24 Aug 2026.** Devnet alpha: $7.67M stake volume, 900 participants, 12 markets. | Stake positions encrypted "while the market is live"; resolve at close. Amount privacy unclear. | **Only live Solana product with private PM positions**, but hiring-only and loss-free (wrong stakes refunded) | [Solana Compass, 25 Aug 2026](https://solanacompass.com/news/arciums-benchdot-markets-goes-live-on-solana-with-767m-in-alpha-stake-volume) |
| **Umbra** (on Arcium) | Public wallet 27 Mar 2026 (snippet). TVL ~$233K (Oct 2026), despite $155M ICO commitments reported earlier. | Shielded transfers, encrypted swaps | Low usage | snippet: [The Block, 27 Mar 2026](https://theblock.co/news/ecosystems/2026-03-27-umbra-opens-privacy-wallet-to-the-public-on-solana-powered-by-arciums-encrypted-execution-engine-394892); [DefiLlama](https://defillama.com/protocol/umbra-privacy) |
| **Elusiv** | **Dead.** Sunset announced 29 Feb 2024; team pivoted to Arcium. | n/a | Failure precedent | [SIP blog, 12 Jan 2026](https://sip-blog.vercel.app/blog/solana-privacy-landscape-2026/) (self-interested source) |
| **Light Protocol** | Pivoted from privacy to ZK compression | n/a | n/a | same |
| **Token-2022 Confidential Transfers** | Disabled Jun 2025 (ZK ElGamal Fiat-Shamir bug) and re-enabled ~17 Jun 2026 (single secondary source). | Balances and amounts; accounts public | Building block only | [Solana post-mortem, 25 Jun 2025](https://solana.com/news/post-mortem-june-25-2025); snippet: [Solana Compass](https://solanacompass.com/news/confidential-transfers-return-to-solana-mainnet-after-year-long-security-pause) |
| **Privacy Cash** | Live since Aug 2025. ~$121M private transfers in first 100 days. TVL $1.63M (13 Nov 2026). **Deposits paused 4 Nov 2026** after Elliptic linked ~$1.2M of Binance-hack funds. | Deposit/withdraw link | Illicit-funds risk precedent | snippet: [DefiLlama](https://defillama.com/protocol/privacy-cash); [SolanaFloor](https://solanafloor.com/news/privacy-cash-over-121-m-in-private-transfers-during-its-first-100-days) |
| **Darklake** | ZK-AMM; "ZK-Perps" **never launched** ("perps-coming-soon"). Acquired by SOL Strategies for $1.2M (7 Apr 2026); domain redirects. | n/a | Failure precedent for Solana private perps | [Solana Compass project page](https://solanacompass.com/projects/darklake) |
| **GoDark** (GoQuant) | Planned Solana private DEX and perps for May 2026, using off-chain matching nodes and ZK. **Launch UNVERIFIED** as of 2 Dec 2026. | Orders and trade details | **Potential direct competitor for private perps on Solana** | [DL News, 24 Apr 2026](https://dlnews.com/articles/defi/godark-to-offer-crypto-dark-pools/); [Coin-Turk, 12 Apr 2026](https://en.coin-turk.com/crypto-giant-godark-launches-on-solana-targeting-privacy-for-big-trades/) |
| **Audren** | Repo created 20 Nov 2026 with a verified-build mainnet program. Shielded pool that calls Jupiter, DFlow, Kamino and others via escrow PDAs and "zero-dust session wallets for stateful borrowing and perps". Usage UNVERIFIED. | Payments; DeFi routed through public boundaries | **Generic privacy layer; threat to a "privacy layer for markets" wedge** | [github.com/audren-xyz/audren](https://github.com/audren-xyz/audren) |
| `solana-program/private-tx-program` | Skeleton repo (created 25 Nov 2026) in the official `solana-program` GitHub org: "Shielded pools on Solana … gated by zero-knowledge proofs" | n/a | Signal that a native shielded-pool program is coming | [GitHub](https://github.com/solana-program/private-tx-program) |
| Hinkal, ShadowWire, Inco, SIP, Hush | Various live or beta privacy payment tools | Payments | Not trading | snippet: [SIP blog](https://sip-blog.vercel.app/blog/solana-privacy-landscape-2026/) |

### 2c. Other chains: private prediction markets and dark or private perps

**What worked (privacy wrapped around existing liquidity, or bundled into a venue that already has liquidity):**

- **Railgun** (Ethereum and EVM)
  - ~$4.5B cumulative volume; record $117M of stablecoin flow in Sep 2026; TVL ~$103–115M.
  - Snippets: [DefiLlama](https://defillama.com/protocol/railgun); AMBCrypto and Alea Research via search.
- **StarkWare OffMarket** (Polymarket privacy layer)
  - Timeline: private alpha July 2026, invite-only August, public 14 Oct 2026.
  - Starknet ZK pool; a fresh Polygon wallet per position; executes on Polymarket's books.
  - $1,000 deposit cap per account. Compliance firm Financial Privacy Inc. holds the master viewing key.
  - No user or volume numbers ("volumes were small by design").
  - Explicit limits: "a fresh wallet still accumulates a public record," and timing or size can link trades.
  - Sources: [The Block, 14 Oct 2026](https://theblock.co/news/ecosystems/2026-10-14-starkware-launches-offmarket-to-let-polymarket-users-trade-more-privately-418567); [Odaily, 14 Oct 2026](https://www.odaily.news/en/newsflash/524609); [Altcoin Buzz, 15 Oct 2026](https://www.altcoinbuzz.io/offmarket-hides-who-placed-a-polymarket-bet-not-the-bet).
- **NEAR confidential perps**
  - 15–18 Sep 2026; Hyperliquid execution; 50+ markets, 40x; cross margin added 22 Oct.
  - Hides position ownership. Not available to US users.
  - Sources: [CoinPedia, 18 Sep 2026](https://coinpedia.org/news/near-surges-21-as-it-launches-confidential-perps-powered-by-hyperliquid/amp/); snippet: crypto.news.
  - Note: Veiled Markets currently runs on NEAR testnet, so NEAR already has a confidential-perps story.
- **Avail ShieldTX** (Hyperliquid): see 1.2.
- **Paradex** (Starknet appchain): Privacy Perps, Dec 2025. **GRVT** (ZKsync validium): privacy-first, $19M Series A Sep 2025; TVL ~$36M (snippet: [DefiLlama](https://defillama.com/protocol/grvt)). In both, privacy is a feature of a venue with its own liquidity.
- **Aster**: hidden orders (Jun 2025) and a privacy-default L1. Aster had a record $33B month around the launch (snippet: DL News). Causation not established.

**What failed or stalled (standalone private venues that lacked liquidity, or had security and illicit-flow incidents):**

- **Renegade** (Arbitrum and Base dark pool)
  - DefiLlama TVL ≈ **$0.02** (20 Oct 2026); daily volume series at $0 from late Sep to mid-Nov 2026.
  - May 2026 V1 exploit (~$209K, mostly returned).
  - Snippets: [DefiLlama](https://defillama.com/protocol/renegade); [blockchain.news](https://blockchain.news/news/whitehat-returns-190k-renegade-exploit).
- **Penumbra DEX**: DefiLlama lists it as "Deprecated" (snippet: [DefiLlama](https://defillama.com/protocol/penumbra-dex)).
- **Darklake perps** (never launched) and **Elusiv** (sunset): see 2b.
- **Umbra**: tiny TVL despite large ICO commitments (see 2b).
- **Aztec**: mainnet with partial features. Tierra V6 (3 Nov 2026) fixed a critical V5 issue. "Nemi" private perps is queued, not live. **No Aztec prediction market found** (snippet: [The Block, 3 Nov 2026](https://theblock.co/news/defi/2026-11-03-ethereum-l2-aztec-tierra-v6-upgrade-private-apps-432399)).
- **0xbow Privacy Pools**: live on Ethereum; DefiLlama "Privacy Pools v1" ~$9.3M TVL (snippet; mapping to 0xbow unconfirmed).
- **Private prediction markets elsewhere**: only hackathon or testnet projects were found (Zama fhEVM Sepolia markets, zkPredict on Aleo, Chainlink-hackathon entries). **No production private prediction market with real volume found on any chain**, apart from Benchdot (niche) and OffMarket (a layer, not a market).
- **Robinhood Chain: xenonite**
  - Private perps; repo created 1 Dec 2026.
  - Notes in one shielded USDG pool; Noir/UltraHonk proofs built in the browser; relay.
  - Public: market, side, size, entry. Hidden: margin, stop and owner.
  - The keeper can read margin and stops.
  - Caps: 500 USDG per deposit, 25K USDG for the whole pool.
  - This is **the closest architectural twin to "Veiled for perps"**, on another chain.
  - Source: [github.com/xenonitetrade/xenonite](https://github.com/xenonitetrade/xenonite).

**Lesson:** Privacy products that **borrow existing liquidity** (Railgun, OffMarket, NEAR, ShieldTX) or are **bundled into a liquid venue** (Paradex, GRVT) are alive. Standalone private venues without their own liquidity (Renegade, Penumbra, Darklake) died or stalled. In GoQuant's words: "A private exchange with no volume is just a dark room" ([CoinDesk via KuCoin, 12 Apr 2026](https://www.kucoin.com/news/flash/market-makers-shift-to-private-exchanges-to-conceal-trading-strategies)).

### 2d. Is there a live Solana product with private positions in prediction markets or perps?

- **Prediction markets: yes, narrowly.** Benchdot Markets (Arcium MPC) has been on mainnet since 24 Aug 2026. Stakes are encrypted while the market is open. It covers hiring outcomes only, and wrong stakes are refunded, so it is not a general trading venue.
  - Four more Arcium-listed confidential prediction markets (Melee, Epoch, Flew, Pythia): live status **UNVERIFIED**.
  - **No general-purpose Solana prediction market hides who holds which position.**
- **Perps: no confirmed live product.**
  - Darklake perps: never launched.
  - GoDark: UNVERIFIED.
  - Audren: claims session-wallet perps routing, usage UNVERIFIED. Under that design the positions would sit publicly in session wallets.
- **Privacy layers that could reach these markets soon:**
  - Privacy Rings: default ring live. Jupiter and DFlow integrations announced, not live. Anonymous custom rings targeted for Q4 2026.
  - Solflare Private Mode: live, but no dApp use yet.

---

## 3. Hackathon competition census (GitHub, run 2026-12-02)

**Method.** I used `gh api search/repositories` with about 50 queries, all with `created:>=2026-12-01` or `created:2026-11-20..2026-11-30`. Queries covered:
- solana prediction / perps / perp / perpetual
- pm-amm (name, description and readme)
- "Perps and Prediction Markets" / "Perps & Prediction Markets" (readme)
- privacy / private / zk / shielded / confidential / dark pool / arcium / privacy rings / groth16 / noir
- phoenix / solflare / world id / hyperliquid / copy trading

I read READMEs through the API only. Nothing was cloned or run.

**Event page** (fetched 2026-12-02): 1,170 registered and 27 submissions. The project gallery says "Projects become visible after the submission period ends" ([projects page](https://hackathons.solana.com/hackathons/perps-and-prediction-markets/projects)).

**Results:**
- About 65 repos plausibly target this event. 47 name it in their README.
- 36 of those 47 use the PREDICT pm-AMM.
- No README among the 47 contains privacy terms such as shielded, zero-knowledge, confidential, privacy rings, arcium or dark pool. The only hits were "no private keys" boilerplate.

**What the 47 explicitly tagged repos build (approximate counts):**

| Category | ~Count | Examples |
|---|---|---|
| Plain YES/NO or multi-outcome prediction markets (mostly pm-AMM, some LMSR or CPAMM) | 15 | tebak, yesno-markets, predarena, meow-predict, oracle-pm-amm, lmsr-sol, solana-prediction-market |
| Short-duration price markets (5 min, 15 min, daily) | 7 (+ flashmarkets, 5-min) | sol-15min-up-down, oddsay, strikepulse, strike, strike-predict, autocall, predict-pulse, [agungvg/flashmarkets](https://github.com/agungvg/flashmarkets) |
| Perps × prediction-market hedging ("event-hedged perps", liquidation-free event perps) | 8 | aegis-terminal, shield-perp (Phoenix + Solflare + World ID), gaussperp, perppulse, cadence, sutli |
| Risk, safety and pre-trade terminals | 8 | perpdesk (Drift devnet), PreTrade, perpshield, soledge ×2, safety-desk, liveedge, Cushn (liquidation cover) |
| AI agents (market-making, market creation) | 5 | pm-amm-agent, sentinel, khaan-predict, agent-odds, Odds |
| Social / consumer (friends pools, Blinks, **copy trading**, public track record) | 6 | **mirrormarkets** ("Follow the people who get it right"), passport (public track record), partymarkets, sledge, claim, daiva |
| Resolution / market design | 2 | fair-call (AI referees), capmarkets (loss caps) |

**Other notes:**
- Other untagged repos in scope include liquidation-guard (Jupiter Perps + Phoenix), solana-perp-liquidation-radar, two Percolator perps desks (leantrade, wokhardt), oddsline (perps on prediction-market odds) and exitplan.
- **Privacy is absent from this event's field so far.** But a separate wave of Solana privacy builders created repos from 20 to 30 Nov 2026, most on Privacy Rings:
  - [DarkRings](https://github.com/DarkRingsAPP/darkrings): private fixed-term lending, claims mainnet
  - [Keeler](https://github.com/0xinBeta/keeler): private lending, Groth16 in Pinocchio, browser proving, devnet
  - [NOXA](https://github.com/leontineidewall-oss/noxa): "the dark pool for Solana. Trade in public. Hold in the dark."; a dark wallet, not a market
  - [Audren](https://github.com/audren-xyz/audren)
  - [B2](https://github.com/b2computer/b2-privacy)
  - [Parallax](https://github.com/Parallax-xyz/parallax): AI trading agents with private funding
  - [ghost-markets](https://github.com/ghostrings/ghost-markets): private AMM research

  These teams have the skills to pivot a private-markets entry into this event before 8 Dec. Watch for them.
- **Private perps exist in this period on another chain:** [xenonite](https://github.com/xenonitetrade/xenonite) (Robinhood Chain, created 1 Dec 2026). Its architecture is very close to Veiled's (notes, browser proofs, relay).
- **Overlap with Veiled's current feature set:** 5-minute turbo rounds are matched by flashmarkets, sol-15min, oddsay and predict-pulse. A YES/NO AMM is matched by about 15 pm-AMM entries. Parlays, LP and AI resolution appear in fair-call, Agen Bukti and others. **Only the privacy layer is unique.**

---

## 4. Implications for positioning Veiled Markets

Constraints from the evidence:
- Privacy wins when it rides existing liquidity.
- "Private prediction market" triggers insider-trading concerns, so compliance disclosure must be built in.
- Two judging partners (Solflare, Phoenix) have a live gap: private balances that cannot be used in dApps, and perps embedded in the wallet with no privacy.
- No competing entry in this event does privacy.

### Wedge 1: "Hold your positions in the dark": a privacy vault for Solana outcome tokens

**What it is.** Deposit USDC into a shielded pool. A relayer buys outcome tokens from existing Solana markets (PREDICT pm-AMM markets, Jupiter Forecast native outcome tokens, DFlow/Kalshi tokens). The position lives as a **note inside the pool**, not in a fresh public wallet. Markets, prices and trades stay public; the holder is hidden.

- **Strongest evidence:**
  - StarkWare shipped exactly this for Polymarket on 14 Oct 2026 (OffMarket). Veiled's notes-in-pool design fixes OffMarket's admitted leak: "a fresh wallet still accumulates a public record".
  - Bloomberg found 57% of flagged wallets were under 24h old, so fresh wallets are themselves a tell.
  - Lessons from Renegade and Penumbra favour wrapping existing liquidity.
  - It reuses Veiled's existing Merkle notes, browser proofs and relayer.
- **Biggest threat:**
  - Privacy Rings with Jupiter and DFlow integrations, plus Helius's planned "anonymous" custom rings (Q4 2026), could make this a platform feature.
  - Audren already routes shielded funds into Jupiter and DFlow.
  - Insider-trading optics (Google engineer used a privacy service).
  - Jupiter prediction rails geoblock the US. This is UNVERIFIED in this doc; see project memory.

### Wedge 2: Private perps margin, "hide your liquidation price", for Solana perps

**What it is.** Margin lives as shielded notes. Trades are public; owner, margin and liquidation price are hidden from the public, and visible only to the keeper.

- **Strongest evidence:**
  - The most instantly recognized problem: James Wynn and CZ's quote.
  - Six venues or tools shipped this elsewhere: Paradex, GRVT, NEAR, Aster, ShieldTX, xenonite.
  - Nothing is live on Solana: Darklake perps never launched; GoDark UNVERIFIED.
  - Phoenix is a judge and its perps are embedded in Solflare (also a judge).
- **Biggest threat:**
  - Scope. It is a port from prediction markets to perps, and a perps or liquidation engine in one week is a large build.
  - The keeper needs to see liquidation data. Jeff Yan's argument is that public liquidation prices are *safer*.
  - GoDark may already be live.
  - The judges' own venue (Phoenix) has no privacy hooks, so integrating rather than building a new venue is uncertain.

### Wedge 3: Anti-copy-trading accounts for Solana perps and prediction-market whales (unlinkable per-position accounts funded from a private balance)

**What it is.** The ShieldTX model for Solana. Each position opens from its own account funded from shielded notes and settles back into the pool. Execution happens on Phoenix or Jupiter Perps, or a prediction-market venue.

- **Strongest evidence:**
  - A quantified cost: median 63 bps per copied trade.
  - 29% of top Hyperliquid accounts already use subaccounts.
  - "Rotate strategies every three weeks."
  - An unnamed fund: "We had no idea the wallets had already been linked to us."
  - ShieldTX (Oct 2026) and NEAR (Sep 2026) validate it on other chains.
  - It uses existing liquidity.
- **Biggest threat:**
  - It is a thin, easy-to-copy layer whose privacy is weaker (positions stay visible).
  - The ShieldTX numbers are vendor-sourced with n=7.
  - The user base is whales and funds, not a retail demo.
  - The hackathon's own brief celebrates *copy trading* in its consumer category; at least one entry, mirrormarkets, is building the opposite.

### Wedge 4: "Kalshi-grade privacy, on-chain settlement": a compliant private prediction market (viewing keys, optional World ID)

**What it is.** Positions are hidden from the public but disclosable to a compliance key holder, OffMarket/FPI-style. Optionally there is one World ID per account for sybil-resistant resolution votes or position caps. This turns the insider-trading objection into the pitch: "public can't copy or dox you; regulators can still audit."

- **Strongest evidence:**
  - Kalshi catches insiders through KYC and surveillance, not public positions (200 investigations).
  - ACDC recommends KYC.
  - Coplan's "least anonymous market" shows the status quo is surveillance-by-public.
  - OffMarket and Privacy Rings custom rings both ship compliance keys.
  - World is a judging partner.
- **Biggest threat:**
  - Compliance design is hard to show convincingly in a week.
  - Judges may still see "private betting" as a regulatory liability.
  - Privacy Rings custom rings (KYC whitelists, Q4 2026) may deliver the same thing natively.
  - Veiled's own AMM markets face the cold-start "dark room" problem unless they wrap existing liquidity (combine with Wedge 1).

### Wedge 5 (judge-aligned packaging of 1 to 3): "Private Mode → private positions" inside the wallet

**What it is.** Let a Solflare Private Mode user, or any Privacy Rings balance holder, open a prediction-market or perps position without first withdrawing to a public balance.

- **Strongest evidence:**
  - Solflare's own page: "swaps, staking, Earn and dApps currently work with your regular public balance" (15 Nov 2026).
  - Solflare already embeds Phoenix perps (Aug 2026).
  - Privacy Rings support SPL and Token-2022 and offer an XARK custom-circuit toolchain.
  - This is a gap in two judging partners' live products.
- **Biggest threat:**
  - Depends on Privacy Rings SDK maturity (`@heliuslabs/zolana` 0.5.0-alpha per NOXA's README; published endpoints devnet) and on Helius or Solflare shipping it themselves (Jupiter and DFlow are "actively integrating").
  - Default rings keep wallets visible, so "who holds what" stays exposed unless Veiled's own note pool or anonymous rings are used.

### Not recommended as the lead

- **Turbo 5-minute rounds and parlays as the headline.** The field is crowded (flashmarkets, sol-15min, oddsay, predict-pulse), privacy adds little there, and the Stanford finding shows short rounds are oracle-manipulable whatever the privacy.
- **A standalone private prediction market with its own AMM liquidity.** Renegade, Penumbra and Darklake show that "a private exchange with no volume is just a dark room."
