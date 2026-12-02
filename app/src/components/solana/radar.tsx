// Who holds what, from chain, by market. One row is different: the Veiled pool.
//
// NEAR-origin: web/src/components/radar.tsx, re-skinned in this app's design system.
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMarket } from '@/lib/solana/market-hooks';
import { usePrivateConfig } from '@/lib/solana/mode';
import type { Market, RadarHolder, RadarMarket } from '@/lib/solana/types';
import { cn } from '@/lib/solana/cn';
import { formatShares, formatUsdc, relativeTime, shortAddress } from '@/lib/solana/format';
import { Address } from './Address';
import { Button, DemoTag, Skeleton, Veil } from './primitives';

const LABEL: Record<NonNullable<RadarHolder['label']>, string> = {
  'veiled-pool': 'Veiled pool',
  creator: 'Market creator',
  dao: 'pm-AMM DAO',
  amm: 'AMM',
};

export function HoldersTable({ data, market, limit, compact, caption }: { data: RadarMarket; market: Market; limit?: number; compact?: boolean; caption?: string }) {
  const [findOpen, setFindOpen] = useState(false);
  const rows = limit ? data.holders.slice(0, limit) : [...data.holders];
  // Keep the Veiled row visible even when the list is cut.
  const veiled = data.holders.find((h) => h.label === 'veiled-pool');
  if (limit && veiled && !rows.includes(veiled)) rows.push(veiled);
  const value = (h: RadarHolder) => h.yes * market.price + h.no * (1 - market.price);

  return (
    <div className="-mx-5 overflow-x-auto px-5" key={data.readAt}>
      <table className={cn('w-full border-collapse text-left', compact ? 'min-w-[340px]' : 'min-w-[560px]')}>
        <caption className="sr-only">{caption ?? `Holders of ${market.name}, read from chain`}</caption>
        <thead>
          <tr className="border-b border-white/10 font-mono text-xs uppercase tracking-wider text-surface-400">
            <th scope="col" className="py-2 pr-3 font-semibold">Owner</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">YES</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">NO</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Value</th>
            {!compact && <th scope="col" className="py-2 text-right font-semibold">Last move</th>}
          </tr>
        </thead>
        <tbody className="font-mono text-xs tabular-nums">
          {rows.map((h) =>
            h.label === 'veiled-pool' ? (
              <tr key={h.owner} className="border-b border-brand-400/15 bg-brand-400/[0.035]">
                <th scope="row" className="py-2.5 pr-3 font-normal">
                  <div className="flex flex-wrap items-center gap-2">
                    <Veil label="Veiled pool" />
                    <span className="text-xs text-surface-400">owners: not on chain</span>
                    {h.simulated && <DemoTag />}
                  </div>
                </th>
                <td className="py-2.5 pr-3 text-right text-white">{formatShares(h.yes)}</td>
                <td className="py-2.5 pr-3 text-right text-white">{formatShares(h.no)}</td>
                <td className="py-2.5 pr-3 text-right text-white">{formatUsdc(value(h), { unit: false })}</td>
                {!compact && (
                  <td className="py-2.5 text-right">
                    <Button variant="ghost" size="sm" className="text-brand-300" onClick={() => setFindOpen((o) => !o)} aria-expanded={findOpen}>
                      <Search aria-hidden className="h-3.5 w-3.5" /> Find the wallet
                    </Button>
                  </td>
                )}
              </tr>
            ) : (
              <tr key={h.owner} className="border-b border-white/5 hover:bg-sky-400/[0.03]">
                <th scope="row" className="py-2.5 pr-3 font-normal text-white">
                  <span className="flex items-center gap-2">
                    {compact ? (
                      <span title={h.owner}>{shortAddress(h.owner, 6, 6)}</span>
                    ) : (
                      <Link to={`/radar?wallet=${h.owner}`} className="text-white hover:text-sky-300" title={`Open the dossier of ${h.owner}`}>
                        <span className="sr-only">{h.owner}</span>
                        <span aria-hidden>{shortAddress(h.owner, 6, 6)}</span>
                      </Link>
                    )}
                    {h.label && <span className="rounded-sm border border-white/15 px-1 py-0.5 text-[11px] uppercase text-surface-400">{LABEL[h.label]}</span>}
                  </span>
                </th>
                <td className={cn('py-2.5 pr-3 text-right', h.yes ? 'text-yes-400' : 'text-surface-500')}>{h.yes ? formatShares(h.yes) : '0'}</td>
                <td className={cn('py-2.5 pr-3 text-right', h.no ? 'text-no-400' : 'text-surface-500')}>{h.no ? formatShares(h.no) : '0'}</td>
                <td className="py-2.5 pr-3 text-right text-white">{formatUsdc(value(h), { unit: false })}</td>
                {!compact && <td className="py-2.5 text-right text-surface-400">{h.lastActive ? relativeTime(h.lastActive) : 'n/a'}</td>}
              </tr>
            ),
          )}
        </tbody>
      </table>
      {findOpen && veiled && <FindTheWallet market={market} onClose={() => setFindOpen(false)} />}
    </div>
  );
}

/** Tries to name the owner of the Veiled position, and returns the only answer the chain has. */
export function FindTheWallet({ market, onClose }: { market: Market; onClose: () => void }) {
  const { data: detail } = useMarket(market.address);
  const cfg = usePrivateConfig();
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setPhase(3);
      return;
    }
    const ts = [setTimeout(() => setPhase(1), 450), setTimeout(() => setPhase(2), 1000), setTimeout(() => setPhase(3), 1600)];
    return () => ts.forEach(clearTimeout);
  }, []);
  const veiledTrades = detail?.trades.filter((t) => t.veiled) ?? [];
  const signers = [...new Set(veiledTrades.map((t) => t.signer))];
  const relayer = cfg?.relayer ?? signers[0];

  return (
    <div role="region" aria-label="Find the wallet behind the Veiled pool" aria-live="polite" className="my-4 rounded-xl border border-brand-400/25 bg-surface-950/60 p-4">
      <ol className="space-y-2 text-sm">
        <li className="text-surface-200">
          1. Token accounts holding these shares: owned by the Veiled program&apos;s authority {cfg?.authority && <Address value={cfg.authority} copy={false} />}, a program address with no private key.
        </li>
        {phase >= 1 && <li className="text-surface-200">2. Trades that moved shares into it: {veiledTrades.length} in this market&apos;s recent activity.</li>}
        {phase >= 2 && (
          <li className="text-surface-200">
            3. Who signed them: {signers.length === 0 ? 'none in the recent window' : <>{signers.length === 1 ? 'one key, every time' : `${signers.length} keys`}: {relayer && <Address value={relayer} label="Relayer" copy={false} />}</>}
          </li>
        )}
      </ol>
      {phase >= 3 && (
        <p className="mt-4 border-t border-white/10 pt-3 text-base text-white">
          The signer was the relayer. <span className="text-brand-300">No wallet on chain is linked to this position.</span>{' '}
          <span className="text-surface-400">Its owners hold their notes privately and can disclose them if they choose.</span>
        </p>
      )}
      <div className="mt-3 flex justify-end">
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

export function HoldersSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div aria-busy aria-label="Reading holders from chain" className="space-y-3 py-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="ml-auto h-4 w-16" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}
