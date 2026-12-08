# Who can change the outcome

A prediction market is only as good as the answer to two questions: who decides how a market resolves, and who can
see your position. This page sets Veiled Markets beside the two resolution designs most common on public chains:

- **An optimistic oracle with escalation.** Anyone proposes an outcome with a bond. A challenge goes to a council, and
  further appeals go to token holders and then to a small set of attesters.
- **An optimistic oracle with a token-holder vote.** Anyone proposes an outcome with a bond. A first dispute restarts
  the proposal, a second goes to the oracle's token-holder vote, and an admin can flag a question and resolve it by
  hand.

Veiled runs on devnet with test money and is unaudited, while markets built on these designs hold real money and are
usually audited. The comparison is about where the power sits in each design, not about maturity. Veiled's side was
brought up to date on 7 December 2026, for the team voters.

## The table

| | Veiled Markets (devnet) | Optimistic oracle with escalation | Optimistic oracle with a token-holder vote |
|---|---|---|---|
| Who proposes an outcome | Any wallet, with a bond, after trading closes. A market needs 3 voters; the most bonded outcome wins. The AI resolver is one ordinary voter, bonded, with a public receipt. On devnet the team's three voter keys add the missing votes when a second reading agrees with the AI; the AI's key and the team keys are the operator's (below) | Anyone, with a bond, then a challenge window | Anyone, with a bond, then a liveness window |
| Who settles a dispute | A committee whose members' votes the program counts (`committee_vote_resolve`, `finalize_committee_vote`). On devnet it has 3 keys, quorum 2, and the operator holds all three | A council votes on chain; appeals go to token holders, then to a small set of attesters | The first dispute starts a new proposal round; a second goes to the token-holder vote |
| Is the final vote counted by the contract | Yes: the committee is the last step and its votes are on chain | Not always: in some implementations the last appeal steps are written on chain by an operator role | Yes, by the oracle's voting contracts |
| Can an admin set the outcome | Only before anyone has cast a bonded vote, to resolve or to cancel (a cancel refunds every position). After the first bonded vote, no | Where an operator writes the escalated outcomes, yes (above) | In common adapters, yes: an admin can flag a question and, after a safety period, resolve it with any payouts |
| What happens if nobody decides | No quorum of voters, or a dispute the committee leaves undecided past its window: the market is cancelled and every position and bond refunded | The market stays open for resolution until someone proposes an outcome | The request stays open until someone proposes, or an admin resolves it by hand |
| Where the rules live | The sha256 of the question, rules and source, on chain from creation; the text in the API | Often the full text, on chain from creation | The question's data, on chain in the oracle request |
| Markets that break the standards | Refused before they exist: the AI review, the API (no listing) and the relayer refuse them ([standards](MARKET-STANDARDS.md)); the program itself does not | Written standards; a violating market trades and must later resolve to Cancelled | Not compared |
| Who can see your position | Nobody: positions are notes in a zero-knowledge pool. Deposits and withdrawals are public | Everyone: outcome tokens are balances of your wallet | Everyone: outcome tokens are balances of your wallet |

## Where Veiled is weaker today

- **The committee is the operator on devnet.** All three committee keys are the operator's, so the operator settles
  every dispute. Before real money the committee needs independent members, named by a timelocked change; today the
  admin names it with no timelock (`set_committee`).
- **On devnet the operator's keys also decide markets nobody disputes.** Since 6 Dec 2026 the keeper casts the team
  voters' votes (`services/keeper/src/team-voter.ts`): on a closed market with the AI's vote and fewer than three
  voters, it asks for a second reading of the rules and the source only, and votes with as many of the team's three
  keys as the quorum needs, only when that reading names the AI's outcome at confidence ≥ 0.9. The reading uses the
  same model, so it is a check, not an independent judge. When nobody else votes, an undisputed market is decided by
  keys the operator holds, and a disputed one by a committee whose keys it holds. Anyone can still vote or dispute
  with a bond.
- **One key upgrades both programs.** The devnet upgrade authority could change any rule above. Real money needs a
  multisig with a timelock.
- **The AI judge is trusted for its forecasts.** Its model call is not verified on chain; its receipts are public.
- **No audit, and a one-party trusted setup.** Markets on the other two designs are usually audited; Veiled is not yet.
- **Thin markets.** Established markets have years of depth and large voter sets; a hackathon devnet has neither.

## Where Veiled is stronger

- **Positions are private.** Neither of the other designs hides who holds what.
- **The last word is counted on chain.** The final step is a vote the program counts, not a result an operator writes in.
- **The admin's hand stops at the first bonded vote.** After that, only voters, a disputer and the committee decide.
  On devnet those voters can be the operator's own AI and team keys (above), but each of their votes is bonded,
  public and open to a dispute.
- **Nobody waits forever.** A market that cannot be decided is cancelled and refunded on a fixed schedule.

Sources for Veiled: [technical reference § Resolution](REFERENCE.md#resolution),
[§ Known limits](REFERENCE.md#known-limits-and-open-risks), [ECONOMICS.md](ECONOMICS.md), the
[trust table](https://veiledmarkets.xyz/trust), `solana/programs/veiled_venue/src/instructions/{votes,committee,resolution}.rs`
and `services/keeper/src/team-voter.ts`.
