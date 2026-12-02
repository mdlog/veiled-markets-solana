# 01: Judges, organizer signals, Solana privacy stance, past winners

Event: **Perps and Prediction Markets** (Solana Foundation), https://hackathons.solana.com/hackathons/perps-and-prediction-markets
Research snapshot: **2026-12-02, 00:30–01:00 UTC**. "Fetched" means the date I read the page myself. Claims from third parties are attributed to them. **UNVERIFIED** means I could not confirm it from a primary source.
Method notes: hackathons.solana.com payloads were pulled with `curl -4` and a browser User-Agent, then the `self.__next_f.push` chunks were decoded. X posts were read through `api.fxtwitter.com`. solana.com returns a Vercel bot checkpoint to curl, so solana.com pages were read through `r.jina.ai`. Account emails on platform profile pages are reduced to their domain here.

---

## TL;DR

1. **The organizer has not posted an ideas list, office hours, workshops or an AMA for this event, as far as I can find.** The official guidance is the event page plus the @solana launch post on 2026-12-01, which has a single "Register here" reply. The event payload has `telegram_group_url: null` and `tweet_url: null`. Timelines on X were not readable (HTTP 429), so I may have missed a post.
2. **"World" is not Worldcoin.** world.xyz is **World, the self-custodial prediction market on Solana that runs inside Phantom** (launched 2026-07-01). It is a direct peer of Veiled Markets, and its brand promise is *"Every market, trade, and resolution is public and auditable. No hidden books."* **Phoenix** is Ellipsis Labs' on-chain perps order book. **Solflare** is the wallet that has carried Phoenix perps since August 2026. On **2026-11-15 Solflare shipped a ZK "Private Mode"** on Helius's protocol: Groth16, notes in a Merkle tree, nullifiers, proofs made on the device. That is the same family of design as Veiled Markets.
3. **The judge roster in the payload now lists five accounts:** OrbitFlare and Spark (sponsors), **"World Dev Rel"**, **"@kabir"** (email domain ellipsislabs.xyz, probably Kabir Sethi, Phoenix Head of BD) and **"@cat"** (solana.org admin, probably Cat McGee, the Solana Foundation's Technical Privacy Lead). Both identities are inferred and UNVERIFIED. There is no Solflare account yet. Stocklana's roster had 15 judge IDs, so more judges will probably be added.
4. **Privacy is official Solana Foundation policy in 2026.** The Foundation's 2026-11-10 Rings post names *"trading positions"* privacy as a goal and says *"public by default, private by choice"*. The caution is that its flagship products hide **amounts, not addresses**, so that sanctions screening still works. A design that hides *who holds which position* goes a step further. Insider trading on prediction markets is also a 2026 enforcement theme. The idea will be welcomed if it is framed with compliance hooks; without them, World-style "no hidden books" judges and the insider-trading angle are the risk.
5. **Only one event on the platform has finished: Stocklana.** All 5 main-track winners shipped a live demo, a pitch video and a technical video. Each picked one narrow wedge, said plainly what was real and what was not, and none needed mainnet. As of 2026-12-02 none of the 5 has been paid (`invoice_status: pending`).

---

## 1. Organizer guidance (since about 2026-11-25)

### Found

- **@solana launch post**, 2026-12-01 15:05 UTC: *"The Solana perps and prediction markets hackathon is now live. With participation and judging from @phoenixtrade, @world_xyz, @solflare, and more. Time to start building."* https://x.com/solana/status/2127781103926952198 (fetched 2026-12-02: 801 likes, ~117K views, 268 replies).
  - The only reply in @solana's thread is *"Register here: https://hackathons.solana.com/hackathons/perps-and-prediction-markets"* (status 2127781107546685546, read through the fxtwitter conversation endpoint, which returned 35 replies).
  - The **57-second video** is a deliberately weird low-poly hospital skit. I extracted frames from the MP4 on 2026-12-02. Captions: *"Solana's running a perps and prediction market hackathon!"*, *"Look, perps and prediction markets are having a moment."*, *"We're talking about the future!"*. Punchline from the doctor: *"Sorry, I had a pretty big position on Becky passing today."* / *"This technically counts."* End cards: "PRIZE POOL $50k", "To build Perps and Prediction Markets", "Starts Dec 1, 2026 · hackathons.solana.com". **Read on the tone:** the organizer is irreverent and comfortable with the degen side. But the joke is about an insider holding a position on an outcome he can influence, which is the exact objection a private-positions market has to answer (see §3).
  - Replies included @eden_: *"Transparently I think this misses the mark folks."* @joinfrontier wrote *"FT will be the first testers"* and @solana answered *"lets build"*. Solana Compass describes "Frontier Traders" as a Solana Foundation scheme hosted on Phoenix ([Solana Compass Phoenix page](https://solanacompass.com/projects/phoenix), fetched 2026-12-02). Whether @joinfrontier is that programme, and whether it would test entries, is UNVERIFIED. @francis_codex replied *"already building for this … we got like 10 submissions already though lol"* (see §5).
- **Event payload** (fetched 2026-12-02 00:36 UTC):
  - `description`: "Long the future. $50K in prizes. One week to build perpetuals and prediction markets on Solana."
  - `registrationCount` 1,170 and `submissionCount` 27; `telegram_group_url` and `tweet_url` are null.
  - `partners`: World, Phoenix and Solflare, each with role "Judging the main track".
  - `judgeUserIds` has 5 entries; see §2.
- **Press coverage on launch day:**
  - [Crypto Briefing, 2026-12-01 (John Chen)](https://cryptobriefing.com/solana-hackathon-perps-prediction-markets/): *"The organizers want working demos rather than whitepapers."* This is the outlet's paraphrase and does not appear on the event page. It also says *"The judging panel includes Phoenix Trade and World."*
  - [Solana Compass, 2026-12-01](https://solanacompass.com/news/solana-perps-and-prediction-markets-hackathon-offers-51k-as-superteam-and-coingecko-open-the-long-tail-hackathon) repeats the rubric and notes that Phoenix powers perps on Decrypt's news site and that Solflare has a perps tab. It also lists a parallel Superteam × CoinGecko "Long Tail" hackathon (1–15 Dec).

### Not found (looked for, not there)

- **No ideas or RFP post, office hours, workshop, AMA, or Discord/Telegram for this event.** I checked web search (6+ queries), the @solana launch thread, the event payload, and the platform's `/themes` page (no perps entry). Telegram is null in the payload.
- **Not reached:** X timelines of @SolanaFndn, @solana_devs, @phoenixtrade, @world_xyz and @solflare (`syndication.twitter.com` returned **429** on 2026-12-02; X pages are not readable directly). A post may exist there that I could not see. UNVERIFIED.
- **No judges are named** beyond the partner logos and the payload accounts below.
- **Winners of the Foundation's earlier "Prediction Markets Hack"** (13–27 Mar 2026, $30K): UNVERIFIED. [solana.com/prediction-markets-hack](https://solana.com/prediction-markets-hack) (read through Jina, 2026-12-02) is an archive page that lists no winners.
- **Stale figures in circulation:** a [Solana Stream post of 2026-11-17](https://x.com/solana_stream/status/2122676136001810866) still says "Dec 5" and "$100K main track". Both are superseded by the live page ($50K, 8 Dec 21:00 UTC).

---

## 2. The three judging partners

### Judge accounts in the payload (fetched 2026-12-02)

| Account | Profile shows | Interpretation |
|---|---|---|
| `3a19ae39…` | OrbitFlare | RPC sponsor ("nothing to judge") |
| `9e46deda…` | Spark, @mathis_btc | pm-AMM bounty sponsor |
| `efe8be34…` | **"World Dev Rel"** | World (world.xyz) devrel account |
| `29343572…` | **@kabir**, email domain **ellipsislabs.xyz** | Probably **Kabir Sethi, Head of Business Development, Phoenix**. [Decrypt, 2026-11-11](https://decrypt.co/382992/decrypt-becomes-first-news-publisher-to-offer-perps-trading-powered-by-solanas-phoenix) gives that name and title. The match is inferred. |
| `8c29fb6b…` | **@cat**, Admin, email domain **solana.org** | Probably **Cat McGee, Technical Privacy Lead, Solana Foundation** (identity UNVERIFIED; see §3). This account was assigned 7 Stocklana main-track submissions. |

### 2a. World (world.xyz): a Solana prediction market, not Worldcoin

**Identity evidence (all fetched 2026-12-02):**
- The event payload links `https://world.xyz/`, and the launch post tags **@world_xyz**, whose bio reads *"the solana prediction market"* (126,692 followers).
- world.xyz `<meta>`: "World - Trade Everything". About page (from the site's JS bundle): *"Self-custodial prediction markets on Solana."* *"World is a Solana-native protocol for trading YES/NO contracts on real-world questions — sports, crypto, politics, culture."*
- The privacy policy names the entity **"World Protocol Foundation"**.
- The platform's partner logo (`/partners/world.png`) is an iridescent sphere with a "world" wordmark.
- Worldcoin's World is a different site, **world.org** ("World - The real human network", @worldnetwork).

**What it ships:**
- **Launched 2026-07-01** inside **Phantom**: crypto price markets (including short-duration BTC up/down) and FIFA World Cup markets. **Chainlink Data Streams + CRE** handle resolution and **CASH** (Phantom's stablecoin, issued by Bridge) handles settlement ([World launch article on X, 2026-07-01](https://x.com/world_xyz/status/2072306098837635377); [CoinDesk, 2026-07-01](https://www.coindesk.com/web3/2026/07/01/mysterious-solana-project-world-unveiled-as-fully-onchain-prediction-market)).
- The standalone site opened on **2026-09-09** to a waitlist of more than 1M ([Genfinity, 2026-09-10](https://genfinity.io/2026/09/10/world-xyz-solana-prediction-market-1-million-waitlist-chainlink/); [Crypto Briefing](https://cryptobriefing.com/world-xyz-website-down-launch-traffic/)). Volume of about $31M across about 53.6K predictors comes from a [KuCoin flash citing Dune](https://www.kucoin.com/news/flash/solana-prediction-platform-world-xyz-overloaded-on-launch-day-amid-high-traffic) and is UNVERIFIED.
- **Architecture** (third-party analysis, [devrels.xyz, 2026-07-17](https://devrels.xyz/articles/world-prediction-market-solana)): *"a complete-set vault plus an RFQ maker network routed through DFlow"*. Resolution is written under World's operator authority. The same article: *"the onchain state under the program IDs above is readable by anyone"*. In other words, positions are public.
- **Builders cannot integrate today.** On 2026-12-02 `docs.world.xyz` redirected to a login page and `api.world.xyz` returned 403. The site has only a "Request API Access" form.
- **Team:** anonymous ([Solana Compass on the Phantom disclosure](https://solanacompass.com/news/phantoms-disclosure-page-reveals-world-prediction-markets-as-its-solana-infrastructure-provider)).
- **Solana Foundation tie:** the launch release quotes **Pedro Miranda, Head of Consumer, Solana Foundation**: *"Prediction markets are one of the most powerful applications you can build on a high-performance blockchain. World is designed to show what Solana makes possible: real-time markets, onchain settlement, and a user experience that meets people where they are."* Whether he judges this event is UNVERIFIED.
- **Public statements on privacy and transparency:** World talks about transparency only.
  - *"Verifiable onchain — Every market, trade, and resolution is public and auditable. No hidden books."* (world.xyz About, 2026-12-02)
  - *"Every market, every position, and every settlement happens onchain … operates with the transparency and finality of the blockchain itself."* (launch release)
  - I found no statement from World about privacy.
- **Geo:** the web app runs a geo check (a `restricted` flag in the bundle). Which countries are blocked is UNVERIFIED.

**World is likely to reward:** consumer UX "where people already are" (wallet or app embeds), instant on-chain settlement, objective oracle-style resolution, and YES/NO tokens that compose with the rest of Solana ("Composable by default" is on its own About page).
**World is likely to penalize:** anything that reads as an opaque book or opaque state, human-controlled or slow resolution, custodial wrappers, and anything that competes with World head-on without a clear reason.

### 2b. Phoenix (phoenix.trade): Ellipsis Labs perps

- *"Phoenix is a fully on-chain perpetuals exchange on Solana. Trade crypto, stocks, gold and pre-IPO markets 24/7, up to 40x leverage, with low fees."* (phoenix.trade meta, fetched 2026-12-02; the live UI showed an order book and a 0.035% fee.) @phoenixtrade bio: *"Solana's on-chain perpetuals exchange. Live in beta."*
- **Product history:**
  - Perps entered private beta in December 2025 and now list more than 100 markets.
  - Cumulative perps volume passed **$5B** by mid-November 2026.
  - On 2026-11-17 Phoenix announced a planned mobile app and tokenized equities as collateral; both are described as plans ([Crypto Briefing, 2026-11-17](https://cryptobriefing.com/phoenixtrade-mobile-app-tokenized-equity-perps/)).
- **Distribution:**
  - Solflare wallet, since 2026-08-24 ([Solana Compass](https://solanacompass.com/news/solflare-adds-native-phoenixtrade-perps-giving-users-65-leveraged-markets-inside-the-wallet)).
  - Decrypt's news site, since 2026-11-11 ([Decrypt](https://decrypt.co/382992/decrypt-becomes-first-news-publisher-to-offer-perps-trading-powered-by-solanas-phoenix)).
  - **Rise SDK** plus **Flight builder codes**, so integrators can charge their own fee in bps ([devrels.xyz, 2026-05-22, updated 2026-08-02](https://devrels.xyz/articles/phoenix-perpetuals)).
  - No token; rewards are paid in USDC ([Solana Compass project page](https://solanacompass.com/projects/phoenix)).
- **Leaders' statements:**
  - CEO **Eugene Chen** on perps: *"These are very, very strong, high revenue businesses, probably some of the best in the industry"* (quoted by Decrypt, 2026-11-11, from a 2026 Blockworks Lightspeed podcast).
  - **Kabir Sethi**, Head of BD: *"Partnering with Decrypt closes the gap between reading the news and acting on it."*
- **On privacy or prediction markets:** nothing found (searched). Its stated ethos is on-chain transparency ("Every order and fill is recorded on Solana", per Solana Compass).

**Phoenix is likely to reward:** a BD lens, meaning a real path to traders and flow, integrations and distribution, revenue logic, and execution quality.
**Phoenix is likely to penalize:** demos with no user acquisition story, perp-DEX clones, and vague business models. A prediction market is outside Phoenix's own product, so expect it to be judged as a business.

### 2c. Solflare: wallet, with perps and privacy shipped in 2026

- **Scale:** solflare.com claims "4M+ active users" and $14.1B of funds managed (self-reported, fetched 2026-12-02).
- **Perps:** native Phoenix perps since **2026-08-24**, with 65+ markets and up to 25x leverage ([Solana Compass](https://solanacompass.com/news/solflare-adds-native-phoenixtrade-perps-giving-users-65-leveraged-markets-inside-the-wallet)).
- **Prediction markets:** launched around 2025-12-26 through **DFlow / Kalshi** ([DeFi Rate, updated 2026-12-01](https://defirate.com/news/prediction-markets-launch-in-solflare-wallet-via-kalshi/)). On 2026-12-02 `solflare.com/prediction/` returned **307 → homepage**. Whether the in-app feature still exists is UNVERIFIED.
- **Privacy is an active product line:**
  - **Privacy Aggregator and Private Send** (Houdini), launched 2026-03-02/03. It hides the link between sender and receiver; amounts stay visible ([Solflare blog](https://www.solflare.com/blog/introducing-solflare-privacy-aggregator-private-send/)). The co-CEOs on that launch ([FF News, 2026-03-02](https://ffnews.com/news/solflare-launches-solanas-first-wallet-native-privacy-aggregator)):
    - Vidor Gencel: *"No self-custody wallet has aggregated privacy before."* and *"We're building the layer that connects privacy supply to user demand."*
    - Filip Dragoslavic: *"Privacy in crypto has been fragmented…"*
  - **Private Mode**, live **2026-11-15**, built on the **Helius** privacy protocol ([intro post](https://www.solflare.com/blog/introducing-private-mode/), [how it works, updated 2026-11-25](https://www.solflare.com/blog/how-private-mode-works/)):
    - Design: **Groth16**, *"A proof is 128 bytes"*. Note commitments ("fingerprints") sit in a **Merkle tree** and nullifiers are called "spent tags". Sends are *"proved on your phone"*; only merges run *"in a Helius enclave"*. Solflare's servers relay traffic.
    - Fee: 0.3% privacy fee.
    - Solflare states the limits openly: *"It isn't anonymous."* Moving money in or out of private balances is public. The trusted setup and audit status are disclosed.
    - Tagline: *"Privacy is a choice. And it's yours to make."*
- There is no Solflare judge account in the payload yet.

**Solflare is likely to reward:** products that slot into a wallet, honest trust models, privacy that is opt-in and easy to use, and mobile-friendly flows.
**Solflare is likely to penalize:** overclaiming anonymity, flows that force users out of their wallet, and hidden trust assumptions. **For Veiled Markets:** Solflare's own Private Mode uses the same notes + Merkle tree + nullifier + Groth16 pattern, so this judge will understand the design immediately and will check the trust model.

---

## 3. The Solana Foundation and on-chain privacy (2025–2026)

### Evidence that privacy is welcomed

- **Privacy Hack, 12–30 Jan 2026, $100K+** ([solana.com/privacyhack](https://solana.com/privacyhack), read through Jina on 2026-12-02).
  - Text: *"Privacy is necessary for an open society."*, *"welcome cypherpunk_"*, *"Privacy is normal"*.
  - The Open Track was judged by the Foundation.
  - Sponsor bounties explicitly invited private prediction markets. **PNP Exchange:** *"design private prediction market infrastructure"*. **Inco:** "Consumer, Gaming, Prediction Markets: $2k".
- **Winners included private prediction markets** ([Arcium Substack, 2026-02-17](https://arcium.substack.com/p/winners-of-solana-privacy-hack)):
  - **Epoch**, *"a privacy-preserving prediction market built on Solana"*, which hides bet direction, size and the bettor-to-position link (Arcium track, $1K shared).
  - **Bench**, a private opportunity market (Best Overall App, $5K).
- **March 2026 enterprise privacy report**, "Privacy on Solana: A Full-Spectrum Approach for the Modern Enterprise". It describes four levels (pseudonymity → fully private) and gives "encrypted order books" as an example ([ForkLog, 2026-03-24](https://forklog.com/en/solana-foundation-unveils-privacy-framework-for-institutional-clients/amp)).
- **[solana.com/privacy](https://solana.com/privacy)** (fetched 2026-12-02):
  - Lists Confidential Balances (live), Solana Private Channels, and **Solana Rings by Helius (live)**. Rings use cases: *"Payments · Trading without MEV · Private on and off ramps"*.
  - Quotes SEC Chairman Paul Atkins (2025-12-15) on *"zero-knowledge proofs, selective disclosure, and wallet designs that allow users to prove compliance…"*.
  - Gives a contact address: privacy@solana.org.
- **Foundation news, 2026-11-10: "Solana Privacy Rings Bring Programmable Privacy Onchain"** ([solana.com/news](https://solana.com/news/solana-privacy-rings-bring-programmable-privacy-onchain), read through Jina on 2026-12-02). This is the closest statement of intent to Veiled Markets' pitch:
  - *"businesses need confidentiality for payroll, treasury, and **trading positions**"*
  - *"traders, lenders, and treasuries keep their **positions private while settling against the same public liquidity** as everyone else"*
  - *"public by default, private by choice"*
  - **Cat McGee, Technical Privacy Lead, Solana Foundation:** *"…privacy needs to become part of this infrastructure. Solana Privacy Rings lets individuals choose what stays private…"*
  - Foundation engineers took part in the Rings trusted setup.
  - Backpack, DFlow, Jupiter, Squads and Titan are integrating Rings. Range, Chainalysis and Elliptic support screening.
- **Cat McGee:**
  - [mcgee.cat](https://mcgee.cat) (fetched 2026-12-02): "Engineer at Solana Foundation. Focused on privacy and devex."
  - [mcgee.cat/projects](https://mcgee.cat/projects): built a **"Solana Mixer"** twice (Circom and Noir) and a "Private Payments Visualizer".
  - X bio ([@catmcgee](https://x.com/catmcgee)): *"On a mission to make privacy normal"*.
  - If the platform's @cat judge is her (UNVERIFIED), the most technical privacy reviewer in the ecosystem will read the Veiled Markets submission.
- **Helius**, the company behind Rings, is a sponsor of this hackathon ("Free Helius RPC for All Hackathon Participants" bounty, in the event payload). Rings run on mainnet and devnet and have TypeScript and Rust SDKs ([helius.dev/docs/privacy](https://www.helius.dev/docs/privacy), fetched 2026-12-02).
- **Anatoly Yakovenko** reportedly frames privacy as a requirement for mainstream rails ([Startup Fortune, 2026-05-14](https://startupfortune.com/solana-co-founder-toly-positions-privacy-as-cryptos-next-moat/)). That is the author's paraphrase; I found no direct quote, so this is weak evidence.

### Evidence for caution (compliance risk)

- **The Foundation's default posture hides amounts, not identities**, on purpose:
  - [solana.com/privacy](https://solana.com/privacy): *"Wallet addresses stay visible to the auditor, so sanctions screening still works."*
  - [Enterprise FAQ](https://solana.com/solutions/enterprise/faq) (fetched 2026-12-02): *"Confidential Balances hide amounts, not addresses, so the transaction stays fully visible to the blockchain analytics tools (such as Chainalysis or TRM…)"*.
  - The permissionless Ring keeps *"wallet addresses … visible"*. *"Fully anonymous counterparties"* are offered only in **Custom Rings**, which come with KYC allowlists, sanctions screening, and freeze/recover.
  - **Veiled Markets hides which account holds which position, which is unlinkability.** That is a step beyond the Foundation's default, so it needs an explicit compliance story.
- **Privacy Cash** (a Solana shielded pool) **paused deposits on 2026-11-04**. Elliptic had traced about $1.2M of Binance-hack funds (attributed to DPRK's TraderTraitor) into its pools. Privacy Cash: *"Privacy is for everyone, but not for criminals."* ([Solana Compass, 2026-11-04](https://solanacompass.com/news/privacy-cash-pauses-deposits-after-elliptic-traces-12m-in-binance-hack-funds-to-its-pools))
- **Insider trading on prediction markets is a 2026 enforcement theme:**
  - The CFTC Enforcement Division issued an advisory on 2026-02-25 ([Gibson Dunn, 2026-02-27](https://www.gibsondunn.com/the-cftc-advises-prediction-market-users-insider-information-is-not-fair-game/)).
  - The January 2026 Maduro bets on Polymarket were exposed by **public on-chain wallet tracking** ([NPR, 2026-01-05](https://npr.org/2026/01/05/nx-s1-5667232/polymarket-maduro-bet-insider-trading)).
  - From secondary or law-firm summaries in search results, primary sources not read (UNVERIFIED): the CFTC charged a U.S. service member over Maduro-related contracts on 2026-04-23; Kalshi halted Trump-speech markets after a CFTC order (Al Jazeera, 2026-11-17).
  - **Private positions remove the public sleuthing channel**, and the hackathon's own launch skit is about an insider holding a position.
- **US developer liability is still open.** Roman Storm's Tornado Cash retrial was postponed to **2027-04-26** ([The Block, 2026-08-26](https://theblock.co/news/regulation/2026-08-26-tornado-cash-roman-storm-retrial-april-2027-412761)). The Solana Policy Institute is pushing for developer protection (BRCA) inside the CLARITY Act ([Cointelegraph](https://cointelegraph.com/news/solana-institute-ceo-clarity-act-developer-protections), July 2026).

### Verdict

A "prices public, positions private" market is **on-message for the Foundation**: it is almost word for word the Rings thesis of 2026-11-10. Solflare has shipped the same cryptographic pattern, so it is likely welcome there too. The risk is not that privacy is unwelcome. The risk is (a) **anonymity rather than confidentiality** (hiding who holds what, not just amounts) and (b) **insider-trading optics**. Both can be answered with visible compliance hooks: public deposits and withdrawals, deposit screening, an optional viewing or auditor key, and public prices, pools and resolution.

---

## 4. Past winners on hackathons.solana.com

- **Only completed event as of 2026-12-02: Stocklana.** Payload: `status: completed`, `completed_at` 2026-10-22.
- The other listed events ("Agentic Payments", "Consumer Apps on Solana Mobile", "Tokenized Real-World Assets") have `status: funding` and no dates.
- `/showcase` lists 32 projects, all from Stocklana. (Payloads for `/hackathons`, `/showcase` and `/hackathons/stocklana` fetched 2026-12-02.)
- **Stocklana stats:** 604 submissions, 5 main-track winners ([@solana winners post, 2026-10-23](https://x.com/solana/status/2113733804988969446): *"The prompt was simple: build something cool with stocks on Solana."*).

| Place / prize | Project | Short description (verbatim) | Demo | Repo | Pitch + tech video | Judge account |
|---|---|---|---|---|---|---|
| 1 / $35K | Roster Finance | "Stock leverage without margin liquidation. Fully collateralized options on tokenized stocks… Oracle-free settlement." | roster.finance | yes | yes / yes | Edward Wilson |
| 2 / $20K | Draw | "Spend your tokenized shares without selling them." | draw-fin.vercel.app | yes | yes / yes | @josh (solana.org admin) |
| 3 / $15K | Neo | "a personal finance app that gives anyone outside the US access to US stocks" | neo.blueshift.gg | **none** | yes / yes | @josh |
| 3 / $15K | CRESCO | "real financial agency inside family-set boundaries… Solana enforces that authority" | cresco-lac.vercel.app | yes | yes / yes | @lagunacarta (solana.org) |
| 3 / $15K | Xorr Finance | "AI agents that trade tokenized US stocks… inside rules you set and an on-chain permission you revoke in one tap. Live on mainnet" | xorr.finance | yes | yes / yes | @josh |

(Live `mainTrackWinners` array, fetched 2026-12-02.)

**What the winners have in common.** Points marked [live] I re-checked on 2026-12-02. The rest comes from the 2026-11-17 scout dump in `~/Project-MDlabs/Solana/perps-prediction-markets/docs/HACKATHON_BRIEF.md`.

1. **A full evidence pack.** 5/5 have a demo URL, a pitch video and a technical video; 4/5 have a public repo. [live]
2. **Mainnet was not required.**
   - Draw: *"Demos run on a **mainnet fork**, not mainnet"*.
   - CRESCO: *"a deployed Solana Devnet program"*.
   - Roster: *"fork, devnet or mainnet"*.
   - Only Xorr ran on mainnet with real USDC.
   - [live: all four phrases are present in the payload]
3. **Explicit honesty sections**, such as "What's real, and what isn't", "What is proven today" and "What is live". [live: phrases present]
4. **"Why Solana" is answered explicitly by 3 of 5 winners** (Roster, Draw, CRESCO). [dump; the live payload has 14 occurrences, but that count covers every public project, not only the winners]
5. **One narrow wedge each:**
   - Roster: a new risk primitive with its own program, keeper and indexer.
   - Draw: a consumer checkout built on Kamino.
   - Neo: a consumer finance app.
   - CRESCO: a family-permission primitive.
   - Xorr: agents operating under on-chain permissions.
   - None of the five is a generic venue.
6. **Write-ups use nearly the whole 5,000-character limit** (4,998 / 4,969 / 4,662 / 3,754 / 3,599). [dump]
7. **Main track and bounties did not overlap.** No main-track winner won a bounty, and no bounty winner placed in the main track. [dump]
8. **Solana Foundation staff judged the winners.** @josh judged 3 of the 5. No partner companies judged Stocklana (`partners: []`), so **this event's partner panel is new**. [live]
9. **Payout is slow.** All 5 winners still show `invoice_status: "pending"` and `paid_at: null` on 2026-12-02, 41 days after the announcement. [live]

**Sponsor-track nuance:** Meteora judged on *"work shipped during the hackathon"* and said *"Prizes are paid once projects deploy on mainnet."* ([@MeteoraEco, 2026-10-26](https://x.com/MeteoraEco/status/2114708394439217179))

---

## 5. Crowding note: other "private prediction market" builds

- **On Solana:**
  - **Epoch** (Arcium MPC; Privacy Hack winner, Feb 2026).
  - **Prognos**, "Confidential prediction markets on Solana powered by Arcium" ([GitHub](https://github.com/Salauayo/prognos), created 2026-10-13).
  - **parasite-protocol**, "private prediction markets on solana", built on stealth addresses ([GitHub](https://github.com/francis-codex/parasite-protocol), Feb 2026, last push 2026-09-17). Its author, @francis_codex, replied to the launch post that he is "already building for this". Whether his entry is parasite is UNVERIFIED.
- **On other chains** (Oct–Nov 2026; GitHub search on 2026-12-02):
  - Zcash "ZECATHON / Private Markets" entries use near-identical taglines: kakure *"Odds public, bettors private"*, zpredict *"Price public, participants private"*, plus blindbook and nocturne.
  - Ethereum: quietodds (Noir).
  - Stellar: m-prediction.
- **Public repos tagged for this hackathon** mostly cluster on **pm-AMM short-duration crypto markets**: oddsay, pricecall, flashmarkets, yesno, partymarkets, sol-15min-up-down, predict-pulse and others (GitHub search 2026-12-02).

---

## Implications for positioning Veiled Markets

1. **Use the Foundation's own words.** Pitch Veiled Markets as the 2026-11-10 Rings thesis applied to prediction markets: *"keep positions private while settling against the same public liquidity"*, *"public by default, private by choice."* Prices, pools, volume and resolution stay public; only the account-to-position link is hidden. That also keeps World's *"no hidden books"* line true.
2. **Lead with a user and a harm, not the cryptography.** World/Phantom positions are readable by anyone. Pick **one wedge**: one user, one market type, one reason privacy matters, such as being copy-traded or front-run, or exposure on controversial markets. Avoid "general private Polymarket".
3. **Answer the insider-trading objection before a judge raises it.** The launch skit is literally about an insider's position. Show:
   - deposits and withdrawals stay public;
   - deposit screening (Range, Chainalysis and Elliptic already support Rings flows);
   - an optional viewing or auditor key, which is the Foundation's own compliance pattern;
   - limits;
   - that prices still reveal informed flow.

   Say plainly what Veiled Markets does *not* hide.
4. **Make "why Solana" concrete:**
   - on-chain Groth16 verification through Solana's alt_bn128 / Poseidon syscalls (the port still needs a spike; UNVERIFIED here);
   - sub-second settlement;
   - composability with live Solana privacy rails.

   Consider aligning with or comparing against Helius Rings (Helius is a hackathon sponsor) and Solflare Private Mode, which proves the notes + Merkle tree + nullifier + Groth16 pattern ships on Solana today. That framing works for both the Solflare judge and @cat.
5. **Publish an honest trust model**, at the level of Solflare's and Helius's own tables: what the relayer sees, trusted-setup provenance, audit status, who can pause. @cat (if Cat McGee) has built Solana mixers twice and will check.
6. **Copy the Stocklana evidence pack:**
   - a live demo URL;
   - a pitch video of 3 minutes or less;
   - a technical video of 5 minutes or less;
   - a public repo;
   - a "What's real / what isn't" section;
   - "Why Solana";
   - a write-up close to 5,000 characters.

   Because this is a port from NEAR, **state exactly what was built between 1 and 8 Dec** (the rules require it). Devnet or a mainnet fork is acceptable; Stocklana winners did not need mainnet.
7. **For the World and Phoenix (BD) judges, show a distribution path:** a wallet or app embed, or shielding existing standard YES/NO outcome tokens instead of standing up yet another venue. The second option is an inference: World says its YES/NO tokens are standard tokens, but World has no public API today. Avoid anything that looks like opaque state or operator-controlled resolution.
8. **Differentiate from the crowd.** "Odds public, bettors private" already exists on Solana (Epoch, Prognos, possibly parasite) and on Zcash, Ethereum and Stellar. The submission must say concretely what Veiled Markets does that those do not (for example browser proving plus a relayer, no MPC committee, Solana-native verification), and each of those claims must be verified before it is used.
