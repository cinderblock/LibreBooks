# UI polish: motion, visual cues, type, alignment

## Goal

A comprehensive pass over the web UI (`web/`, also what the Tauri desktop app
loads) so it feels modern: purposeful animation everywhere it helps, things
that appear and disappear from where they came from, clear hover / press /
focus feedback on everything clickable, polished font choices (sans-serif
only), and consistent button alignment. The user asked for a self-directed,
"boil the ocean" review on 2026-11-06; nothing specific was reported broken.

## Environment / context

- SPA: `web/` — Vite 8, React 19, Mantine 9.7, Tabler icons. Theme in
  `web/src/theme/index.ts`; shared motion and cue CSS in
  `web/src/theme/motion.css`; the dialog-origin tracker in
  `web/src/theme/origin.ts`; CSS modules beside components.
- Desktop settings page: `desktop/ui/` (plain HTML/CSS/JS, separate from the SPA).
- PDF export (`crates/lb-reports/src/export/pdf.rs`) is set in Helvetica: already sans.
- Dev: `cd web && VITE_FIXTURES=1 bun run dev` → http://localhost:5740/?fixtures=1&latency=0.
- Checks: `bun run check` (tsc + 282 unit tests), `bun run test:e2e`
  (Playwright, 64 tests, ~3.5 min, 2 workers).
- Survey scripts (session scratchpad, not committed): full-screen screenshots
  of every window on desktop (1366×860) and phone (375×740), mid-animation
  frame sampling, and a "clipped text" finder that lists every element whose
  text overflows its box on each screen.
- Other threads had uncommitted edits throughout: `desktop/src-tauri/Cargo.toml`,
  `web/e2e/mobile.spec.ts`. Not ours; never staged.

## Decisions already made (don't re-ask)

- Inter is self-hosted (`@fontsource-variable/inter`, the optical-size axis,
  normal + italic) so the desktop app and offline installs get it. Before this
  the theme named `Inter` but never loaded it, so most machines showed Segoe UI.
  Headings use Inter at weight 650; monospace is the system UI mono stack.
- Keyboard speed beats flourish: nothing animates in a way that delays input.
  The command palette keeps its zero-duration open. Animations are short
  (120 / 180 / 240 ms tokens) and use transform/opacity.
- `prefers-reduced-motion: reduce`: Mantine transitions off (theme
  `respectReducedMotion`), keyframes end at once, only colours ease.
- Dialogs are centred by default and grow from the press (or focused control)
  that opened them, shrinking back there; dropdowns unfold from their anchor's
  side; bottom sheets slide up with a grab handle.
- Confirmations go through `confirmAction()` (`web/src/components/confirm.tsx`),
  never `window.confirm`.

## What was done

- Foundation (`2b35b31`): theme module, motion tokens, overlay defaults,
  eased hover/press/focus on every Mantine control, input focus halo.
- Shell (`2b35b31`): window tabs grow in and collapse in place (a ghost tab
  lingers for its collapse); the window coming forward fades or rises in, and
  on a phone pushes in from the right / comes back from the left on Back; the
  rail and phone tab bar mark the active section (accent bar, pill); the
  create button rotates into a close mark; the phone Save bar is sticky to its
  window, not fixed to the viewport.
- Cues (`9dd455b`): rows tint (lists, registers, QuickFill, drill-down report
  rows), cards and tiles lift, phone rows give on press, chevrons rotate,
  loading placeholders for Users and Banking, the "drawn from" badge and Home's
  "View all" are real buttons.
- Alignment (`9dd455b`, `00f54c9`): item Sale/Purchase panels, centre list
  widths, Home tile labels, phone Banking grid, enum labels shown as words,
  tax select widths, Item List Type column, phone badges and header title.
- Desktop settings page (`0565746`).
- Phone sheets (`00f54c9`): Mantine 9's `size="auto"` resolved to an undefined
  CSS variable, so the Create and More sheets filled the screen.
- Themed confirm dialogs (`6462b74`): ten `window.confirm` call sites.

## Findings / gotchas

- CSS modules scope `animation` names to the file: a module that uses
  `lb-fade-in` must define its own copy of the keyframes (shell.module.css does).
  Global keyframes in `motion.css` are only for global selectors.
- Never leave a transform animation filling `forwards` on a container: it
  makes the element a containing block for `position: fixed` descendants. Use
  `backwards` or no fill. This is also why the phone Save bar became sticky.
- Mantine `Menubar.Menu` passes explicit `transitionProps` to its Menu, which
  replaces the theme default; the shell passes `dropdown` to each one.
- Mantine Drawer `size="auto"` → `var(--drawer-size-auto)`, undefined in
  Mantine 9; `motion.css` defines it.
- Git Bash mangles `/home`-style arguments into Windows paths; run the
  survey scripts with `MSYS_NO_PATHCONV=1`.
- The dev server started with `run_in_background` dies at the 30-minute
  default; give it a long timeout.
- Phones fake a hover where they were last tapped: tooltips in the shell are
  disabled on `(hover: none)` so one doesn't stand over a sheet.

## Progress log

- [x] 1 Baseline screenshots (desktop + phone, light + dark)
- [x] 2 Foundation (fonts, tokens, reduced motion, control transitions)
- [x] 3 Overlays (dialogs from origin, dropdowns unfold, sheets, tooltips)
- [x] 4 Shell (tabs, window entry, rail, tab bar, create button)
- [x] 5 Custom clickables (rows, cards, tiles, badges, chevrons, checkboxes)
- [x] 6 Per-screen font + alignment review (screenshots + clipped-text script)
- [x] 7 Desktop settings page
- [x] 8 Verify (check + e2e green) and commit

## Open questions for the user

(none)

## Possible follow-ups (not started; not asked for)

- Long phone window titles ("Make General Journal Entries") still ellipsize;
  in fixture mode the FIXTURES badge takes extra room. Shorter phone titles per
  window kind would fix it.
- Report sections expand/collapse instantly (the grid is virtualized).

## Things not to do

- Don't animate the command palette open (typed keys must land in the box).
- Don't use View Transitions for window switching: they make the page
  non-interactive during the transition.
- Don't put `position: fixed` inside a window again; use sticky.
