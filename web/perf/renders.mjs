// Render counts per part of the app, per user action, against a dev server
// (component names intact; React's development build times each render).
//
//   VITE_FIXTURES=1 bunx vite --port 5744 --strictPort   (in another shell)
//   node perf/renders.mjs [baseUrl]
//
// A stand-in for React DevTools' global hook sees every commit. A component
// counts as rendered in a commit when its fiber both is new since the previous
// commit and has React's PerformedWork flag (a fiber React didn't visit keeps
// an old flag; one it cloned to pass through has the flag cleared). Each render
// is charged to the first of these it sits inside: WindowHost ("windows", the
// open windows themselves), CommandPalette ("palette"), DesktopShell or
// MobileShell ("shell": menu bar, rail, tabs, phone chrome); anything else is
// "other" (providers, dialogs). `ms` is the renders' own time (selfBaseDuration),
// development build, unthrottled: compare runs, don't read it as real time.
//
// Deterministic apart from `ms`, so one run is enough.

import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:5744';
const CO = '/c/00000000-0000-4000-8000-00000000c0de';
const Q = 'fixtures=1&latency=0&keymap=browser';
const src = readFileSync(new URL('../src/alpha/version.ts', import.meta.url), 'utf8');
const ALPHA_KEY = /FIXTURE_ALPHA_KEY\s*=\s*'([^']+)'/.exec(src)[1];
const ALPHA = { version: Number(/ALPHA_NOTICE_VERSION\s*=\s*(\d+)/.exec(src)[1]), accepted_at: '2026-01-01T00:00:00Z' };

function hook() {
  const REGIONS = [
    ['WindowHost', 'windows'],
    ['CommandPalette', 'palette'],
    ['DesktopShell', 'shell'],
    ['MobileShell', 'shell'],
  ];
  const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]); // function, class, forwardRef, memo, simple memo
  let prev = new Set();
  const totals = {};
  const regionOf = (f) => {
    for (let p = f; p; p = p.return) {
      const t = p.type;
      const name = t && (t.displayName || t.name || (t.type && (t.type.displayName || t.type.name)));
      if (name) for (const [n, r] of REGIONS) if (name === n) return r;
    }
    return 'other';
  };
  const add = (r, ms, name) => {
    const t = (totals[r] ??= { renders: 0, ms: 0, by: {} });
    t.renders++;
    t.ms += ms;
    t.by[name] = (t.by[name] ?? 0) + 1;
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(renderer) {
      this.renderers.set(1, renderer);
      return 1;
    },
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
    onCommitFiberRoot(_id, root) {
      const seen = new Set();
      const stack = [root.current];
      while (stack.length) {
        const f = stack.pop();
        seen.add(f);
        if (COMPONENT_TAGS.has(f.tag) && !prev.has(f) && f.flags & 1) {
          const t = f.type;
          const name = (t && (t.displayName || t.name || (t.type && (t.type.displayName || t.type.name)))) || '?';
          add(regionOf(f), f.selfBaseDuration ?? 0, name);
        }
        if (f.sibling) stack.push(f.sibling);
        if (f.child) stack.push(f.child);
      }
      prev = seen;
    },
  };
  window.__renders = () => {
    const out = JSON.parse(JSON.stringify(totals));
    for (const k of Object.keys(totals)) delete totals[k];
    return out;
  };
}

const settle = (page) => page.waitForTimeout(600);
const navigate = (page, path) =>
  page.evaluate((p) => {
    history.pushState({}, '', p);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);

async function scenario(page, mobile) {
  const steps = [];
  const step = async (name, fn) => {
    await page.evaluate(() => window.__renders());
    await fn();
    await settle(page);
    steps.push([name, await page.evaluate(() => window.__renders())]);
  };
  await page.goto(`${base}/?${Q}`);
  await page.evaluate(({ k, v }) => localStorage.setItem(k, JSON.stringify(v)), { k: ALPHA_KEY, v: ALPHA });
  await step('load Home', async () => {
    await page.goto(`${base}${CO}/home?${Q}`);
    // Desktop Home lists balances as buttons; the phone's as a table.
    await page.waitForSelector('[data-window="home"] [data-testid="home-balances"] button, [data-window="home"] table tbody tr', { state: 'visible' });
  });
  await page.waitForTimeout(2500); // let idle prefetch finish so later steps don't count it
  await page.evaluate(() => window.__renders());
  await step('open Write Checks', async () => {
    await navigate(page, `${CO}/checks/new`);
    await page.waitForSelector('[data-testid="write-checks"]', { state: 'visible' });
  });
  await step('type 5 keys in Memo', async () => {
    const memo = page.getByTestId('write-checks').getByRole('textbox', { name: /^Memo/ }).first();
    await memo.click();
    await memo.pressSequentially('rent!', { delay: 60 });
  });
  await step('open Profit & Loss', async () => {
    await navigate(page, `${CO}/reports/ProfitAndLoss`);
    await page.waitForSelector('[data-testid="report-window"] [data-testid="report-grid"]', { state: 'visible' });
  });
  await step('open Customer Center', async () => {
    await navigate(page, `${CO}/customers`);
    await page.waitForSelector('[data-testid="center-customers"]', { state: 'visible' });
  });
  await step('switch back to Write Checks', async () => {
    await navigate(page, `${CO}/checks/new`);
    await page.waitForSelector('[data-testid="write-checks"]', { state: 'visible' });
  });
  if (!mobile) {
    await step('close Profit & Loss (tab ×)', async () => {
      await page.locator('[aria-label="Close Profit & Loss"]').click();
    });
  }
  return steps;
}

const browser = await chromium.launch();
for (const [label, opts] of [
  ['desktop 1366', { viewport: { width: 1366, height: 860 } }],
  ['phone 375', { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true }],
]) {
  const ctx = await browser.newContext(opts);
  await ctx.addInitScript(hook);
  const page = await ctx.newPage();
  const steps = await scenario(page, label.startsWith('phone'));
  console.log(`\n## ${label}`);
  console.log('| action | shell | palette | windows | other | shell+palette ms |');
  console.log('| --- | --- | --- | --- | --- | --- |');
  for (const [name, r] of steps) {
    const n = (k) => r[k]?.renders ?? 0;
    const ms = (r.shell?.ms ?? 0) + (r.palette?.ms ?? 0);
    console.log(`| ${name} | ${n('shell')} | ${n('palette')} | ${n('windows')} | ${n('other')} | ${ms.toFixed(1)} |`);
  }
  if (process.env.DETAIL) for (const [name, r] of steps) console.log(name, JSON.stringify(Object.fromEntries(process.env.DETAIL.split(',').map((k) => [k, r[k]?.by]))));
  await ctx.close();
}
await browser.close();
