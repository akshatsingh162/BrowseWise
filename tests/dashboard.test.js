// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserMock } from './helpers/browser-mock.js';
import { segmentedControl } from '../src/dashboard/components/segmented-control.js';
import { mountOverviewPage } from '../src/dashboard/pages/overview.js';
import { mountWebsitesPage } from '../src/dashboard/pages/websites.js';
import { ROUTES } from '../src/dashboard/router.js';
import { createShell } from '../src/dashboard/shell.js';
import { dayLong } from '../src/shared/labels.js';
import { DEFAULT_SETTINGS } from '../src/shared/storage/schema.js';
import { buildOverview, rankDomains, totalMs } from '../src/shared/stats.js';
import { addUsage } from '../src/shared/storage/usage-repo.js';
import { toLocalDateKey } from '../src/shared/time.js';
import { startDashboard } from '../src/dashboard/app.js';

const MIN = 60_000;
const NOW = new Date(2026, 10, 7, 12, 0, 0).getTime();

function day(domainMs, hourly = {}) {
  const hourlyMs = new Array(24).fill(0);
  for (const [hour, ms] of Object.entries(hourly)) hourlyMs[Number(hour)] = ms;
  return { date: '2026-11-07', hourlyMs, domainMs };
}

function overviewData(domainMs, { yesterday = day({}), average } = {}) {
  return {
    overview: buildOverview({ today: day(domainMs), yesterday, now: NOW }),
    average: average ?? { averageMs: 0, daysCounted: 0 },
  };
}

function websiteData(domainMs, { rangeId = 'today', dayCount = 1 } = {}) {
  const merged = day(domainMs);
  return {
    rangeId,
    ranked: rankDomains(merged),
    totalMs: totalMs(merged),
    dayCount,
    daysWithData: Object.keys(domainMs).length > 0 ? 1 : 0,
  };
}

let container;
const unsubscribe = vi.fn();
const liveDeps = () => ({
  requestLiveFlush: vi.fn(async () => true),
  subscribe: vi.fn(() => unsubscribe),
  now: () => NOW,
});

beforeEach(() => {
  vi.stubGlobal('chrome', { runtime: { getURL: (path) => `chrome-extension://abc/${path}` } });
  document.body.innerHTML = '<div id="root"></div>';
  container = document.getElementById('root');
  unsubscribe.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('shell', () => {
  it('renders every page in the navigation as a link to its route', () => {
    createShell(container);
    const links = [...container.querySelectorAll('nav[aria-label="Main"] a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(ROUTES.map((r) => `#${r.id}`));
    // The visible words come from the label; tooltips are decoration and hidden from assistive technology.
    expect(links.map((link) => link.querySelector('.dk-label').textContent)).toEqual(
      ROUTES.map((r) => r.label),
    );
    for (const link of links)
      expect(link.querySelector('.dk-tip').getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelectorAll('main')).toHaveLength(1);
  });

  it('has no sidebar: the navigation is a labelled floating dock', () => {
    createShell(container);
    const nav = container.querySelector('nav[aria-label="Main"]');
    expect(nav).not.toBeNull();
    expect(nav.classList.contains('dk')).toBe(true);
    expect(container.querySelector('.db-sidebar')).toBeNull();
    // Two labelled navigations: the dock (Main) and the two corner buttons (BrowseWise).
    const labels = [...container.querySelectorAll('nav')].map((n) => n.getAttribute('aria-label'));
    expect(labels).toEqual(['BrowseWise', 'Main']);
  });

  it('puts the navigation before the content, so keyboard users reach it first', () => {
    createShell(container);
    const dock = container.querySelector('.dk-wrap');
    const main = container.querySelector('main');
    expect(dock.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has a logo button to the Overview and a privacy button to Settings, both named', () => {
    createShell(container);
    const brand = container.querySelector('.dk-brand');
    const privacy = container.querySelector('.dk-privacy');
    expect(brand.getAttribute('href')).toBe('#overview');
    expect(brand.getAttribute('aria-label')).toBe('BrowseWise, go to Overview');
    expect(privacy.getAttribute('href')).toBe('#settings');
    expect(privacy.getAttribute('aria-label')).toBe(
      'Your data stays on this device. Open Settings.',
    );
    // The logo image is decoration: the link already has a name.
    expect(brand.querySelector('img').getAttribute('alt')).toBe('');
  });

  it('removes the dock when the shell is destroyed', () => {
    const shell = createShell(container);
    shell.destroy();
    expect(container.querySelector('.dk-wrap')).toBeNull();
  });

  it('passes the auto-hide setting to the dock', () => {
    const shell = createShell(container, { autoHide: false });
    expect(container.querySelector('.dk').dataset.autohide).toBe('false');
    shell.setAutoHide(true);
    expect(container.querySelector('.dk').dataset.autohide).toBe('true');
  });

  it('marks exactly the active page with aria-current', () => {
    const shell = createShell(container);
    shell.setActive('websites');
    shell.setActive('goals');

    const current = [...container.querySelectorAll('[aria-current="page"]')];
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute('href')).toBe('#goals');
  });
});

describe('segmentedControl', () => {
  it('reflects the selection with aria-pressed and reports changes', () => {
    const onChange = vi.fn();
    const control = segmentedControl({
      label: 'Time range',
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      value: 'a',
      onChange,
    });
    container.append(control);
    const [a, b] = control.querySelectorAll('button');

    expect(a.getAttribute('aria-pressed')).toBe('true');
    expect(b.getAttribute('aria-pressed')).toBe('false');

    b.click();
    expect(onChange).toHaveBeenCalledWith('b');
    expect(a.getAttribute('aria-pressed')).toBe('false');
    expect(b.getAttribute('aria-pressed')).toBe('true');
    expect(control.getAttribute('role')).toBe('group');
  });
});

describe('overview page', () => {
  async function mount(data) {
    const deps = { ...liveDeps(), loadOverviewData: vi.fn(async () => data) };
    const page = mountOverviewPage(container, deps);
    await vi.waitFor(() => expect(container.querySelector('.db-stats')).not.toBeNull());
    return { page, deps };
  }

  it('shows the four headline stats with correct values', async () => {
    const yesterday = day({}, { 9: 30 * MIN });
    const data = overviewData(
      { 'github.com': 90 * MIN, 'youtube.com': 30 * MIN },
      { yesterday, average: { averageMs: 150 * MIN, daysCounted: 3 } },
    );
    await mount(data);

    const stat = (label) => container.querySelector(`section[aria-label="${label}"]`);
    expect(stat('Screen time today').querySelector('.db-stat-value').textContent).toBe('2h 00m');
    expect(stat('Screen time today').textContent).toContain('+1h 30m vs yesterday');
    expect(stat('Websites visited').querySelector('.db-stat-value').textContent).toBe('2');
    expect(stat('Most used').textContent).toContain('github.com');
    expect(stat('Most used').textContent).toContain('1h 30m \u00b7 75% of today');
    expect(stat('Daily average').querySelector('.db-stat-value').textContent).toBe('2h 30m');
    expect(stat('Daily average').textContent).toContain('3 earlier days');
  });

  it('lists top websites and links to the full page', async () => {
    await mount(overviewData({ 'a.com': 3 * MIN, 'b.com': 2 * MIN }));
    const rows = [...container.querySelectorAll('.db-usage-row')];
    expect(rows.map((row) => row.querySelector('.db-site-name').textContent)).toEqual([
      'a.com',
      'b.com',
    ]);
    expect(container.querySelector('a[href="#websites"]')).not.toBeNull();
  });

  it('limits the list to eight and says how many are hidden', async () => {
    const domains = Object.fromEntries(
      Array.from({ length: 11 }, (_, i) => [`site${i}.com`, (20 - i) * MIN]),
    );
    await mount(overviewData(domains));
    expect(container.querySelectorAll('.db-usage-row')).toHaveLength(8);
    expect(container.querySelector('.db-more').textContent).toBe('+3 more on the Websites page');
  });

  it('shows sensible empty values when nothing is recorded', async () => {
    await mount(overviewData({}));
    expect(container.textContent).toContain('No browsing time yet today');
    expect(container.querySelector('section[aria-label="Most used"]').textContent).toContain(
      'Nothing recorded yet',
    );
    expect(container.querySelector('section[aria-label="Daily average"]').textContent).toContain(
      'No earlier days recorded yet',
    );
  });

  it('shows an error state when loading fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = {
      ...liveDeps(),
      loadOverviewData: vi.fn(async () => {
        throw new Error('storage down');
      }),
    };
    mountOverviewPage(container, deps);
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
  });

  it('unsubscribes from live updates when unmounted', async () => {
    const { page } = await mount(overviewData({ 'a.com': MIN }));
    page.unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });
});

describe('websites page', () => {
  const sample = { 'github.com': 60 * MIN, 'youtube.com': 30 * MIN, 'wikipedia.org': 10 * MIN };

  async function mount(loadWebsiteUsage) {
    const deps = { ...liveDeps(), loadWebsiteUsage };
    mountWebsitesPage(container, deps);
    await vi.waitFor(() => expect(container.querySelector('.db-results > *')).not.toBeNull());
    await vi.waitFor(() => expect(container.querySelector('.db-loading')).toBeNull());
    return deps;
  }

  const names = () =>
    [...container.querySelectorAll('.db-site-name')].map((node) => node.textContent);
  const type = (value) => {
    const input = container.querySelector('input[type="search"]');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('shows a ranked table with rank numbers, times, and shares', async () => {
    await mount(vi.fn(async () => websiteData(sample)));
    expect(names()).toEqual(['github.com', 'youtube.com', 'wikipedia.org']);
    expect([...container.querySelectorAll('.db-rank')].map((n) => n.textContent)).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(container.querySelector('.db-time').textContent).toBe('1h 00m');
    expect(container.querySelector('.db-pct').textContent).toBe('60%');
    expect(container.querySelector('.db-summary').textContent).toBe(
      '3 websites \u00b7 1h 40m total',
    );
  });

  it('filters by name while keeping the original rank numbers', async () => {
    await mount(vi.fn(async () => websiteData(sample)));
    type('WIKI');
    expect(names()).toEqual(['wikipedia.org']);
    expect(container.querySelector('.db-rank').textContent).toBe('3');
    expect(container.querySelector('.db-summary').textContent).toContain('1 of 3 websites');
  });

  it('shows a no-match state, and the search text can never inject HTML', async () => {
    await mount(vi.fn(async () => websiteData(sample)));
    type('<img src=x onerror=alert(1)>');
    expect(container.textContent).toContain('No websites match');
    expect(container.querySelectorAll('img[onerror]')).toHaveLength(0);

    type('');
    expect(names()).toHaveLength(3);
  });

  it('keeps the search box and its text when data refreshes', async () => {
    const deps = await mount(vi.fn(async () => websiteData(sample)));
    type('git');
    const input = container.querySelector('input[type="search"]');

    await vi.waitFor(() => expect(deps.subscribe).toHaveBeenCalled());
    deps.subscribe.mock.calls[0][0](); // simulate a live usage change
    await vi.waitFor(() => expect(deps.loadWebsiteUsage.mock.calls.length).toBeGreaterThan(2));

    expect(container.querySelector('input[type="search"]')).toBe(input);
    expect(input.value).toBe('git');
    expect(names()).toEqual(['github.com']);
  });

  it('loads the chosen time range and shows a multi-day summary', async () => {
    const load = vi.fn(async (rangeId) =>
      rangeId === '7d'
        ? websiteData(sample, { rangeId: '7d', dayCount: 7 })
        : websiteData({ 'a.com': MIN }),
    );
    await mount(load);

    const sevenDays = [...container.querySelectorAll('.bw-segmented-btn')].find(
      (button) => button.textContent === '7 days',
    );
    sevenDays.click();

    await vi.waitFor(() => expect(load).toHaveBeenCalledWith('7d', NOW));
    await vi.waitFor(() => expect(names()).toHaveLength(3));
    expect(container.querySelector('.db-summary').textContent).toContain('across 1 of 7 days');
    expect(sevenDays.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows a period-specific empty state', async () => {
    await mount(vi.fn(async () => websiteData({}, { rangeId: '30d', dayCount: 30 })));
    expect(container.textContent).toContain('No browsing time recorded');
    expect(container.textContent).toContain('in the last 30 days');
  });
});

describe('startDashboard (smoke test with the real wiring)', () => {
  let dashboard;
  let browserMock;
  let storageListeners;

  async function boot(hash, storedSettings = null) {
    const { chrome: mock } = createBrowserMock(storedSettings ? { settings: storedSettings } : {});
    const listeners = new Set();
    browserMock = mock;
    storageListeners = listeners;
    Object.assign(mock, {
      runtime: {
        getURL: (path) => `chrome-extension://abc/${path}`,
        getManifest: () => ({ version: '0.1.0' }),
        sendMessage: vi.fn(async () => ({ ok: true })),
      },
    });
    mock.storage.onChanged = {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    };
    vi.stubGlobal('chrome', mock);

    await addUsage('github.com', [{ dateKey: toLocalDateKey(Date.now()), hour: 9, ms: 5 * MIN }]);
    document.body.innerHTML = '<div id="app"></div>';
    window.location.hash = hash;
    dashboard = startDashboard(document.getElementById('app'));
  }

  afterEach(() => {
    dashboard?.stop();
    dashboard = undefined;
    window.location.hash = '';
  });

  it('shows the navigation dock, hiding while scrolling by default', async () => {
    await boot('#overview');
    await vi.waitFor(() => expect(document.querySelector('.dk').dataset.autohide).toBe('true'));
    expect(document.querySelectorAll('.dk-item')).toHaveLength(ROUTES.length);
    expect(document.querySelector('.dk-item[aria-current="page"]').getAttribute('href')).toBe(
      '#overview',
    );
  });

  it('keeps the dock visible when the user turned auto-hide off', async () => {
    await boot('#overview', { ...DEFAULT_SETTINGS, dockAutoHide: false });
    await vi.waitFor(() => expect(document.querySelector('.dk').dataset.autohide).toBe('false'));
  });

  it('follows the dock setting when it changes in another tab', async () => {
    await boot('#overview');
    await vi.waitFor(() => expect(document.querySelector('.dk').dataset.autohide).toBe('true'));

    // Another tab saves the setting; Chrome then tells this one that storage changed.
    await browserMock.storage.local.set({ settings: { ...DEFAULT_SETTINGS, dockAutoHide: false } });
    for (const listener of storageListeners) listener({ settings: {} }, 'local');

    await vi.waitFor(() => expect(document.querySelector('.dk').dataset.autohide).toBe('false'));
  });

  it('jumps to a page with its number key, and stops listening after the dashboard stops', async () => {
    await boot('#overview');
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(document.querySelector('h1').textContent).toBe('Websites'));

    dashboard.stop();
    window.location.hash = '#overview';
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true }),
    );
    expect(window.location.hash).toBe('#overview');
    dashboard = undefined;
  });

  it('removes the dock when the dashboard stops', async () => {
    await boot('#overview');
    dashboard.stop();
    expect(document.querySelector('.dk-wrap')).toBeNull();
    dashboard = undefined;
  });

  it('renders the page for the current hash and switches pages on navigation', async () => {
    await boot('#websites');

    expect(document.querySelector('h1').textContent).toBe('Websites');
    expect(document.title).toBe('Websites \u00b7 BrowseWise');
    expect(document.querySelector('[aria-current="page"]').getAttribute('href')).toBe('#websites');
    await vi.waitFor(() =>
      expect(document.querySelector('.db-site-name')?.textContent).toBe('github.com'),
    );

    window.location.hash = '#goals';
    await vi.waitFor(() => expect(document.querySelector('h1').textContent).toBe('Goals & limits'));
    expect(document.querySelector('[aria-current="page"]').getAttribute('href')).toBe('#goals');
    expect(document.querySelector('.db-toolbar')).toBeNull();
  });

  it('shows the history page with the recorded day', async () => {
    await boot('#history');
    expect(document.querySelector('h1').textContent).toBe('History');
    expect(document.querySelector('[aria-current="page"]').getAttribute('href')).toBe('#history');
    await vi.waitFor(() => expect(document.querySelectorAll('.db-history-row')).toHaveLength(1));
    expect(document.querySelector('.db-history-date').textContent).toBe('Today');
    expect(document.querySelector('.db-history-row a').getAttribute('href')).toBe(
      `#analytics?day=${toLocalDateKey(Date.now())}`,
    );
  });

  it('shows the settings page with the stored history summary', async () => {
    await boot('#settings');
    expect(document.querySelector('h1').textContent).toBe('Settings');
    await vi.waitFor(() => expect(document.querySelector('.db-facts')).not.toBeNull());
    expect(document.querySelector('.db-fact dd').textContent).toBe('1');
    expect(document.querySelector('#idle-seconds').value).toBe('60');
    expect(document.querySelector('.db-version').textContent).toBe('BrowseWise 0.1.0');
  });

  it('shows the focus page with the timer, the numbers and the badges', async () => {
    await boot('#focus');
    expect(document.querySelector('h1').textContent).toBe('Focus');
    expect(document.querySelector('[aria-current="page"]').getAttribute('href')).toBe('#focus');
    expect(document.querySelector('.fo-ring-time').textContent).toBe('25:00');
    await vi.waitFor(() => expect(document.querySelector('.fo-badges')).not.toBeNull());
    expect(document.querySelectorAll('.fo-badge')).toHaveLength(14);
    expect(document.querySelectorAll('.fo-week-day')).toHaveLength(7);
    expect(document.querySelector('.fo-controls button').textContent.trim()).toBe('Start focus');
  });

  it('shows the focus timer settings with the stored values', async () => {
    await boot('#settings');
    await vi.waitFor(() => expect(document.querySelector('.db-facts')).not.toBeNull());
    expect(document.querySelector('#focus-minutes').value).toBe('25');
    expect(document.querySelector('#long-break-every').value).toBe('4');
    expect(document.querySelector('#setting-achievements').getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('opens the analytics page on the day named in the address', async () => {
    await boot('#analytics?day=2026-11-01');
    expect(document.querySelector('h1').textContent).toBe('Analytics');
    expect(document.querySelector('.db-daynav-label').textContent).toBe(
      dayLong('2026-11-01', undefined),
    );
    await vi.waitFor(() => expect(document.querySelector('.db-loading')).toBeNull());
    expect(document.querySelector('.db-results').textContent).toContain(
      'No browsing time on this day',
    );
  });

  it('moves from the history page to a day in analytics through the link', async () => {
    await boot('#history');
    await vi.waitFor(() => expect(document.querySelector('.db-history-row a')).not.toBeNull());
    const today = toLocalDateKey(Date.now());

    window.location.hash = new URL(document.querySelector('.db-history-row a').href).hash;
    await vi.waitFor(() => expect(document.querySelector('h1').textContent).toBe('Analytics'));
    expect(document.querySelector('.db-daynav-label').textContent).toBe('Today');
    await vi.waitFor(() =>
      expect(document.querySelector('.db-stat-value')?.textContent).toBe('5m'),
    );
    expect(window.location.hash).toBe(`#analytics?day=${today}`);
  });

  it('falls back to the overview for an unknown hash', async () => {
    await boot('#not-a-page');
    expect(document.querySelector('h1').textContent).toBe('Overview');
    await vi.waitFor(() =>
      expect(document.querySelector('.db-stat-value')?.textContent).toBe('5m'),
    );
  });

  it('stop() ends routing', async () => {
    await boot('#overview');
    dashboard.stop();
    window.location.hash = '#settings';
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.querySelector('h1').textContent).toBe('Overview');
  });
});
