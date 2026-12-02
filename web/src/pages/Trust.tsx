import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { Address } from '@/components/Address'
import { Page, PageHeader } from '@/components/AppShell'
import { Button, Notice, RecordPanel, SetupBadge, Skeleton, Stat } from '@/components/primitives'
import { config, CONSTANTS } from '@/config'
import { ACTION_RENT_LAMPORTS, formatSol } from '@/data/fees'
import { useApiConfig, useHealth, useMarkets } from '@/data/hooks'
import { usePrivateConfig, usePrivateMode } from '@/private/mode'
import { mockChain } from '@/data/mock/chain'
import { formatUsdc, relativeTime } from '@/lib/format'
import { DEFAULT_MAX_BUY_BPS } from '@/data/listing'
import { describeChange, readScheduledChange, whenChange } from '@/data/scheduled'

/** PRD §6, verbatim. */
const TRUST: [string, string, string, string][] = [
  ['Public / explorers', 'Deposits and withdrawals (wallet, amount); every pool trade (market, side, amount, time)', 'Correlate by timing if a user trades right after depositing', 'Link a trade or a position to a wallet'],
  ['Relayer', 'Same as public, plus request metadata (IP)', 'Delay or refuse to relay', 'Change the action, amount, fee or recipient (bound by the proof); steal funds'],
  ['Admin multisig', 'Same as public', 'Pause deposits, list/delist markets for new buys, change caps; change fees or the screening key only after a public timelock (72 h on mainnet); upgrade the program; resolve curated markets', 'Freeze withdrawals instantly; take more than the capped fee; send fees anywhere but Treasury; spend user notes'],
  ['Screening service', 'Depositing/withdrawing wallet', "Refuse an attestation for a specific wallet (this can block that wallet's exit: the compliance trade-off)", 'See positions'],
  ['Market creator (external markets)', 'Same as public', 'Resolve its market; trade against the pool like any counterparty', 'Touch notes; it can win your stake only the way any counterparty can, which is why external markets are vetted before listing'],
  ['User', 'Own notes', 'Disclose any note or full history', 'Send value to another person inside the pool'],
]

const CONTROLS: [string, string, string][] = [
  ['A1', 'Screened deposits', 'Every deposit carries a signed screening attestation for the depositing wallet, bound to this program and cluster and checked on chain (Range risk API; a deny list on devnet).'],
  ['A2', 'Caps', 'A minimum and a maximum per deposit, a per-wallet cap over 24 hours, and a pool cap measured on the USDC the pool actually holds, all enforced on chain.'],
  ['A3', 'Screened exits', 'Every withdrawal needs an attestation for the recipient wallet.'],
  ['A4', 'Pause deposits only', 'The guardian can pause deposits. Trades, redemptions and withdrawals can never be paused.'],
  ['A5', 'Selective disclosure', 'A receipt for any single note, or a viewing key for your full history, verifiable against the chain.'],
  ['B1', 'Origin-bound notes', 'Value never changes owner inside the pool. A withdrawal can only pay the wallet that deposited, enforced by the proof.'],
]

/** What the 2 Dec 2026 program review changed (ARCHITECTURE §12, security review fixes). */
const REVIEW_FIXES: [string, string, string][] = [
  ['F-01', 'Capped fees, to Treasury only', 'Every relayer fee is bound into the proof, is paid only to the Veiled Treasury, and can never exceed the on-chain cap of at most 1 USDC. A fee can no longer carry value to anyone.'],
  ['F-04', 'Timelocked changes', 'Fee limits and the screening key change only after a public delay: 72 hours on mainnet, 10 minutes on devnet. Anyone can see a pending change before it applies.'],
  ['F-05', 'Vetted markets, capped buys', "Private buys only in Veiled-curated markets and in external markets the admin vetted for resolver, liquidity and expiry. One private buy can put at most 10% of the market's liquidity into the swap. Selling and redeeming never depend on listing."],
  ['F-02', 'Trees roll over', 'When the note tree fills up, the pool opens the next one. Notes in closed trees stay spendable; the app finds them in every tree.'],
  ['F-03', 'Proofs survive busy pools', 'Each tree remembers its last 2,048 roots. If the pool moves on while your proof is built, the app rebuilds it and sends it again; nothing is spent in between.'],
  ['F-06', 'A pool cap that measures the pool', 'The deposit cap reads the USDC the pool holds, so trading losses and fees cannot block deposits.'],
]

/** PRD §6 known limits, then the residual risks of ARCHITECTURE §12. */
const LIMITS: [string, string][] = [
  ['Small anonymity set at launch', 'Privacy grows with the number of people using the pool. With few users, a position is hidden among few.'],
  ['Pooled settlement is all-or-nothing per market', "The pool claims a resolved market's winnings for every private holder at once. If that claim fails, for example because the market's vault is short, no private winner of that market can redeem until it succeeds."],
  ['An unresolved market locks its shares', "A market that expires and is never resolved locks its shares until it resolves. The creator of an external market decides its resolution, which is one reason external markets are vetted before listing."],
  ['Timing correlation', 'If you deposit and trade a minute later while nobody else is active, an observer can guess. Wait, and vary amounts.'],
  ['Single-contributor setup', 'The proving key comes from one contributor until the ceremony completes. Whoever ran it could forge proofs. A multi-party ceremony replaces it before mainnet.'],
  ['Unaudited program', 'The program, circuit and relayer have not had an external audit.'],
  ['Devnet only', 'No real money. Mainnet is gated on the ceremony, an audit and legal review.'],
  ['Counterparties can win your stake', 'Trading on any market can move value to the other side economically, as it would without Veiled. B1 holds per note: value never changes owner inside the pool.'],
  ['Screening can block an exit', "The screening service can refuse a specific wallet's attestation, and with it that wallet's withdrawal. This is the compliance trade-off of screened exits."],
]

interface Manifest {
  constraints: number
  setup: string
  setupNote?: string
  contributions: { index: number; name: string; hash: string }[]
  sha256: Record<string, string>
}

function Ceremony() {
  const { data: cfg } = useApiConfig()
  const manifest = useQuery({
    queryKey: ['zk-manifest'],
    queryFn: async () => (await (await fetch(`${config.zkBaseUrl}MANIFEST.json`)).json()) as Manifest,
    staleTime: Infinity,
  })
  const state = cfg?.ceremony?.state ?? CONSTANTS.setupLevel
  return (
    <section id="ceremony" aria-labelledby="ceremony-h" className="scroll-mt-24">
      <RecordPanel title={<span id="ceremony-h">Trusted setup</span>}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <SetupBadge />
          <span className="text-body-sm text-ivory">{state === 'complete' ? 'Multi-party ceremony complete' : 'Ceremony not yet run'}</span>
        </div>
        <p className="mb-5 max-w-3xl text-body-sm text-text">
          Groth16 proofs need a proving key made in a setup. The key shipped here was made by a single contributor, so
          the person who made it could, in principle, forge proofs. It is for devnet only. A public multi-party ceremony,
          where one honest contributor is enough, replaces it at the same path before any mainnet use.
        </p>
        {manifest.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : manifest.data ? (
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Contributors" value={manifest.data.contributions.length} />
            <Stat label="Constraints" value={manifest.data.constraints.toLocaleString('en-US')} />
            <Stat label="Proving key sha256" value={<span title={manifest.data.sha256['spend_v2_final.zkey']}>{manifest.data.sha256['spend_v2_final.zkey']?.slice(0, 16)}…</span>} />
            <Stat label="Circuit wasm sha256" value={<span title={manifest.data.sha256['spend_v2.wasm']}>{manifest.data.sha256['spend_v2.wasm']?.slice(0, 16)}…</span>} />
          </dl>
        ) : (
          <p className="text-caption text-muted">The setup manifest could not be loaded.</p>
        )}
        <p className="mt-4 text-caption text-muted">
          Your browser downloads exactly these files to build proofs. Check them:{' '}
          <a className="text-day hover:underline" href={`${config.zkBaseUrl}MANIFEST.json`}>MANIFEST.json</a>,{' '}
          <a className="text-day hover:underline" href={`${config.zkBaseUrl}verification_key.json`}>verification_key.json</a>.
        </p>
      </RecordPanel>
    </section>
  )
}

function timelockLabel(sec: number | undefined): string {
  if (sec === undefined) return 'Timelocked'
  if (sec === 0) return 'Immediate (localnet)'
  if (sec >= 3600) return `${Math.round(sec / 3600)} h`
  return `${Math.round(sec / 60)} min`
}

/** The timelocked change waiting out its delay: the demo admin's in demo mode, Config.pending on chain otherwise. */
function useScheduledChange() {
  const mode = usePrivateMode()
  const cfg = usePrivateConfig()
  const { data: live } = useApiConfig()
  const account = live?.deployed ? live.configAccount : undefined
  const onChain = useQuery({
    queryKey: ['scheduled-change', account],
    queryFn: () => readScheduledChange(config.rpcUrl, account ?? ''),
    enabled: mode === 'sdk' && !!account,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
  if (mode === 'mock') return { change: cfg?.scheduledChange ?? null, known: !!cfg, failed: false, account }
  return { change: onChain.data ?? null, known: onChain.isSuccess, failed: onChain.isError && onChain.data === undefined, account }
}

function ScheduledChangeRow({ timelock, minFee, maxFee }: { timelock: string; minFee: number; maxFee: number }) {
  const { change, known, failed, account } = useScheduledChange()
  return (
    <div className="mt-6 border-t border-line pt-4 text-body-sm" data-testid="scheduled-change">
      {change ? (
        <p className="text-text">
          <span className="font-medium text-warn">Scheduled change:</span> {describeChange(change, { minFee, maxFee }).join('; ')}, {whenChange(change)}.
          Until then the current values apply, and anyone can read the change on chain before it does.
        </p>
      ) : (
        <p className="text-muted">
          {known ? 'No change scheduled.' : failed ? (
            <>
              The RPC did not answer, so scheduled changes could not be read just now
              {account ? <> (they are in the Config account <Address value={account} copy={false} />)</> : null}.
            </>
          ) : 'Reading scheduled changes…'}{' '}
          A change to the fee bounds, the screening key or the
          attestation lifetime is published on chain and shown here {timelock === 'Immediate (localnet)' ? 'before it applies' : `${timelock} before it can apply`}.
        </p>
      )}
    </div>
  )
}

function Status() {
  const { data: live, isLoading } = useApiConfig()
  const cfg = usePrivateConfig()
  const mode = usePrivateMode()
  const health = useHealth()
  return (
    <RecordPanel title="System status">
      {isLoading || !cfg || !live ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label={`Veiled program on ${live.cluster}`}
            value={live.deployed ? <span className="text-yes">Deployed</span> : <span className="text-warn">Not deployed yet</span>}
            sub={<Address value={live.programId} copy={false} />}
          />
          <Stat
            label="Relayer"
            value={live.relayerEnabled ? <span className="text-yes">Running</span> : <span className="text-warn">Off</span>}
            sub={live.relayerFeeAccount ? <>fees to Treasury <Address value={live.relayerFeeAccount} copy={false} /></> : 'no fee account yet'}
          />
          <Stat
            label="Private actions"
            value={mode === 'sdk' ? <span className="text-yes">Live</span> : <span className="text-warn">Demo pool</span>}
            sub={mode === 'sdk' ? 'proofs go to the relayer' : 'real proofs, simulated pool'}
          />
          <Stat label="Deposits" value={cfg.depositsPaused ? <span className="text-warn">Paused</span> : <span className="text-yes">Open</span>} sub="Withdrawals are always open" />
          <Stat label="Pool total" value={formatUsdc(cfg.tvl, { compact: true })} sub={`cap ${formatUsdc(cfg.tvlCap, { compact: true })}`} />
          <Stat
            label="Per deposit / per wallet 24 h"
            value={`${formatUsdc(cfg.maxDeposit, { unit: false })} / ${formatUsdc(cfg.walletCap24h, { unit: false })}`}
            sub={`USDC; at least ${formatUsdc(cfg.minDeposit)} per deposit`}
          />
          <Stat
            label="Relayer fee"
            value={`${formatUsdc(cfg.minFee, { unit: false })} to ${formatUsdc(cfg.maxFee)}`}
            sub={`minimum to cap per action, paid to Treasury; covers ${formatSol(ACTION_RENT_LAMPORTS)} of nullifier rent`}
          />
          <Stat
            label="Private buy cap"
            value={`${((cfg.maxBuyBps ?? DEFAULT_MAX_BUY_BPS) / 100).toFixed(0)}%`}
            sub="of a market's liquidity per buy"
          />
          <Stat
            label="Fee and key changes"
            value={timelockLabel(cfg.configTimelockSec)}
            sub="public delay before they apply"
          />
          <Stat label="Active note tree" value={`#${cfg.activeTree ?? 0}`} sub="closed trees stay spendable" />
          <Stat label="RPC" value={health.data?.rpc ?? (health.isError ? 'unreachable' : '…')} />
          <Stat label="Indexer lag" value={health.data ? `${health.data.indexerLagSlots} slots` : '…'} />
          <Stat label="Last relay" value={health.data?.lastRelayAt ? relativeTime(health.data.lastRelayAt) : 'none yet'} />
        </dl>
      )}
      {cfg && live && <ScheduledChangeRow timelock={timelockLabel(cfg.configTimelockSec)} minFee={cfg.minFee} maxFee={cfg.maxFee} />}
    </RecordPanel>
  )
}

function DemoControls() {
  const { data: markets } = useMarkets()
  const cfg = usePrivateConfig()
  const qc = useQueryClient()
  // Real markets resolve on chain; only the demo data's markets can be resolved here.
  const awaiting = config.dataSource === 'mock' ? (markets ?? []).filter((m) => !m.resolved && m.endTs <= Date.now() / 1000) : []
  const chainState = useSyncExternalStore(mockChain.subscribe, mockChain.get)
  const apply = (fn: Parameters<typeof mockChain.update>[0]) => {
    mockChain.update(fn)
    void qc.invalidateQueries()
  }
  return (
    <RecordPanel title="Demo controls" tag={false}>
      <p className="mb-4 text-body-sm text-text">
        In demo mode you play the guardian, the admin multisig and the rest of the pool. These change only the simulated
        pool in this browser.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={cfg?.depositsPaused ? 'primary' : 'secondary'} onClick={() => apply((s) => { s.depositsPaused = !s.depositsPaused })}>
          {cfg?.depositsPaused ? 'Resume deposits' : 'Pause deposits (guardian)'}
        </Button>
        {awaiting.map((m) => (
          <span key={m.address} className="inline-flex flex-wrap items-center gap-2 rounded-ctl border border-line px-2 py-1">
            <span className="max-w-[16rem] truncate text-caption text-muted" title={m.name}>{m.name}</span>
            <Button size="sm" variant="ghost" className="text-yes" onClick={() => apply((s) => { s.resolutions[m.address] = 1 })}>Resolve YES</Button>
            <Button size="sm" variant="ghost" className="text-no" onClick={() => apply((s) => { s.resolutions[m.address] = 2 })}>Resolve NO</Button>
          </span>
        ))}
        <Button size="sm" variant="secondary" onClick={() => apply((s) => { s.activeTree += 1 })}>
          Roll over the note tree (now #{chainState.activeTree})
        </Button>
        <Button
          size="sm"
          variant={chainState.staleNext ? 'primary' : 'secondary'}
          onClick={() => apply((s) => { s.staleNext = !s.staleNext })}
          title="The next private action meets UnknownRoot once and is re-proved"
        >
          {chainState.staleNext ? 'Next proof will go stale' : 'Make the next proof go stale'}
        </Button>
        <Button
          size="sm"
          variant={chainState.pending ? 'primary' : 'secondary'}
          onClick={() =>
            apply((s) => {
              s.pending = s.pending ? null : { eta: Math.floor(Date.now() / 1000) + (cfg?.configTimelockSec ?? 600), maxFee: 500_000 }
            })
          }
          title="The admin proposes a lower relayer fee cap; it waits out the public delay"
        >
          {chainState.pending ? 'Drop the scheduled change (admin)' : 'Schedule a fee cap change (admin)'}
        </Button>
        <Button size="sm" variant="danger" onClick={() => { mockChain.reset(); void qc.invalidateQueries() }}>
          Reset demo pool
        </Button>
      </div>
    </RecordPanel>
  )
}

export default function Trust() {
  const mode = usePrivateMode()
  return (
    <Page>
      <PageHeader overline="What we promise and what we don't" title="Trust & Safety">
        Veiled hides which wallet holds which position. It does not hide that money entered or left, and it is not a way
        to move money between people.
      </PageHeader>
      <div className="space-y-6">
        <section aria-labelledby="model-h">
          <h2 id="model-h" className="mb-4 text-title text-ivory">Trust model</h2>
          <div className="overflow-x-auto rounded-panel border border-line">
            <table className="w-full min-w-[760px] text-left text-body-sm">
              <caption className="sr-only">Who sees what, who can do what, who cannot</caption>
              <thead className="bg-ink-1">
                <tr className="font-mono text-tag uppercase text-muted">
                  <th scope="col" className="px-4 py-3 font-semibold">Party</th>
                  <th scope="col" className="px-4 py-3 font-semibold">Sees</th>
                  <th scope="col" className="px-4 py-3 font-semibold">Can</th>
                  <th scope="col" className="px-4 py-3 font-semibold">Cannot</th>
                </tr>
              </thead>
              <tbody>
                {TRUST.map(([p, sees, can, cannot]) => (
                  <tr key={p} className="border-t border-line align-top">
                    <th scope="row" className="px-4 py-3 font-semibold text-ivory">{p}</th>
                    <td className="px-4 py-3 text-text">{sees}</td>
                    <td className="px-4 py-3 text-text">{can}</td>
                    <td className="px-4 py-3 text-ivory">{cannot}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section id="controls" aria-labelledby="controls-h" className="scroll-mt-24">
          <h2 id="controls-h" className="mb-4 text-title text-ivory">Compliance controls</h2>
          <ul className="grid gap-3 md:grid-cols-2">
            {CONTROLS.map(([id, name, rule]) => (
              <li key={id} className="panel flex gap-4 p-4">
                <span className="font-mono text-ledger text-lamp">{id}</span>
                <div>
                  <p className="text-heading text-ivory">{name}</p>
                  <p className="mt-1 text-body-sm text-text">{rule}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section id="review" aria-labelledby="review-h" className="scroll-mt-24">
          <h2 id="review-h" className="mb-2 text-title text-ivory">Security review fixes</h2>
          <p className="mb-4 max-w-3xl text-body-sm text-text">
            An internal review of the program on 2 December 2026 found one critical, one high, three medium and one low
            issue. It found no way to steal notes, double-spend or drain the pool, but the fee and market paths could move
            value between people. These rules answer every finding.
          </p>
          <ul className="grid gap-3 md:grid-cols-2" data-testid="review-fixes">
            {REVIEW_FIXES.map(([id, name, rule]) => (
              <li key={id} className="panel flex gap-4 p-4">
                <span className="font-mono text-ledger text-lamp">{id}</span>
                <div>
                  <p className="text-heading text-ivory">{name}</p>
                  <p className="mt-1 text-body-sm text-text">{rule}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <Ceremony />

        <RecordPanel title="Audit">
          <p className="text-body-sm text-text">
            <span className="font-semibold text-warn">Not audited.</span> The program, the spend circuit and the relayer
            have had an internal review (above) and tests only. An external audit is a condition for mainnet.
          </p>
        </RecordPanel>

        <section id="limits" aria-labelledby="limits-h" className="scroll-mt-24">
          <h2 id="limits-h" className="mb-4 text-title text-ivory">Known limits and residual risks</h2>
          <ul className="divide-y divide-line rounded-panel border border-line">
            {LIMITS.map(([k, v]) => (
              <li key={k} className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                <p className="font-semibold text-ivory">{k}</p>
                <p className="text-body-sm text-text">{v}</p>
              </li>
            ))}
            {mode === 'mock' && (
              <li className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                <p className="font-semibold text-warn">Demo mode (this build)</p>
                <p className="text-body-sm text-text">
                  The keys, notes, encryption and zero-knowledge proofs are real and run in your browser. The pool, relayer and
                  screening are simulated in this browser until the Veiled program is deployed and the relayer is on.
                  {config.dataSource !== 'mock' &&
                    ' Markets, prices and Radar holders are real; demo rows are tagged. Real markets tagged Demo are open for private trading in the demo pool only: the demo admin vetted their liquidity and expiry (at least 50 USDC, more than six hours to run).'}
                </p>
              </li>
            )}
          </ul>
        </section>

        <Status />
        {mode === 'mock' ? (
          <DemoControls />
        ) : (
          <Notice tone="info" title="Live mode">Controls belong to the guardian and the admin multisig on chain.</Notice>
        )}
      </div>
    </Page>
  )
}
