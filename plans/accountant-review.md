# The accountant's first look (cad-3, v0.1.0-alpha.1)

## Goal

Show the TWILL books in LibreBooks to the accountant and act on what they find.
QuickBooks stays the system of record; LibreBooks reads it.

## Environment

- cad-3 runs the desktop app v0.1.0-alpha.1 (NSIS install, per user, self-updates
  from releases). Books in `%LOCALAPPDATA%\LibreBooks-dogfood\books`, company
  `01a19461-…`. Last import before the review: 2026-11-03 1:11 AM PST.
- Sync: Company → Administration → Import from QuickBooks → Sync tab → *Sync and
  sweep deletions*, with QuickBooks 2021 open on the company (SDK transport).
- A fix reaches cad-3 only through a release (hand-built exes never self-update;
  see `plans/desktop-windows.md` step 5).

## Findings (2026-12-07)

1. **Banking → Reconcile showed an empty account box and a grey Continue; its
   list opened with no rows.** Two causes:
   - QuickFill kept its list's scroll box in a ref. The popover mounts the list
     after QuickFill renders, so the virtualizer never saw the box and drew no
     rows until a keystroke re-rendered QuickFill. Every QuickFill opened by its
     chevron was affected, not just this one. Fixed: the box is state.
   - The picker was a step QBD doesn't have. Banking → Reconcile now opens Begin
     Reconciliation on the first active bank account, with an Account field
     that swaps the window to another account (`replace`, so no stray tabs).
   Workaround on alpha.1: the register's toolbar *Reconcile* button.
2. **Sync failed**: QuickBooks Enterprise 14 was open beside QuickBooks 2021
   (both `QBW32.exe`, 12:41 PM PST), and the SDK talks to whichever is running.
   LibreBooks refused, as designed (desktop log, 20:44:33Z): "QuickBooks
   Enterprise Solutions: Accountant Edition 14.0 is running, but this company
   syncs from QuickBooks Pro 2021. Close it first". Close 14, then sync.
3. **Desktop self-update never worked on alpha.1**: it read GitHub's
   `releases/latest`, which skips prereleases (404). Now it picks the release
   through `lb-update`'s feed and channel. alpha.1 can't find alpha.2, so cad-3
   needs the alpha.2 installer run by hand once.
4. **"Class List is empty"**: correct. QuickBooks has no classes for this
   company (QB Bridge `GET /api/v1/classes` → `count: 0`).

## Progress

- [x] Reconcile + QuickFill fix, unit and e2e tests (`5f5e8f5`, CI green).
- [x] User said yes to alpha.2 (2026-12-07).
- [x] Desktop updater follows the release feed (`3485243`, CI green).
- [x] v0.1.0-alpha.2 released (`4855c06`, run 47929928953, all jobs green;
      `SHA256SUMS.minisig` verifies, trusted comment `librebooks v0.1.0-alpha.2`).
- [x] cad-3: alpha.2 installed 2026-12-07 2:34 PM PST (22:34Z) over SSH with
      the NSIS installer `/S` (hash matched SHA256SUMS), after the user said to
      quit LibreBooks (it had already quit at 1:18 PM PST). Installer kept in
      `LibreBooks-dogfood\releases\v0.1.0-alpha.2`. QuickBooks left alone, app
      not relaunched (the accountant was at the machine). The CLI in
      `LibreBooks-dogfood\bin` is still alpha.1.
- [x] Next open of the app: the log says "LibreBooks 0.1.0-alpha.2 starting"
      (2026-12-07 3:18 PM PST, 23:18Z) and the update check logged no warning,
      so it reached the feed and found nothing newer (it only logs failures and
      finds). Quit at 3:27 PM PST; no sync attempted. Both QuickBooks closed by
      then.
- [ ] Sync, once QuickBooks Enterprise 14 is closed.

