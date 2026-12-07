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
2. **"Class List is empty"**: correct. QuickBooks has no classes for this
   company (QB Bridge `GET /api/v1/classes` → `count: 0`).

## Progress

- [x] Reconcile + QuickFill fix, unit and e2e tests.
- [ ] Release it (alpha.2) so cad-3 picks it up: user's call, since `master`
      also carries the unreleased LibreHours work.

## Open questions

1. Cut v0.1.0-alpha.2 from `master` now? It ships the LibreHours exchange too
   (inactive until an admin connects LibreHours). Recommendation: yes.
