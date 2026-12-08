# Sync review and parallel use with QuickBooks

## Goal

The accountant runs QuickBooks and LibreBooks side by side while she learns
LibreBooks. One Sync button shows everything QuickBooks would change, by
category, and nothing is applied until she accepts it. QuickBooks stays the
system of record and is never written to (standing rule, `qbd-import.md`).

## Decisions (2026-12-08, user)

1. **One Sync button, preview everything first.** The sync gathers adds,
   changes, and deletions without applying them; she reviews by category and
   accepts (all, a category, or one record) before anything changes. This
   replaces "Sync now", "Sync and sweep deletions", and "Full re-sync" as
   separate buttons.
2. **Parallel model: one company mirrored from QuickBooks, with QuickBooks'
   records locked in LibreBooks** (the user leaned towards this; the
   "entered in both" answer below is proposed, not yet confirmed).

## Proposed: something entered in both

- A record that came from QuickBooks is read-only in LibreBooks ("Change
  this in QuickBooks"), enforced by the server, not just the UI.
- She can still enter new records in LibreBooks. They're marked *not in
  QuickBooks*.
- When the sync preview brings in a QuickBooks record that matches one of
  hers (same type, date, amount, and name), it pairs them: shown side by
  side with any field that differs highlighted. Accepting keeps QuickBooks'
  version and links hers to it, so no duplicate. Extends the import's
  existing "adopt a record that is plainly the same thing".
- Her entries with no QuickBooks match stay in a *not in QuickBooks* list,
  so she sees what she hasn't entered there yet.
- **Always on while the company syncs from QuickBooks**, with no separate
  switch: the lock and the matching follow the company's QuickBooks link.
  Cutting over (disconnecting QuickBooks) unlocks every record and stops the
  matching; the books are LibreBooks' alone from then on.

## Today's behaviour (why this is needed)

- `lb-qbd/src/sync/import.rs`: "QBD is the master while LibreBooks is
  read-only: an update takes QBD's values", but the UI lets you edit imported
  records, so an edit is overwritten silently the next time QuickBooks changes
  that record. A new LibreBooks entry also entered in QuickBooks comes back as
  a duplicate.
- The sweep (`sync/mod.rs` `sweep`) deletes, or deactivates if still used,
  imported records QuickBooks no longer lists. LibreBooks-only records are
  never touched.

## Progress

- [x] Design questions asked; decisions 1 and 2 recorded.
- [ ] User confirms "entered in both".
- [ ] Build.
