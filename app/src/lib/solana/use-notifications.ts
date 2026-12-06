// The header bell's notifications as a React hook: the public lists read about every 30 s while the tab is visible
// (lib/solana/notifications-source.ts, the same requests for every visitor), the wallet's own positions from the
// unlocked vault (memory only), the claims Portfolio's rows found this session (lib/solana/portfolio-claims, memory
// only, no request of their own), the watchlist from this browser, worked out by lib/solana/notifications.ts. The read
// marks and first-seen times are kept per wallet in localStorage (lib/solana/notifications-store.ts).
//
// Browser notifications are opt-in (useUIStore systemNotifications, off by default): once on and permitted, each item
// this browser has not listed before shows as a system notification. While they are on, the lists are also read in a
// hidden tab, so a new item can reach the visitor while the site is open in the background.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUIStore } from '../store';
import { FEATURES } from './config';
import { deriveNotifications, sortNewestFirst, type AppNotification } from './notifications';
import { readNotificationSources, type NotificationSources } from './notifications-source';
import {
  BOOKMARKS_KEY, loadReadState, readWatchlist, saveReadState, storageKey, storedId, unreadOf, withRead, withSeen,
  type ReadState,
} from './notifications-store';
import { claimsFor, usePortfolioClaims } from './portfolio-claims';
import { useVault } from './vault';

/** How often the public lists are read again. */
export const POLL_MS = 30_000;
/** More new items than this at once show as one system notification instead of one each. */
const SYSTEM_BURST = 3;

export interface NotificationView extends AppNotification {
  /** The id as stored (hashed with the wallet's key). */
  storedId: string;
  /** Unix seconds shown: the item's own time, else when this browser first listed it. */
  at: number;
  read: boolean;
}

export type SystemPermission = NotificationPermission | 'unsupported';

export interface NotificationsState {
  items: NotificationView[];
  unread: number;
  /** Whether the private balance is unlocked (personal items are listed only then). */
  unlocked: boolean;
  hasWallet: boolean;
  /** The public lists have been read at least once. */
  loaded: boolean;
  /** Unix seconds of the last read. */
  now: number;
  markAllRead(): void;
  markRead(id: string): void;
  /** Reads the watchlist and the lists again now (the panel calls it when it opens). */
  refresh(): void;
  system: { permission: SystemPermission; enabled: boolean; setEnabled(on: boolean): Promise<void> };
}

type Sources = { [K in keyof NotificationSources]: NonNullable<NotificationSources[K]> };
const NONE: Sources = { venues: [], launches: [], opened: new Map(), rounds: [], pmamm: [] };

const nowSec = () => Math.floor(Date.now() / 1000);
const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
const systemPermission = (): SystemPermission =>
  typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';

/**
 * Shows new items as system notifications (one summary when there are many); a click opens the item. Each is tagged
 * with its stored (hashed) id: another open tab replaces it instead of showing it twice, and the tag names no market.
 */
function showSystem(items: (AppNotification & { storedId: string })[], open: (n: AppNotification | null) => void): void {
  if (systemPermission() !== 'granted' || !items.length) return;
  try {
    if (items.length > SYSTEM_BURST) {
      const n = new Notification('Veiled Markets', { body: `${items.length} new notifications. Open the bell to see them.`, tag: 'veiled:summary', icon: '/logo.png' });
      n.onclick = () => open(null);
      return;
    }
    for (const item of items) {
      const n = new Notification('Veiled Markets', { body: item.message, tag: `veiled:${item.storedId}`, icon: '/logo.png' });
      n.onclick = () => open(item);
    }
  } catch {
    // Some browsers (Android Chrome) show notifications from a service worker only: the bell still lists the items.
  }
}

/**
 * The notifications for the wallet connected now. `open` navigates to an app route (a system notification's click);
 * with no item it is the summary's click, which opens nothing in particular.
 */
export function useNotifications(open: (href: string | null) => void): NotificationsState {
  const vault = useVault();
  const unlocked = vault.status === 'ready' && !!vault.snapshot;
  const positions = unlocked ? vault.snapshot!.positions : null;
  const key = storageKey(vault.wallet);
  // Portfolio's claims for this wallet: empty until Portfolio is opened in this tab.
  const portfolio = usePortfolioClaims((s) => claimsFor(s, vault.wallet));
  const systemOn = useUIStore((s) => s.systemNotifications);
  const setSystemOn = useUIStore((s) => s.setSystemNotifications);
  const [permission, setPermission] = useState<SystemPermission>(systemPermission);
  const systemLive = systemOn && permission === 'granted';

  const [sources, setSources] = useState<Sources>(NONE);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(nowSec);
  const [watchlist, setWatchlist] = useState<string[]>(() => readWatchlist(storage()));
  const [state, setState] = useState<ReadState>(() => loadReadState(storage(), key));
  useEffect(() => setState(loadReadState(storage(), key)), [key]);

  const systemRef = useRef(systemLive);
  systemRef.current = systemLive;
  const openRef = useRef(open);
  openRef.current = open;
  const readRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let live = true;
    let seq = 0;
    let last = 0;
    const read = async () => {
      const mine = ++seq;
      last = Date.now();
      setWatchlist(readWatchlist(storage()));
      const s = await readNotificationSources({ unlocked });
      if (!live || mine !== seq) return;
      setSources((prev) => ({
        venues: s.venues ?? prev.venues,
        launches: s.launches ?? prev.launches,
        opened: s.opened ?? prev.opened,
        rounds: s.rounds ?? prev.rounds,
        pmamm: s.pmamm ?? prev.pmamm,
      }));
      setNow(nowSec());
      setLoaded(true);
    };
    readRef.current = () => void read();
    void read();
    const timer = setInterval(() => {
      if (!document.hidden || systemRef.current) void read();
    }, POLL_MS);
    const onVisible = () => {
      if (!document.hidden && Date.now() - last > POLL_MS / 2) void read();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === BOOKMARKS_KEY) setWatchlist(readWatchlist(storage()));
      // Another tab marked items read.
      if (e.key === key) setState(loadReadState(storage(), key));
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('storage', onStorage);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('storage', onStorage);
    };
  }, [unlocked, key]);

  const derived = useMemo(
    () => deriveNotifications({ now, positions, ...sources, watchlist, newLaunches: FEATURES.launches, portfolio }),
    [now, positions, sources, watchlist, portfolio],
  );
  const ids = useMemo(() => derived.map((n) => storedId(key, n.id)), [derived, key]);

  // Remember when each item was first listed; a new one goes to the system notifications when they are on.
  useEffect(() => {
    if (!ids.length) return;
    const store = storage();
    const latest = store?.getItem(key) ? loadReadState(store, key) : state;
    const { state: next, fresh } = withSeen(latest, ids, Date.now());
    if (fresh.length) saveReadState(store, key, next);
    setState(next);
    if (fresh.length && systemRef.current) {
      const isFresh = new Set(fresh);
      showSystem(
        derived.map((n, i) => ({ ...n, storedId: ids[i]! })).filter((n) => isFresh.has(n.storedId) && !next.read.has(n.storedId)),
        (n) => {
          window.focus();
          if (n) {
            const s = storage();
            saveReadState(s, key, withRead(loadReadState(s, key), [storedId(key, n.id)]));
            setState((x) => withRead(x, [storedId(key, n.id)]));
          }
          openRef.current(n?.href ?? null);
        },
      );
    }
    // `state` is read once here on purpose: the effect runs when the items change, not when they are marked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, key]);

  const items = useMemo<NotificationView[]>(
    () =>
      sortNewestFirst(
        derived.map((n, i) => {
          const sid = ids[i]!;
          const first = state.seen.get(sid);
          const at = Math.min(now, n.time ?? (first ? Math.floor(first / 1000) : now));
          return { ...n, storedId: sid, at, read: state.read.has(sid) };
        }),
        (n) => n.at,
      ),
    [derived, ids, state, now],
  );

  const mark = useCallback(
    (which: string[]) => {
      const store = storage();
      const base = store?.getItem(key) ? loadReadState(store, key) : state;
      const next = withRead(base, which);
      saveReadState(store, key, next);
      setState(next);
    },
    [key, state],
  );

  const setEnabled = useCallback(
    async (on: boolean) => {
      if (!on) {
        setSystemOn(false);
        return;
      }
      if (systemPermission() === 'unsupported') {
        setPermission('unsupported');
        return;
      }
      // The browser asks only now, when the visitor turns them on.
      let p = Notification.permission;
      if (p === 'default') {
        try {
          p = await Notification.requestPermission();
        } catch {
          p = Notification.permission;
        }
      }
      setPermission(p);
      setSystemOn(p === 'granted');
    },
    [setSystemOn],
  );

  return {
    items,
    unread: unreadOf(state, ids),
    unlocked,
    hasWallet: !!vault.wallet,
    loaded,
    now,
    markAllRead: () => mark(ids),
    markRead: (id: string) => {
      const i = derived.findIndex((n) => n.id === id);
      if (i >= 0) mark([ids[i]!]);
    },
    refresh: () => readRef.current(),
    system: { permission, enabled: systemLive, setEnabled },
  };
}
