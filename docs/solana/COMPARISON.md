# Who can change the outcome: Veiled, Trueo and Polymarket

A prediction market is only as good as the answer to two questions: who decides how a market resolves, and who can
see your position. This page compares Veiled Markets with two onchain markets whose resolution code is public:
[Trueo](https://trueo.com) (Base, an optimistic oracle with escalation) and [Polymarket](https://polymarket.com)
(Polygon, UMA's optimistic oracle through `UmaCtfAdapter`). Every claim about the other two links the line of code
or the page it comes from. The source was read on 6 December 2026, at Trueo
[`a00730bff098`](https://github.com/trueo-protocol/trueo-contracts/tree/a00730bff098) and Polymarket's adapter
[`8b76cc9e0d46`](https://github.com/Polymarket/uma-ctf-adapter/tree/8b76cc9e0d46) (the main branch; a deployed
version may differ).

Veiled runs on devnet with toy money and is unaudited. The other two hold real money and are audited. The comparison
is about where the power sits in each design, not about maturity.

## The table

| | Veiled Markets (devnet) | Trueo | Polymarket (UMA adapter) |
|---|---|---|---|
| Who proposes an outcome | Any wallet, with a bond, after trading closes. A market needs 3 voters; the most bonded outcome wins. The AI resolver is one ordinary voter, bonded, with a public receipt | Anyone, with a bond (250 TYD by default), then a 12-hour challenge window ([docs](https://docs.trueo.com/resolving-markets)) | Anyone, with the question's proposal bond, then a liveness window (2 hours by default, [adapter L84–L87](https://github.com/Polymarket/uma-ctf-adapter/blob/8b76cc9e0d46/src/UmaCtfAdapter.sol#L84-L87)) |
| Who settles a dispute | A committee whose members' votes the program counts (`committee_vote_resolve`, `finalize_committee_vote`). On devnet it has 3 keys, quorum 2, and the operator holds all three | The Oracle Council votes on chain ([`OracleCouncil.voteForDispute`](https://github.com/trueo-protocol/trueo-contracts/blob/a00730bff098/src/OracleCouncil.sol#L218)); appeals go to TRUE holders, then to 11 attesters ([docs](https://docs.trueo.com/optimistic-oracle)) | The first dispute starts a new proposal round ([`priceDisputed`](https://github.com/Polymarket/uma-ctf-adapter/blob/8b76cc9e0d46/src/UmaCtfAdapter.sol#L163)); a second goes to UMA's token-holder vote (DVM) |
| Is the final vote counted by the contract | Yes: the committee is the last step and its votes are on chain | Not for the last two steps: the TRUE holders' and attesters' verdicts are written by an address with `OPERATOR_ROLE` ([`Escalation.resolveEscalatedDispute`](https://github.com/trueo-protocol/trueo-contracts/blob/a00730bff098/src/Escalation.sol#L160-L168)) | Yes, by UMA's voting contracts |
| Can an admin set the outcome | Only before anyone has cast a bonded vote, to resolve or to cancel (a cancel refunds every position). After the first bonded vote, no | The operator writes escalated outcomes (above) | Yes: an admin can flag a question and, after a 1-hour safety period, resolve it with any payouts ([`flag`, `resolveManually`](https://github.com/Polymarket/uma-ctf-adapter/blob/8b76cc9e0d46/src/UmaCtfAdapter.sol#L209-L270)) |
| What happens if nobody decides | No quorum of voters, or a dispute the committee leaves undecided past its window: the market is cancelled and every position and bond refunded | The market stays open for resolution until someone proposes an outcome | The request stays open until someone proposes; the admin can also resolve it manually (above) |
| Where the rules live | The sha256 of the question, rules and source, on chain from creation; the text in the API | The full text, on chain from creation ([docs](https://docs.trueo.com/markets)) | The question's ancillary data, on chain in the oracle request |
| Markets that break the standards | Refused before they exist: the AI review, the API (no listing) and the relayer refuse them ([standards](MARKET-STANDARDS.md)); the program itself does not | Written standards; a violating market trades and must later resolve to Cancelled ([docs](https://docs.trueo.com/market-integrity-standards)) | Not compared |
| Who can see your position | Nobody: positions are notes in a zero-knowledge pool. Deposits and withdrawals are public | Everyone: YES and NO are ERC-20 tokens in your wallet ([docs](https://docs.trueo.com/trading)) | Everyone: positions are Conditional Token (ERC-1155) balances of your wallet |

## Where Veiled is weaker today

- **The committee is the operator on devnet.** All three committee keys are the operator's, so the operator settles
  every dispute. On mainnet the committee needs independent members, named by a timelocked change; today the admin
  names it with no timelock (`set_committee`).
- **One key upgrades both programs.** The devnet upgrade authority could change any rule above. Mainnet needs a
  multisig with a timelock.
- **The AI judge is trusted for its forecasts.** Its model call is not verified on chain; its receipts are public.
- **No audit, and a one-party trusted setup.** Trueo lists audits by Guardian and iosiro; Veiled has none yet.
- **Thin markets.** Polymarket's depth and UMA's large voter set are years ahead of a hackathon devnet.

## Where Veiled is stronger

- **Positions are private.** Neither of the other two hides who holds what.
- **The last word is counted on chain.** The final step is a vote the program counts, not a result an operator writes in.
- **The admin's hand stops at the first bonded vote.** After that, only voters, a disputer and the committee decide.
- **Nobody waits forever.** A market that cannot be decided is cancelled and refunded on a fixed schedule.

Sources for Veiled: [README § Resolution](../../README.md#resolution), [ECONOMICS.md](ECONOMICS.md), the
[trust table](https://veiledmarkets.xyz/trust) and `solana/programs/veiled_venue/src/instructions/{votes,committee,resolution}.rs`.
