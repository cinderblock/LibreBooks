# Web performance: load fast, respond fast

## Goal

Make the SPA (`web/`) load and respond quickly: a small first download, Home
on screen sooner, and windows (forms, reports, centres) opening and reacting
without visible lag. Performance only — no restyling. A parallel thread is
doing a visual redesign in the main checkout, so this work stays out of CSS
files and visual markup to keep merges easy.

## Environment / context

- Worktree `C:\Users\camer\.t3\worktrees\LibreBooks\t3-23a93c3b`, branch
  `t3/web-performance-code-splitting` (off `master` at `3e69c4c`).
- SPA: Vite 8 (rolldown), React 19, Mantine 9.7, Tabler icons, TanStack Query,
  Bun. Fixture mode: `/?fixtures=1&latency=0` (no server needed).
- Measurement script (committed): `web/perf/measure.mjs`. Run a production
  preview on a spare port (`bunx vite preview --port 4740 --strictPort`, after
  `bun run build`), then `node perf/measure.mjs http://localhost:4740 9`.
  Headless Chromium, CPU throttled 4x via CDP, a fresh context (empty cache)
  per run, medians reported.
- Profiling helpers (session scratchpad, not committed): an unminified build
  (`vite build --minify false`) keeps `//#region src/...` markers, so a CDP CPU
  profile can be attributed per source module; a `react-dom/profiling` build
  with `<Profiler>` around the shell and each window counts renders per window.
- Machine is shared (~40% CPU load from other work during measurement), so
  numbers are noisy: compare medians of several runs, not single runs. The
  trustworthy comparison is **interleaved**: serve the old build on another
  port (`bunx vite preview --outDir <old dist> --port 4741`) and alternate
  `measure.mjs` rounds between the two (results below).
- E2E on a spare port: an untracked copy of `playwright.config.ts` with
  `port = 5741`, `command: 'bunx vite --port 5741 --strictPort'` and
  `reuseExistingServer: false`, run through `srmctl run --slots 2 --low`.

## Decisions already made (don't re-ask)

- No CSS or visual-markup changes (redesign thread owns those).
- E2E runs against a dev server on a port other than 5740 (the other checkout
  may own 5740 and Playwright's `reuseExistingServer` would hit it).

## Baseline (2026-11-09 11:05 AM PST (19:05Z), commit `3e69c4c`)

Bundle (`bun run build`):

| file | raw | gzip -9 |
| --- | --- | --- |
| `index-*.js` (everything) | 1,444.9 KB | 416.5 KB |
| `client-*.js` (fixtures only) | 170.3 KB | 49.2 KB |
| `index-*.css` | 322.5 KB | 46.5 KB |

Timings, ms, 4x CPU throttle, median of 5 (two batches; noisy):

| measure | batch 1 | batch 2 |
| --- | --- | --- |
| FCP | 3944 | 2952 |
| Home rows visible | 4491 | 3350 |
| Write Checks (Alt+Shift+W → visible) | 2143 | 1813 |
| Profit & Loss (navigate → grid) | 2078 | 1667 |
| Customer Center (navigate → rows) | 1900 | 1308 |
| Write Checks after 3 s idle | 1502 | 999 |
| P&L after 3 s idle | 2632 | 1683 |
| Customers after 3 s idle | 1937 | 1631 |

## After (2026-11-09 1:40 PM PST (21:40Z), branch head)

Bundle: Home and the shell load first; every other window is its own chunk,
fetched in idle time after first render.

| | before | after |
| --- | --- | --- |
| Main app chunk (`index-*.js`) | 1,444.9 KB / 416.5 KB gz | 155.8 KB / 47.8 KB gz |
| First download, JS+CSS (static-import closure of the entry) | 1,767 KB / 463 KB gz | 1,262 KB / 337 KB gz |
| of which vendor: react+router / mantine / tanstack / icons | (in main) | 308 / 356 / 67 / 18 KB |
| Everything, JS+CSS | 1,937 KB / 512 KB gz | 1,921 KB / 539 KB gz |

Timings, ms, 4x CPU, **interleaved** old (`3e69c4c`) vs new build, median of
12 runs each (quieter machine than the baseline table above, so absolute
numbers are lower there):

| measure | before | after |
| --- | --- | --- |
| FCP | 1704 | 1548 |
| Home rows visible | 1855 | 1750 |
| Write Checks, right after Home (Alt+Shift+W → visible) | 927 | 982 |
| Profit & Loss, right after | 1072 | 969 |
| Customer Center, right after | 923 | 445 |
| Write Checks after 3 s idle | 697 | 656 |
| P&L after 3 s idle | 1084 | 1017 |
| Customers after 3 s idle | 862 | 392 |
| Keystroke in Write Checks' Memo (Event Timing) | 80 | 64 |
| Keystroke in a line's Amount | 16 | 24 (8 ms rounding; same) |

Render counts per action (deterministic, from the fiber-walk hook):

| action | before | after |
| --- | --- | --- |
| Home load | 2662 | 1812 |
| Open Write Checks | 2810 | 1799 |
| Open P&L (Home + check open) | 4773 | 2792 |
| Open Customer Center (3 others open) | 5090 | 1548 |
| 5 keystrokes in Memo | 3010 | 1320 |

Prefetch on vs off (interleaved, 9 runs each): Customers 661 → 465, warm
Write Checks 902 → 684, Home 1746 → 1825 (within noise). Kept on.

## Findings

- **Opening a window is CPU-bound rendering, not network.** Everything is in
  one chunk already, yet opening Write Checks takes ~1–2 s at 4x. A trace shows
  one ~875 ms (throttled) React render task; style recalc (48 ms) and layout
  (77 ms) are small. Time is in react-dom and Mantine internals (Box,
  filter-props, extractStyleProps, useProps, useStyles), not our components'
  own code. The Write Checks window is only ~290 DOM elements.
- **Hidden windows re-render whenever any window opens or changes.** React
  Profiler (unthrottled): opening P&L re-rendered the hidden Write Checks form
  12 times (~47 ms) and Home 3 times; opening the Customer Center re-rendered
  both of those plus the hidden P&L. Cause: `WindowHost` builds every window's
  element afresh on each window-state change, and every `useWindows()` /
  `useOpenWindow()` consumer (Home's tiles, the forms' `useTxnForm`) subscribes
  to the whole window state.
- Typing in Write Checks' Memo costs ~6 ms per keystroke (unthrottled; the
  whole form re-renders), vs ~0.5 ms in a line's Amount.
- In the CPU profile, `(program)` is large under CDP CPU throttling: the
  throttler's pauses are attributed there. Read relative shares, not totals.
- **Every shortcut registration woke every key hint.** `useShortcut`
  registers on mount; the registry notified all `useComboHint` consumers
  (menu items, Home tiles, form buttons) on each register/unregister, dozens
  per window open. Hints depend only on the keymap → separate keymap
  subscription (`72ae795`).
- Render counting: a fake `__REACT_DEVTOOLS_GLOBAL_HOOK__` (init script) that
  walks each committed fiber tree. Gotcha: fibers React didn't visit keep their
  old `PerformedWork` flag, so count only fibers that are new objects since the
  previous commit, or the counts are wildly inflated.
- **Form header keystrokes re-rendered the whole form** (~480 components per
  Memo keystroke: both line grids, seven closed dialogs) because handlers are
  inline arrows. `withStableHandlers` (src/lib/stableHandlers.tsx) + memo
  (`8d97d5a`). An early non-interleaved reading (328 → 120 ms) was inflated by
  machine load; interleaved it is 80 → 64 ms, ~480 → ~260 renders/keystroke.
- **Hand-off drafts were taken in a state initializer**; with lazy windows a
  new window's first render can be discarded (StrictMode / Suspense retry),
  and the kept render found the token used: "Create Sales Order" from an
  estimate opened blank (6 order e2e tests failed). Now peek during render,
  drop after mount (`357fd18`).
- Vendor grouping: without a `mantine` group the first download is only ~3%
  smaller (the shell itself uses most of Mantine), so the group stays.
- **Write Checks' open cost is mostly first-run warm-up and Mantine.** Opening
  it again in the same page is ~2x faster than the first time (≈1000 → ≈500
  ms at 4x): the first open compiles the form's code paths. The remaining
  steady cost is Mantine's per-component overhead (Box / useProps / useStyles)
  over ~290 elements. Not pursued (see open items).
- **Shell re-renders on every window change** (menu bar with 9 Mantine Menus,
  command palette, tabs): ~15 ms unthrottled per window open. `ShellInner` /
  `TopMenu` subscribe to the window list. Not pursued: restructuring
  DesktopShell would collide with the redesign thread.
- **Register (stress, 100k lines):** virtualised already; scrolling and arrow
  keys are quiet; typing in the entry row is ~40–56 ms/keystroke at 4x (the
  entry row's ~19 components only). Left alone.
- **Reports:** virtualised already; opening P&L's remaining cost is the
  window's own first render. Left alone.
- **Layout: the web font forced a second full layout.** Inter was fetched only
  once text was first laid out, then everything was laid out again when it
  arrived. Preloading the Latin face from `index.html` (`d427a56`): Home-load
  layout 487 → 290 ms at 4x.
- **CSS (goal 4): not done, on purpose.** All of Mantine's CSS is 242 KB
  (35 KB gz) of the 304 KB. Importing only the components we use (≈50, plus
  their dependencies: Input, Combobox, Popover, ScrollArea, ModalBase…) would
  be ≈162 KB unminified of 295 KB: about −16 KB gz on a 337 KB gz first
  download (~5%), and CSS parse is only ~13 ms / style recalc ~70 ms at 4x on
  Home load. The cost: any component someone adds later (the redesign thread
  is adding them now) renders unstyled with no error. Revisit after the
  redesign lands, ideally with a test that checks every `@mantine/core`
  import has its stylesheet.
- E2E flakes seen under load (pass alone, 3/3): "a sales order line is closed
  with Clsd" (45 s timeout at ~31 s alone) and "write a check entirely from the
  keyboard" (first test on a cold dev server).

## Plan / steps

1. [x] Baseline measurements (above).
2. [x] Stop hidden windows re-rendering (`72ae795`).
3. [x] Form header keystrokes: memoised LineGrid and dialogs (`ca53002`).
4. [x] Code-split window kinds, vendor chunks, idle prefetch (`3f9687f`; hand-off fix `ac3d4d3`).
5. [x] Window-open cost, RegisterGrid, reports: investigated; font preload (`d427a56`); rest left (see findings).
6. [x] CSS: per-component Mantine styles — decided against for now (see findings).
7. [x] Final after-numbers (interleaved); README needs no change.

## Progress log

- [x] Baseline bundle sizes and timings
- [x] Measurement script `web/perf/measure.mjs` (adds keystroke latency: Event Timing)
- [x] Hidden windows quiet; key hints follow keymap only
- [x] Memoised LineGrid / form dialogs
- [x] Lazy windows + prefetch + vendor chunks; hand-off fix
- [x] Window-open cost, RegisterGrid, reports (font preload; Bank Feeds key warning `037b03c`)
- [x] CSS decision (skip for now)
- [x] Final numbers

## Open items (found, not fixed)

1. First open of a form is ~2x a later open (code warm-up) — could warm the
   form code in idle time by rendering it offscreen; probably not worth it.
2. Shell (menu bar, palette, tabs) re-renders on every window change; split
   the Window menu (the only part that needs the window list) from the static
   menus once the redesign of DesktopShell settles.
3. Hidden Items tab in purchase forms is fully rendered (`Tabs keepMounted`);
   mount it on first visit to cut part of a form's first render.
4. A chunk that fails to load (e.g. a server update replaced the files while a
   tab was open) shows the window's error box ("Failed to fetch dynamically
   imported module"); closing and reopening retries. A friendlier "reload to
   update" message would help.
5. Per-component Mantine CSS (above).

## Things not to do

- Don't touch CSS files or visual markup.
- Don't run e2e against port 5740.
- Don't take a hand-off draft (or do any other one-shot side effect) in a
  render or state initializer: a lazily loaded window may render more than
  once before React keeps it.
- Don't compare timings from runs taken at different times: interleave.
