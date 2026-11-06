# UI polish: motion, visual cues, type, alignment

## Goal

A comprehensive pass over the web UI (`web/`, also what the Tauri desktop app
loads) so it feels modern: purposeful animation everywhere it helps, things
that appear and disappear from where they came from, clear hover / press /
focus feedback on everything clickable, polished font choices (sans-serif
only), and consistent button alignment. The user asked for a self-directed,
"boil the ocean" review; nothing specific was reported broken.

## Environment / context

- SPA: `web/` — Vite 8, React 19, Mantine 9.7, Tabler icons. Theme in
  `web/src/App.tsx`; global styles in `web/src/app.css`; CSS modules beside
  components (`shell/`, `forms/`, `inputs/`, `screens/`, `reports/`).
- Desktop settings page: `desktop/ui/` (plain HTML/CSS/JS, separate from the SPA).
- PDF export (`crates/lb-reports/src/export/pdf.rs`) is set in Helvetica: already sans.
- Dev: `cd web && bun run dev` → http://localhost:5740/?fixtures=1&latency=0.
- Checks: `bun run check` (tsc + unit tests), `bun run test:e2e` (Playwright,
  fixture mode, ~3 min, 2 workers).
- Screenshot survey script lives in the session scratchpad (not committed);
  it walks every window path on desktop (1366×860) and phone (375×740).
- Other threads had uncommitted edits at the start: `desktop/src-tauri/Cargo.toml`,
  `web/e2e/mobile.spec.ts`. Not ours; never stage them.

## Decisions already made (don't re-ask)

- Self-host Inter (variable, with optical sizing) as a bundled dependency so the
  desktop app and offline installs get it; until now `Inter` was named in the
  theme but never loaded, so most machines fell back to Segoe UI / system-ui.
- Keyboard speed beats flourish: nothing animates in a way that delays input.
  The command palette keeps its zero-duration open. Animations are short
  (≈120–220 ms) and use transform/opacity only.
- `prefers-reduced-motion: reduce` turns motion off globally.

## Plan / steps

1. Baseline screenshots of every screen, desktop + phone, light + dark. ← current
2. Foundation: motion tokens (durations, easings) as CSS variables; Inter
   self-hosted; heading/mono font stacks; reduced-motion guard; global
   transitions on interactive Mantine components.
3. Theme defaults for overlays: modals grow from the click point and shrink
   back to it; menus/popovers/comboboxes scale from their anchor side;
   tooltips fade; drawers slide with a proper easing; notifications slide.
4. Shell: window tabs animate in and collapse out; window content fades in on
   switch; rail / tab bar / search button hover + press feedback.
5. Every custom clickable (rows, cards, sheet items, home actions, drill-downs)
   gets hover + press + focus-visible cues.
6. Font + alignment review per screen from the screenshots; fix inconsistencies.
7. Desktop settings page (`desktop/ui`) gets the same treatment.
8. Verify: typecheck, unit tests, e2e; after screenshots; commit in logical steps.

## Findings / gotchas

- No animations exist today besides Mantine's built-in defaults; no
  `<Transition>` use at all; the palette deliberately has duration 0.

## Progress log

- [ ] 1 Baseline screenshots
- [ ] 2 Foundation
- [ ] 3 Overlays
- [ ] 4 Shell
- [ ] 5 Custom clickables
- [ ] 6 Per-screen font + alignment review
- [ ] 7 Desktop settings page
- [ ] 8 Verify + commit

## Open questions for the user

(none yet)

## Things not to do

- Don't animate the command palette open (typed keys must land in the box).
- Don't use View Transitions for window switching: they make the page
  non-interactive during the transition.
