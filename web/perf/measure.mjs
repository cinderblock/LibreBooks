// Load-time and window-open measurements against a production build.
//
//   bun run build && bun run preview -- --port 4740   (in another shell)
//   node perf/measure.mjs [baseUrl] [runs]
//
// Headless Chromium, CPU throttled 4x (CDP Emulation.setCPUThrottlingRate),
// fixture mode with no simulated latency. Each run is a fresh browser context
// (empty HTTP cache). Reports the median of the runs, in milliseconds:
//
// - home:        navigation start → Home's bank-account table has rows
// - fcp:         first contentful paint
// - checks:      Alt+Shift+W keydown → the Write Checks form is visible
// - pnl:         in-app navigation → the Profit & Loss grid is on screen
// - customers:   in-app navigation → the Customer Center's list has rows
// - checksWarm / pnlWarm / customersWarm: the same, after the page has sat idle 3 s (prefetch time)
// - typeMemo / typeAmount: median keystroke latency (Event Timing: keydown → next paint;
//   0 when every keystroke beat 16 ms) typing in Write Checks' Memo and line 1's Amount

import { chromium } from '@playwright/test';

const base = process.argv[2] ?? 'http://localhost:4740';
const runs = Number(process.argv[3] ?? 5);
const CO = '/c/00000000-0000-4000-8000-00000000c0de';
const Q = 'fixtures=1&latency=0&keymap=browser';
const alpha = { version: 1, accepted_at: '2026-01-01T00:00:00Z' };

/** In the page: time from `start()` until `selector` matches a visible element. */
async function timeUntil(page, selector, startScript) {
  return page.evaluate(
    ({ selector, startScript }) =>
      new Promise((resolve, reject) => {
        const visible = () => {
          const el = document.querySelector(selector);
          return el && el.getClientRects().length > 0;
        };
        const t0 = performance.now();
        const done = () => resolve(performance.now() - t0);
        const obs = new MutationObserver(() => {
          if (visible()) {
            obs.disconnect();
            done();
          }
        });
        obs.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
        setTimeout(() => {
          obs.disconnect();
          reject(new Error(`timed out waiting for ${selector}`));
        }, 30000);
        new Function(startScript)();
      }),
    { selector, startScript },
  );
}

const navigate = (path) => `history.pushState({}, '', ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent('popstate'));`;

async function oneRun(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  await ctx.addInitScript(() => {
    // When Home's bank table first has a visible row, relative to navigation start.
    const check = () => {
      if (window.__homeAt != null) return true;
      const el = document.querySelector('[data-window="home"] [data-testid="home-balances"] button');
      if (el && el.getClientRects().length > 0) {
        window.__homeAt = performance.now();
        return true;
      }
      return false;
    };
    const start = () => {
      const obs = new MutationObserver(() => check() && obs.disconnect());
      obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    };
    if (document.documentElement) start();
    else document.addEventListener('readystatechange', start, { once: true });
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  // Seed the alpha acceptance on the origin before the app reads it.
  await page.goto(`${base}/favicon.ico`).catch(() => {});
  await page.evaluate(({ alpha, key }) => localStorage.setItem(key, JSON.stringify(alpha)), { alpha, key: FIXTURE_ALPHA_KEY });

  const out = {};
  await page.goto(`${base}/?${Q}`, { waitUntil: 'commit' });
  await page.waitForSelector('[data-window="home"] [data-testid="home-balances"] button', { state: 'visible', timeout: 60000 });
  Object.assign(
    out,
    await page.evaluate(() => {
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? NaN;
      return { fcp };
    }),
  );
  out.home = await page.evaluate(() => window.__homeAt ?? NaN);

  // Write Checks from the keyboard, timed from the keydown event itself.
  await page.evaluate(() => {
    window.__keyAt = null;
    addEventListener('keydown', (e) => (window.__keyAt ??= e.timeStamp), { capture: true, once: true });
  });
  const checkShown = page.waitForSelector('[data-testid="write-checks"]', { state: 'visible' });
  await page.keyboard.press('Alt+Shift+W');
  await checkShown;
  out.checks = await page.evaluate(
    () =>
      new Promise((r) => {
        // The element is visible now; the next frame is when it paints.
        requestAnimationFrame(() => r(performance.now() - window.__keyAt));
      }),
  );

  out.pnl = await timeUntil(page, '[data-testid="report-window"] [data-testid="report-grid"]', navigate(`${CO}/reports/ProfitAndLoss`));
  out.customers = await timeUntil(page, '[data-testid="center-customers"] [role="grid"] [role="row"] [role="gridcell"]', navigate(`${CO}/customers`));
  await ctx.close();
  return out;
}

async function warmRun(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.goto(`${base}/favicon.ico`).catch(() => {});
  await page.evaluate(({ alpha, key }) => localStorage.setItem(key, JSON.stringify(alpha)), { alpha, key: FIXTURE_ALPHA_KEY });
  await page.goto(`${base}/?${Q}`);
  await page.waitForSelector('[data-window="home"] [data-testid="home-balances"] button', { state: 'visible', timeout: 60000 });
  await page.waitForTimeout(3000);
  const out = {};
  out.checksWarm = await timeUntil(page, '[data-testid="write-checks"]', navigate(`${CO}/checks/new`));
  // Typing: each keystroke's Event Timing duration (input → next paint), median of the keystrokes.
  for (const [key, field] of [['typeMemo', /^Memo/], ['typeAmount', /^Amount, line 1/]]) {
    const box = page.getByTestId('write-checks').getByRole('textbox', { name: field }).first();
    await box.click();
    await page.evaluate(() => {
      window.__ev = [];
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (e.name === 'keydown' || e.name === 'keypress') window.__ev.push(e.duration);
      }).observe({ type: 'event', durationThreshold: 16, buffered: false });
    });
    await box.pressSequentially('1234567890', { delay: 120 });
    await page.waitForTimeout(500);
    out[key] = await page.evaluate(() => {
      const s = [...window.__ev].sort((a, b) => a - b);
      return s.length ? s[Math.floor(s.length / 2)] : 0;
    });
  }
  out.pnlWarm = await timeUntil(page, '[data-testid="report-window"] [data-testid="report-grid"]', navigate(`${CO}/reports/ProfitAndLoss`));
  out.customersWarm = await timeUntil(page, '[data-testid="center-customers"] [role="grid"] [role="row"] [role="gridcell"]', navigate(`${CO}/customers`));
  await ctx.close();
  return out;
}

const FIXTURE_ALPHA_KEY = await (async () => {
  // Read the key from the source so the script follows it.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/alpha/version.ts', import.meta.url), 'utf8');
  const key = /FIXTURE_ALPHA_KEY\s*=\s*'([^']+)'/.exec(src)?.[1];
  const ver = /ALPHA_NOTICE_VERSION\s*=\s*(\d+)/.exec(src)?.[1];
  if (!key || !ver) throw new Error('could not read src/alpha/version.ts');
  alpha.version = Number(ver);
  return key;
})();

const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};

const browser = await chromium.launch({ headless: true });
const all = [];
for (let i = 0; i < runs; i++) {
  const r = { ...(await oneRun(browser)), ...(await warmRun(browser)) };
  all.push(r);
  console.error(`run ${i + 1}:`, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v)])));
}
await browser.close();
const keys = Object.keys(all[0]);
console.log(JSON.stringify(Object.fromEntries(keys.map((k) => [k, Math.round(median(all.map((r) => r[k])))])), null, 2));
