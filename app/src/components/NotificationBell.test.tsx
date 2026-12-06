// The header bell and its panel, as rendered: the unread badge (none, a count, 9+) and the bell's accessible name;
// the items newest first with their label, time, message and link, unread ones marked; "Mark all as read" off when
// all are read; the empty states (checking, nothing new, locked: unlocking adds personal items); the browser
// notifications switch (off, on, blocked, unsupported); and the privacy line.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { NotificationView } from '@/lib/solana/use-notifications';
import { badgeText, BellButton, NotificationPanel, systemHint, type PanelProps } from './NotificationBell';

const NOW = 1_796_520_000;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

const item = (o: Partial<NotificationView>): NotificationView => ({
  id: 'x', kind: 'position-claim', scope: 'personal', time: NOW - 60, message: 'You won on “Q”. Claim 12.00 USDC in Portfolio.', href: '/portfolio#claimable',
  storedId: 'h', at: NOW - 60, read: false, ...o,
});

const ITEMS = [
  item({ id: 'claim:venue:1:1', storedId: 'a', at: NOW - 60 }),
  item({ id: 'closing:21', kind: 'closing-soon', scope: 'public', message: '“Will SOL close above $60?” on your watchlist closes at 14:30.', href: '/market/21', storedId: 'b', at: NOW - 1_200, read: true }),
  item({ id: 'launch-new:31', kind: 'launch-new', scope: 'public', message: 'New launch collecting pledges: “Will ETH-USD close at or above $1,350?”.', href: '/launch/31', storedId: 'c', at: NOW - 7_200 }),
];

const panel = (o: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <NotificationPanel
        id="notifications-test"
        items={ITEMS}
        unread={2}
        unlocked
        hasWallet
        loaded
        now={NOW}
        onItem={() => undefined}
        onMarkAllRead={() => undefined}
        system={{ permission: 'default', enabled: false, onToggle: () => undefined }}
        {...o}
      />
    </MemoryRouter>,
  );

describe('BellButton', () => {
  const bell = (unread: number, open = false) =>
    renderToStaticMarkup(<BellButton unread={unread} open={open} controls="notifications-test" onClick={() => undefined} />);

  it('no badge with nothing unread; its name says so', () => {
    const html = bell(0);
    expect(html).not.toContain('data-testid="notification-badge"');
    expect(html).toContain('aria-label="Notifications"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('aria-controls');
  });

  it('a count badge, 9+ past nine; the name carries the count; open, it controls the panel', () => {
    expect(bell(3)).toContain('aria-label="Notifications, 3 unread"');
    expect(text(bell(3))).toBe('3');
    expect(text(bell(12))).toBe('9+');
    expect(bell(12)).toContain('aria-label="Notifications, 12 unread"');
    const open = bell(1, true);
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-controls="notifications-test"');
    expect(badgeText(9)).toBe('9');
    expect(badgeText(10)).toBe('9+');
  });
});

describe('NotificationPanel', () => {
  it('a dialog named by its title, items newest first, each a link with its label, time and message', () => {
    const html = panel();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-labelledby="notifications-test-title"');
    expect(html).toContain('id="notifications-test-title"');
    expect(html.match(/data-notification-item/g)).toHaveLength(3);
    const t = text(html);
    expect(t).toContain('Notifications 2 new Mark all as read');
    expect(t.indexOf('Claim ready')).toBeLessThan(t.indexOf('Closing soon'));
    expect(t.indexOf('Closing soon')).toBeLessThan(t.indexOf('New launch'));
    expect(t).toContain('Claim ready · 1 minute ago You won on “Q”. Claim 12.00 USDC in Portfolio.');
    expect(t).toContain('Closing soon · 20 minutes ago');
    expect(t).toContain('New launch · 2 hours ago');
    expect(html).toContain('href="/portfolio#claimable"');
    expect(html).toContain('href="/market/21"');
    expect(html).toContain('href="/launch/31"');
  });

  it('unread items are marked for sight and for screen readers; read ones are not', () => {
    const html = panel();
    expect(html.match(/data-read="false"/g)).toHaveLength(2);
    expect(html.match(/data-read="true"/g)).toHaveLength(1);
    expect(html.match(/Unread: /g)).toHaveLength(2);
  });

  it('"Mark all as read" is off once everything is read', () => {
    expect(panel({ unread: 2 })).not.toMatch(/<button[^>]*disabled=""[^>]*>Mark all as read/);
    const html = panel({ unread: 0, items: ITEMS.map((n) => ({ ...n, read: true })) });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Mark all as read/);
    expect(text(html)).not.toContain('new Mark all');
  });

  it('empty and unlocked: what will appear here', () => {
    const t = text(panel({ items: [], unread: 0 }));
    expect(t).toContain('Nothing new');
    expect(t).toContain('Claims and refunds you can make, news on launches you pledged on, and markets you hold or watch that close within the hour appear here.');
    expect(t).not.toContain('Unlock in Portfolio');
  });

  it('locked: the watchlist and launches, and that unlocking the private balance adds personal items', () => {
    const html = panel({ items: [], unread: 0, unlocked: false });
    const t = text(html);
    expect(t).toContain('Markets on your watchlist that close within the hour or resolve, and new launches collecting pledges, appear here.');
    expect(t).toContain('Unlocking your private balance adds your own positions: claims, refunds and launch pledges. Unlock in Portfolio');
    expect(html).toContain('href="/portfolio#private-balance"');
    // With items listed, the unlock note stays.
    expect(text(panel({ unlocked: false }))).toContain('Unlocking your private balance adds your own positions');
    // No wallet at all.
    expect(text(panel({ items: [], unread: 0, unlocked: false, hasWallet: false }))).toContain('Connect a wallet and unlock your private balance');
  });

  it('before the first read: checking', () => {
    expect(text(panel({ items: [], unread: 0, loaded: false }))).toContain('Checking for updates…');
  });

  it('the privacy line', () => {
    expect(text(panel())).toContain('Notifications are worked out in this browser from your own notes and public market data. Nothing you hold is sent to a server.');
  });

  it('the browser notifications switch: off by default, on, blocked, unsupported', () => {
    const off = panel();
    expect(off).toMatch(/role="switch" aria-checked="false"/);
    expect(off).not.toMatch(/role="switch"[^>]*disabled=""/);
    expect(text(off)).toContain('Browser notifications Off. Turn on to get a system notification for each new item while this site is open.');
    const on = panel({ system: { permission: 'granted', enabled: true, onToggle: () => undefined } });
    expect(on).toMatch(/role="switch" aria-checked="true"/);
    expect(text(on)).toContain('On: each new item also shows as a system notification while this site is open.');
    const denied = panel({ system: { permission: 'denied', enabled: false, onToggle: () => undefined } });
    expect(denied).toMatch(/role="switch" aria-checked="false"[^>]*disabled=""/);
    expect(text(denied)).toContain("Blocked in this browser. Allow notifications for this site in its settings to turn them on.");
    expect(panel({ system: { permission: 'unsupported', enabled: false, onToggle: () => undefined } })).toMatch(/role="switch"[^>]*disabled=""/);
    expect(systemHint('unsupported', false)).toBe('This browser does not show notifications from websites.');
  });

  it('copy: sentence case, no exclamation marks', () => {
    const t = text(panel()) + text(panel({ items: [], unread: 0, unlocked: false }));
    expect(t).not.toContain('!');
  });
});
