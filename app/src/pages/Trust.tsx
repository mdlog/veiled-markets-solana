// Trust & Safety: the trust model, the compliance controls, the security review fixes, the ceremony, what is not
// audited, the known limits, and the live status (with any scheduled, timelocked change).
//
// NEAR-origin: web/src/pages/Trust.tsx, re-skinned in this app's design system. Every row is a fact about this
// deployment; the ceremony line reads the circuit MANIFEST the prover uses.
import { useEffect, useState } from 'react';
import { PAGE_CONTAINER } from '@/lib/layout'
import { useQuery } from '@/lib/solana/use-query';
import { Address } from '@/components/solana/Address';
import { Button, Notice, RecordPanel, SetupBadge, Skeleton, Stat } from '@/components/solana/primitives';
import { DashboardHeader } from '@/components/DashboardHeader';
import { Footer } from '@/components/Footer';
import { API_URL, FEATURES, SETUP_LEVEL, TEAM_VOTERS, VEILED_PROGRAM, ZK_WASM_URL } from '@/lib/solana/config';
import { mockVenueMarkets, mockVenuePublic } from '@/lib/solana/mock/venue';
import { mockCancelTurboRound, mockTurbo, mockTurboRound } from '@/lib/solana/mock/turbo';
import { invalidateTurbo } from '@/lib/solana/turbo';
import { invalidateVenue, readVenueRules } from '@/lib/solana/venue';
import { invalidateReads } from '@/lib/solana/chain';
import { ACTION_RENT_LAMPORTS, formatSol } from '@/lib/solana/fees';
import { useHealth, useMarkets } from '@/lib/solana/market-hooks';
import { readConfig } from '@/lib/solana/api';
import { usePrivateConfig, usePrivateMode } from '@/lib/solana/mode';
import { mockChain } from '@/lib/solana/mock/chain';
import { formatUsdc, relativeTime } from '@/lib/solana/format';
import { DEFAULT_MAX_BUY_BPS } from '@/lib/solana/listing';
import { describeChange, readScheduledChange, whenChange } from '@/lib/solana/scheduled';
import type { ScheduledChange } from '@/lib/solana/types';

/** The trust model, as the PRD states it. */
const TRUST: [string, string, string, string][] = [
  ['Public / explorers', 'Deposits and withdrawals (wallet, amount); every pool trade (market, side, amount, time)', 'Correlate by timing if a user trades right after depositing', 'Link a trade or a position to a wallet'],
  ['Relayer', 'Same as public, plus request metadata (IP)', 'Delay or refuse to relay', 'Change the action, amount, fee or recipient (bound by the proof); steal funds'],
  ['Admin (one key on devnet; mainnet needs a multisig)', 'Same as public', 'Pause deposits, list/delist markets for new buys, change caps; change fees or the screening key only after a public timelock (10 min on devnet, 72 h on mainnet); upgrade both programs, veiled and veiled_venue (one devnet key holds both upgrade authorities); resolve curated markets', 'Freeze withdrawals instantly; take more than the capped fee; send fees anywhere but Treasury; spend user notes'],
  ['Venue resolution committee (3 operator-held keys on devnet, quorum 2; disclosed)', 'Same as public', 'Decide a venue market whose vote was disputed or tied: any 2 of the 3 keys decide. On devnet the operator holds all 3, so the operator decides disputes', 'Decide a market that was not disputed or tied; decide after its 24-hour window (the market is then cancelled and refunded); touch notes or bonds'],
  ['Turbo keeper (anyone may settle)', 'Same as public', 'Open turbo rounds and settle them first, choosing by when they settle among the real Chainlink prices published inside the close window (30 s after the close)', 'Type in a price; settle with a price from outside the window; touch stakes'],
  ['Screening service', 'Depositing/withdrawing wallet', "Refuse an attestation for a specific wallet (this can block that wallet's exit: the compliance trade-off)", 'See positions'],
  ['Market creator (external markets)', 'Same as public', 'Resolve its market; trade against the pool like any counterparty', 'Touch notes; it can win your stake only the way any counterparty can, which is why external markets are vetted before listing'],
  ['User', 'Own notes', 'Disclose any note or full history', 'Send value to another person inside the pool'],
];

/**
 * How resolution compares with the two optimistic-oracle designs most common on public chains
 * (docs/solana/COMPARISON.md). Veiled's column is devnet.
 */
const COMPARE: [string, string, string, string][] = [
  ['The final vote is counted by the program', 'Yes: the committee votes on chain (on devnet the operator holds its 3 keys)', 'Not always: in some implementations an operator role writes the last appeal verdicts', 'Yes, by the oracle\u2019s voting contracts'],
  ['An admin can set the outcome', 'Only before the first bonded vote (resolve, or cancel with refunds)', 'Where an operator writes escalated outcomes, yes', 'In common adapters, yes: flag, then resolve by hand after a safety period'],
  ['A market nobody can decide', 'Cancelled on schedule; every position and bond refunded', 'Stays open until someone proposes', 'Stays open until someone proposes'],
  ['Who can see your position', 'Nobody: notes in a zero-knowledge pool', 'Everyone: outcome tokens in your wallet', 'Everyone: outcome tokens in your wallet'],
];
const COMPARISON_DOC = 'https://github.com/mdlog/veiled-markets-solana/blob/solana/docs/solana/COMPARISON.md';

/**
 * The tables for this deployment. pm-AMM's curated and external markets, its pooled REDEEM and its expiry rule apply
 * only while FEATURES.pmamm is on; a venue-only build states the venue's own rules instead.
 */
const VENUE_VOTERS: [string, string, string, string] = [
  'Bonded voters',
  'Same as public',
  "Vote an outcome after the close with a bond; the outcome with the most bonded wins the count, and a wrong vote's bond goes to the right ones",
  "Change a market's rules, which are hashed on chain at creation; settle a disputed or tied count, which goes to the committee",
];
/**
 * The operator's AI roles and the team voter keys (services/keeper ai-voter.ts, team-voter.ts): the AI resolver votes on
 * every listed market and on the markets of the pots it judges; the team voters vote only after it, when a second
 * reading agrees with it.
 */
const VENUE_AI: [string, string, string, string][] = [
  [
    'AI resolver (one key the operator runs)',
    'Same as public, plus the evidence revealed at the cutoff on a market with an evidence pot',
    'Cast one bonded vote on any listed market after the close, only when it is at least 90% sure, with a public receipt of its reasoning and sources. On a market with a pot it reads the resolution source and the evidence; on one without, the source alone. It counts as one of the 3 voters a market needs',
    'Vote without a bond; escape a dispute or the loss of its bond; decide a disputed or tied market',
  ],
  [
    `Team voters (3 keys the operator holds on devnet: ${TEAM_VOTERS.join(', ')})`,
    "Same as public; their reading gets the market's rules and resolution source, not the evidence or the AI's vote",
    "Add the votes a closed market still needs to reach 3 voters, after the AI resolver has voted: each a bonded vote with a public receipt, cast only when a second reading by the same model settles the market at 90% or more on the outcome the AI voted. When no one else votes, an undisputed market is decided by the operator's keys",
    'Vote without a bond; escape a dispute or the loss of its bond; decide a disputed or tied market, which goes to the committee (also held by the operator on devnet)',
  ],
  [
    'AI judge of evidence pots (one key the operator runs)',
    "Each item's text once its commit is on chain, not who sent it",
    'Post its forecast before and after each item, in commit order, on chain with the hash of a public receipt; judge an item a duplicate',
    'Take a stake, change how a payout is computed, or see who sent an item. Its model call is not verified on chain, so it is trusted for its forecasts',
  ],
];
const VENUE_ADMIN_CAN =
  "Pause deposits and, like the guardian, the venue's entry actions; change caps; change fees, bonds, windows or the screening key only after a public timelock (10 min on devnet, 72 h on mainnet); name the venue committee and its quorum, with no timelock; upgrade both programs, veiled and veiled_venue (one devnet key holds both upgrade authorities); resolve or cancel a venue market only before anyone has cast a bonded vote (a cancel refunds every position); fund the multi pool and approve multi legs";
const trustRows = (): [string, string, string, string][] =>
  FEATURES.pmamm
    ? TRUST
    : TRUST.flatMap((r) =>
        r[0].startsWith('Market creator') ? [VENUE_VOTERS, ...(FEATURES.evidence ? VENUE_AI : [])]
          : r[0].startsWith('Admin') ? [[r[0], r[1], VENUE_ADMIN_CAN, r[3]]]
          : [r],
      );

const CONTROLS: [string, string, string][] = [
  ['A1', 'Screened deposits', 'Every deposit carries a signed screening attestation for the depositing wallet, bound to this program and cluster and checked on chain (Range risk API; a deny list on devnet).'],
  ['A2', 'Caps', 'A minimum and a maximum per deposit, a per-wallet cap over 24 hours, and a pool cap measured on the USDC the pool actually holds, all enforced on chain.'],
  ['A3', 'Screened exits', 'Every withdrawal needs an attestation for the recipient wallet.'],
  ['A4', 'Pauses stop entries, never exits', "The guardian can pause deposits. The guardian or the admin can pause the venue's buying and selling, market creation, liquidity adds, turbo bets and multi buys. Withdrawals, redemptions, refunds, liquidity withdrawals and turbo and multi claims can never be paused."],
  ['A5', 'Selective disclosure', 'A receipt for any single note, or a viewing key for your full history, verifiable against the chain.'],
  ['B1', 'Origin-bound notes', 'Value never changes owner inside the pool. A withdrawal can only pay the wallet that deposited, enforced by the proof.'],
];

/** What the 2 Dec 2026 program review changed (ARCHITECTURE §12). */
const REVIEW_FIXES: [string, string, string][] = [
  ['F-01', 'Capped fees, to Treasury only', "Every relayer fee is bound into the proof, is paid only to the Veiled Treasury, and can never exceed the on-chain cap of at most 1 USDC."],
  ['F-04', 'Timelocked changes', 'Fee limits and the screening key change only after a public delay: 72 hours on mainnet, 10 minutes on devnet. Anyone can see a pending change before it applies.'],
  ['F-05', 'Vetted markets, capped buys', "Private buys only in Veiled-curated markets and in external markets the admin vetted. One private buy can put at most 10% of the market's liquidity into the swap. Selling and redeeming never depend on listing."],
  ['F-02', 'Trees roll over', 'When the note tree fills up, the pool opens the next one. Notes in closed trees stay spendable; the app finds them in every tree.'],
  ['F-03', 'Proofs survive busy pools', 'Each tree remembers its last 2,048 roots. If the pool moves on while your proof is built, the app rebuilds it and sends it again; nothing is spent in between.'],
  ['F-06', 'A pool cap that measures the pool', 'The deposit cap reads the USDC the pool holds, so trading losses and fees cannot block deposits.'],
];

const VENUE_F05: [string, string, string] = ['F-05', 'Vetted markets, capped buys', "Private pm-AMM buys only in vetted markets, at most 10% of the market's vault per buy; pm-AMM markets are off the list since 3 Dec, and selling and redeeming held shares never depended on it. The venue, which this review did not cover, has its own cap: one private buy can put at most 20% of a market's liquidity into the swap."];
const reviewRows = () => (FEATURES.pmamm ? REVIEW_FIXES : REVIEW_FIXES.map((r) => (r[0] === 'F-05' ? VENUE_F05 : r)));

/** Known limits and residual risks. */
const LIMITS: [string, string][] = [
  ['Small anonymity set at launch', 'Privacy grows with the number of people using the pool. With few users, a position is hidden among few.'],
  ['Pooled settlement is all-or-nothing per market', "The pool claims a resolved market's winnings for every private holder at once. If that claim fails, no private winner of that market can redeem until it succeeds."],
  ['An unresolved market locks its shares', 'A market that expires and is never resolved locks its shares until it resolves.'],
  ['Timing correlation', 'If you deposit and trade a minute later while nobody else is active, an observer can guess. Deposit a standard amount and wait before your first private action: the Deposit dialog shows how many deposits yours matches and how many wallets deposited in the last 24 hours.'],
  ['Unaudited programs', 'Neither program (veiled, veiled_venue), the circuit, the relayer nor the other services have had an external audit.'],
  ['Devnet only', 'No real money. A public ceremony, an external audit and a legal review come before mainnet.'],
  ['Counterparties can win your stake', 'Trading on any market can move value to the other side economically, as it would without Veiled. B1 holds per note: value never changes owner inside the pool.'],
  ['Screening can block an exit', "The screening service can refuse a specific wallet's attestation, and with it that wallet's withdrawal. This is the compliance trade-off of screened exits."],
];
const limitRows = (): [string, string][] =>
  FEATURES.pmamm
    ? LIMITS
    : LIMITS.flatMap(([k, v]): [string, string][] =>
        k.startsWith('Pooled settlement') ? []
          : k === 'An unresolved market locks its shares' ? [['A market nobody settles is cancelled', 'If no outcome is settled by its settlement deadline, the market is cancelled and each position is refunded its share of what its outcome took in.']]
          : [[k, v]],
      ).concat([
        ['A trading pause also stops selling', 'While the venue pauses trading, you leave a market by redeeming after it resolves, or by a refund if it is cancelled.'],
        ...(FEATURES.turbo ? ([['Unclaimed turbo stakes go to the Treasury', "A round's unclaimed stakes are swept to the Treasury 30 days after it ends. A stake whose payout is not above the relayer fee cannot be claimed through the relayer."]] as [string, string][]) : []),
      ]);

interface Manifest {
  constraints: number;
  setup: string;
  setupNote?: string;
  contributions?: { index: number; name: string; hash: string }[];
  sha256: Record<string, string>;
}

function Ceremony() {
  const manifest = useQuery<Manifest>(['zk-manifest'], async () => (await (await fetch('/zk/MANIFEST.json')).json()) as Manifest, { staleTime: Infinity });
  const state = SETUP_LEVEL;
  return (
    <section id="ceremony" aria-labelledby="ceremony-h" className="scroll-mt-24">
      <RecordPanel title={<span id="ceremony-h">Trusted setup</span>}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <SetupBadge />
          <span className="text-sm text-white">{state === 'ceremony' ? 'Ceremony complete (one party)' : 'Ceremony not yet run'}</span>
        </div>
        <p className="mb-5 max-w-3xl text-sm text-surface-200">
          Groth16 proofs need a proving key made in a setup. The key shipped here comes from a phase-2 ceremony: three contributions, all made by the project owner on two machines, then a Solana mainnet blockhash beacon announced in advance. With one party you are trusting that party to have discarded its randomness; a public multi-party ceremony (where one honest contributor is enough) is needed before mainnet. The
          transcript is in <span className="font-mono text-xs">circuits/ceremony/</span>. It is for devnet: mainnet use also needs an audit.
        </p>
        {manifest.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : manifest.data ? (
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat
              label="Contributions"
              value={manifest.data.contributions ? `${manifest.data.contributions.filter((c) => !/beacon/i.test(typeof c === 'string' ? c : c.name ?? '')).length}, one party, plus a beacon` : 'n/a'}
            />
            <Stat label="Constraints" value={manifest.data.constraints.toLocaleString('en-US')} />
            <Stat label="Proving key sha256" value={<span title={manifest.data.sha256['spend_v2_final.zkey']}>{manifest.data.sha256['spend_v2_final.zkey']?.slice(0, 16)}…</span>} />
            <Stat label="Circuit wasm sha256" value={<span title={manifest.data.sha256['spend_v2.wasm']}>{manifest.data.sha256['spend_v2.wasm']?.slice(0, 16)}…</span>} />
          </dl>
        ) : (
          <p className="text-xs text-surface-400">The setup manifest could not be loaded.</p>
        )}
        <p className="mt-4 text-xs text-surface-400">
          Your browser downloads exactly these files to build proofs ({ZK_WASM_URL.replace(/\/zk\/.*$/, '/zk/')}). Check them:{' '}
          <a className="text-sky-300 hover:underline" href="/zk/MANIFEST.json">MANIFEST.json</a>,{' '}
          <a className="text-sky-300 hover:underline" href="/zk/verification_key.json">verification_key.json</a>.
        </p>
      </RecordPanel>
    </section>
  );
}

function timelockLabel(sec: number | undefined): string {
  if (sec === undefined) return 'Timelocked';
  if (sec === 0) return 'Immediate (localnet)';
  if (sec >= 3600) return `${Math.round(sec / 3600)} h`;
  return `${Math.round(sec / 60)} min`;
}

/** The timelocked change waiting out its delay: the demo admin's in demo mode, Config.pending (from the API) otherwise. */
function useScheduledChange() {
  const mode = usePrivateMode();
  const cfg = usePrivateConfig();
  const [change, setChange] = useState<ScheduledChange | null>(null);
  const [known, setKnown] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    if (mode === 'mock') {
      setChange(cfg?.scheduledChange ?? null);
      setKnown(!!cfg);
      setFailed(false);
      return;
    }
    readScheduledChange().then(
      (c) => {
        if (!live) return;
        setChange(c);
        setKnown(true);
      },
      () => live && setFailed(true),
    );
    const id = setInterval(() => setTick((t) => t + 1), 60_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [mode, cfg, tick]);
  return { change, known, failed };
}

function ScheduledChangeRow({ timelock, minFee, maxFee, configAccount }: { timelock: string; minFee: number; maxFee: number; configAccount?: string }) {
  const { change, known, failed } = useScheduledChange();
  return (
    <div className="mt-6 border-t border-white/10 pt-4 text-sm" data-testid="scheduled-change">
      {change ? (
        <p className="text-surface-200">
          <span className="font-medium text-warn">Scheduled change:</span> {describeChange(change, { minFee, maxFee }).join('; ')}, {whenChange(change)}. Until then the current values apply, and anyone can read the change on chain before it does.
        </p>
      ) : (
        <p className="text-surface-400">
          {known ? (
            'No change scheduled.'
          ) : failed ? (
            <>The API did not answer, so scheduled changes could not be read just now{configAccount ? <> (they are in the Config account <Address value={configAccount} copy={false} />)</> : null}.</>
          ) : (
            'Reading scheduled changes…'
          )}{' '}
          A change to the fee bounds, the screening key or the attestation lifetime is published on chain and shown here {timelock === 'Immediate (localnet)' ? 'before it applies' : `${timelock} before it can apply`}. Changes to the venue&apos;s fees, bonds and windows wait out a delay too, but are not shown here yet.
        </p>
      )}
    </div>
  );
}

function Status() {
  const [live, setLive] = useState<Awaited<ReturnType<typeof readConfig>> | null>(null);
  const [loading, setLoading] = useState(true);
  const cfg = usePrivateConfig();
  const mode = usePrivateMode();
  const health = useHealth();
  const venue = useQuery(['venue-rules'], readVenueRules, { enabled: !FEATURES.pmamm });
  useEffect(() => {
    readConfig().then(
      (c) => {
        setLive(c);
        setLoading(false);
      },
      () => setLoading(false),
    );
  }, []);
  return (
    <RecordPanel title="System status">
      {loading || !cfg || !live ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={`Veiled program on ${live.cluster}`} value={live.deployed ? <span className="text-yes-400">Deployed</span> : <span className="text-warn">Not deployed yet</span>} sub={<Address value={live.programId} copy={false} />} />
          <Stat label="Relayer" value={live.relayerEnabled ? <span className="text-yes-400">Running</span> : <span className="text-warn">Off</span>} sub={live.relayerFeeAccount ? <>fees to Treasury <Address value={live.relayerFeeAccount} copy={false} /></> : 'no fee account yet'} />
          <Stat label="Private actions" value={mode === 'sdk' ? <span className="text-yes-400">Live</span> : <span className="text-warn">Demo pool</span>} sub={mode === 'sdk' ? 'proofs go to the relayer' : 'real proofs, simulated pool'} />
          <Stat label="Deposits" value={cfg.depositsPaused ? <span className="text-warn">Paused</span> : <span className="text-yes-400">Open</span>} sub="Withdrawals are always open" />
          <Stat label="Pool total" value={formatUsdc(cfg.tvl, { compact: true })} sub={`cap ${formatUsdc(cfg.tvlCap, { compact: true })}`} />
          <Stat label="Per deposit / per wallet 24 h" value={`${formatUsdc(cfg.maxDeposit, { unit: false })} / ${formatUsdc(cfg.walletCap24h, { unit: false })}`} sub={`USDC; at least ${formatUsdc(cfg.minDeposit)} per deposit`} />
          <Stat label="Relayer fee" value={`${formatUsdc(cfg.minFee, { unit: false })} to ${formatUsdc(cfg.maxFee)}`} sub={`minimum to cap per action, paid to Treasury; covers ${formatSol(ACTION_RENT_LAMPORTS)} of nullifier rent`} />
          {FEATURES.pmamm ? (
            <Stat label="Private buy cap" value={`${((cfg.maxBuyBps ?? DEFAULT_MAX_BUY_BPS) / 100).toFixed(0)}%`} sub="of a market's liquidity per buy" />
          ) : (
            <Stat label="Private buy cap (venue)" value={venue.data ? `${(venue.data.maxBuyBps / 100).toFixed(0)}%` : '…'} sub="of a market's liquidity per buy" />
          )}
          <Stat label="Fee and key changes" value={timelockLabel(cfg.configTimelockSec)} sub="public delay before they apply" />
          <Stat label="Active note tree" value={`#${cfg.activeTree ?? 0}`} sub="closed trees stay spendable" />
          <Stat label="RPC" value={health.data?.rpc ?? (health.error ? 'unreachable' : '…')} />
          <Stat label="Indexer lag" value={health.data ? `${health.data.indexerLagSlots} slots` : '…'} />
          <Stat label="Last relay" value={health.data?.lastRelayAt ? relativeTime(health.data.lastRelayAt) : 'none yet'} />
        </dl>
      )}
      {cfg && live && <ScheduledChangeRow timelock={timelockLabel(cfg.configTimelockSec)} minFee={cfg.minFee} maxFee={cfg.maxFee} configAccount={live.configAccount} />}
    </RecordPanel>
  );
}

function DemoControls() {
  const { markets } = useMarkets();
  const cfg = usePrivateConfig();
  const chainState = useMockChain();
  const apply = (fn: Parameters<typeof mockChain.update>[0]) => mockChain.update(fn);
  const awaiting = (markets ?? []).filter((m) => !m.resolved && m.endTs <= Date.now() / 1000);
  // Venue markets the admin can still cancel (no bonded vote yet): the demo plays the venue admin.
  const cancellable = FEATURES.venueMarkets && chainState ? mockVenueMarkets().filter((v) => v.status === 'active' || v.status === 'closed') : [];
  const [venueError, setVenueError] = useState<string | null>(null);
  const cancelVenue = (market: string) => {
    setVenueError(null);
    try {
      mockVenuePublic(market, 'venue-admin', { name: 'cancel_market' }, { admin: true });
      invalidateVenue();
      invalidateReads();
    } catch (e) {
      setVenueError(e instanceof Error ? e.message : String(e));
    }
  };
  // Turbo rounds this browser bet on that are not settled yet: the venue admin may cancel one (`cancel_round`), and
  // every stake on it refunds.
  const turboOpen = FEATURES.turbo && chainState
    ? Object.keys(mockTurbo().bets).map((r) => mockTurboRound(r)).filter((r): r is NonNullable<typeof r> => r !== null && r.status === 'active')
    : [];
  const cancelTurbo = (round: string) => {
    setVenueError(null);
    try {
      mockCancelTurboRound(round);
      invalidateTurbo();
    } catch (e) {
      setVenueError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <RecordPanel title="Demo controls" tag={false}>
      <p className="mb-4 text-sm text-surface-200">
        In demo mode you play the guardian, the admin and the rest of the pool. These change only the simulated pool in this browser.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={cfg?.depositsPaused ? 'primary' : 'secondary'} onClick={() => apply((s) => { s.depositsPaused = !s.depositsPaused; })}>
          {cfg?.depositsPaused ? 'Resume deposits' : 'Pause deposits (guardian)'}
        </Button>
        {awaiting.map((m) => (
          <span key={m.address} className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-white/10 px-2 py-1">
            <span className="max-w-[16rem] truncate text-xs text-surface-400" title={m.name}>{m.name}</span>
            <Button size="sm" variant="ghost" className="text-yes-400" onClick={() => apply((s) => { s.resolutions[m.address] = 1; })}>Resolve YES</Button>
            <Button size="sm" variant="ghost" className="text-no-400" onClick={() => apply((s) => { s.resolutions[m.address] = 2; })}>Resolve NO</Button>
          </span>
        ))}
        {cancellable.map((v) => (
          <span key={v.market} className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-white/10 px-2 py-1" data-testid="venue-admin-cancel">
            <span className="max-w-[16rem] truncate text-xs text-surface-400" title={v.metadata?.question ?? v.market_id}>{v.metadata?.question ?? `Venue market #${v.market_id}`}</span>
            <Button size="sm" variant="ghost" className="text-no-400" onClick={() => cancelVenue(v.market)}>Cancel (venue admin)</Button>
          </span>
        ))}
        {turboOpen.map((r) => (
          <span key={r.round} className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-white/10 px-2 py-1" data-testid="turbo-admin-cancel">
            <span className="text-xs text-surface-400">{r.symbol} round, closes {new Date(r.close_ts * 1000).toLocaleTimeString()}</span>
            <Button size="sm" variant="ghost" className="text-no-400" onClick={() => cancelTurbo(r.round)}>Cancel round (venue admin)</Button>
          </span>
        ))}
        <Button size="sm" variant="secondary" onClick={() => apply((s) => { s.activeTree += 1; })}>
          Roll over the note tree (now #{chainState.activeTree})
        </Button>
        <Button
          size="sm"
          variant={chainState.staleNext ? 'primary' : 'secondary'}
          onClick={() => apply((s) => { s.staleNext = !s.staleNext; })}
          title="The next private action meets UnknownRoot once and is re-proved"
        >
          {chainState.staleNext ? 'Next proof will go stale' : 'Make the next proof go stale'}
        </Button>
        <Button
          size="sm"
          variant={chainState.pending ? 'primary' : 'secondary'}
          onClick={() => apply((s) => { s.pending = s.pending ? null : { eta: Math.floor(Date.now() / 1000) + (cfg?.configTimelockSec ?? 600), maxFee: 500_000 }; })}
          title="The admin proposes a lower relayer fee cap; it waits out the public delay"
        >
          {chainState.pending ? 'Drop the scheduled change (admin)' : 'Schedule a fee cap change (admin)'}
        </Button>
        <Button size="sm" variant="danger" onClick={() => mockChain.reset()}>
          Reset demo pool
        </Button>
      </div>
      {venueError && <Notice tone="error" title="The venue refused">{venueError}</Notice>}
    </RecordPanel>
  );
}

/** The demo chain's state, re-rendering when it changes. */
function useMockChain() {
  const [state, setState] = useState(mockChain.get());
  useEffect(() => mockChain.subscribe(() => setState(mockChain.get())), []);
  return state;
}

export function Trust() {
  const mode = usePrivateMode();
  return (
    <div className="min-h-screen bg-surface-950 flex flex-col">
      <DashboardHeader />
      <main className="flex-1 pt-20 pb-20 md:pb-0">
        <div className={`${PAGE_CONTAINER} w-full pt-8`} data-testid="page-body">
          <header className="mb-8 max-w-3xl">
            <p className="mb-3 font-mono text-xs uppercase tracking-wider text-surface-400">What we promise and what we don&apos;t</p>
            <h1 className="font-display text-4xl text-white">Trust &amp; Safety</h1>
            <p className="mt-4 text-base text-surface-200">
              Veiled hides which wallet holds which position. It does not hide that money entered or left, and it is not a way to move money between people.
            </p>
          </header>
          <div className="space-y-6">
            <section aria-labelledby="model-h">
              <h2 id="model-h" className="mb-4 text-xl text-white">Trust model</h2>
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <caption className="sr-only">Who sees what, who can do what, who cannot</caption>
                  <thead className="bg-surface-900">
                    <tr className="font-mono text-xs uppercase tracking-wider text-surface-400">
                      <th scope="col" className="px-4 py-3 font-semibold">Party</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Sees</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Can</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Cannot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trustRows().map(([p, sees, can, cannot]) => (
                      <tr key={p} className="border-t border-white/10 align-top">
                        <th scope="row" className="px-4 py-3 font-semibold text-white">{p}</th>
                        <td className="px-4 py-3 text-surface-200">{sees}</td>
                        <td className="px-4 py-3 text-surface-200">{can}</td>
                        <td className="px-4 py-3 text-white">{cannot}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section id="compare" aria-labelledby="compare-h" className="scroll-mt-24">
              <h2 id="compare-h" className="mb-2 text-xl text-white">How resolution compares</h2>
              <p className="mb-4 text-sm text-surface-300">
                Against the two optimistic-oracle designs most common on public chains. Markets built on them hold real money and are usually audited; Veiled is an unaudited devnet.{' '}
                <a href={COMPARISON_DOC} target="_blank" rel="noopener noreferrer" className="text-brand-300 underline-offset-2 hover:underline">
                  How each design works, in detail
                </a>
              </p>
              <div className="overflow-x-auto rounded-xl border border-white/10">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <caption className="sr-only">How resolution and privacy compare with the two common optimistic-oracle designs</caption>
                  <thead className="bg-surface-900">
                    <tr className="font-mono text-xs uppercase tracking-wider text-surface-400">
                      <th scope="col" className="px-4 py-3 font-semibold">Question</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Veiled (devnet)</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Optimistic oracle with escalation</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Optimistic oracle with a token vote</th>
                    </tr>
                  </thead>
                  <tbody>
                    {COMPARE.map(([q, veiled, escalated, tokenVote]) => (
                      <tr key={q} className="border-t border-white/10 align-top">
                        <th scope="row" className="px-4 py-3 font-semibold text-white">{q}</th>
                        <td className="px-4 py-3 text-white">{veiled}</td>
                        <td className="px-4 py-3 text-surface-200">{escalated}</td>
                        <td className="px-4 py-3 text-surface-200">{tokenVote}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section id="controls" aria-labelledby="controls-h" className="scroll-mt-24">
              <h2 id="controls-h" className="mb-4 text-xl text-white">Compliance controls</h2>
              <ul className="grid gap-3 md:grid-cols-2">
                {CONTROLS.map(([id, name, rule]) => (
                  <li key={id} className="panel flex gap-4 p-4">
                    <span className="font-mono text-xs text-brand-300">{id}</span>
                    <div>
                      <p className="text-base text-white">{name}</p>
                      <p className="mt-1 text-sm text-surface-200">{rule}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section id="review" aria-labelledby="review-h" className="scroll-mt-24">
              <h2 id="review-h" className="mb-2 text-xl text-white">Security review fixes</h2>
              <p className="mb-4 max-w-3xl text-sm text-surface-200">
                An internal review of the veiled program and the circuit on 2 December 2026 found one critical, one high, three medium and one low issue. It found no way to steal notes,
                double-spend or drain the pool, but the fee and market paths could move value between people. These rules answer every finding. The venue program&apos;s
                first stage had its own review (seven findings, all fixed); its resolution, turbo, multi and evidence code has tests only.
              </p>
              <ul className="grid gap-3 md:grid-cols-2" data-testid="review-fixes">
                {reviewRows().map(([id, name, rule]) => (
                  <li key={id} className="panel flex gap-4 p-4">
                    <span className="font-mono text-xs text-brand-300">{id}</span>
                    <div>
                      <p className="text-base text-white">{name}</p>
                      <p className="mt-1 text-sm text-surface-200">{rule}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <Ceremony />

            <RecordPanel title="Audit">
              <p className="text-sm text-surface-200">
                <span className="font-semibold text-warn">Not audited.</span> Neither program (veiled, veiled_venue), the spend circuit nor the services have had an external audit; they have had the internal reviews above and tests. An external audit is a condition for mainnet.
              </p>
            </RecordPanel>

            <section id="limits" aria-labelledby="limits-h" className="scroll-mt-24">
              <h2 id="limits-h" className="mb-4 text-xl text-white">Known limits and residual risks</h2>
              <ul className="divide-y divide-white/10 rounded-xl border border-white/10">
                {limitRows().map(([k, v]) => (
                  <li key={k} className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                    <p className="font-semibold text-white">{k}</p>
                    <p className="text-sm text-surface-200">{v}</p>
                  </li>
                ))}
                {mode === 'mock' && (
                  <li className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                    <p className="font-semibold text-warn">Demo mode (this build)</p>
                    <p className="text-sm text-surface-200">
                      The keys, notes, encryption and zero-knowledge proofs are real and run in your browser. The pool, relayer and screening are simulated in this browser until
                      the Veiled program is deployed and the relayer is on.
                    </p>
                  </li>
                )}
              </ul>
            </section>

            <Status />
            {mode === 'mock' ? <DemoControls /> : <Notice tone="info" title="Live mode">Controls belong to the guardian and the admin on chain: one devnet key each, not a multisig. Mainnet would need a multisig.</Notice>}
            <p className="text-xs text-surface-500">
              Program <Address value={VEILED_PROGRAM} copy={false} /> · API <span className="font-mono">{API_URL || '/v1 on this site'}</span>
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
