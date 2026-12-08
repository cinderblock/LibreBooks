# Multiple Windows: QBD's desktop view, beside the tabs

## Goal

The accountant (2026-12-07) likes QBD's multi-window view and dislikes being
forced into tabs. Offer QBD's choice, **View → One Window / Multiple Windows**:
"One Window" is today's tabs; "Multiple Windows" shows the open windows as
overlapping, movable, resizable frames inside the workspace, with QBD's Window
menu (Tile Vertically, Tile Horizontally, Cascade, Close All). The user also
wants the tabs mode to gain a preview sidebar: select a row (a name, a
transaction, an account) in a list, register or report and the sidebar shows
its summary, as QBD's centers do. And any window can pop out into its own OS
window (desktop app; a browser tab in a browser).

## Environment

- Shell: `web/src/shell/DesktopShell.tsx` (menu bar, icon rail, `WindowTabs`),
  `WindowHost.tsx` (every open window mounted; only the active one shown,
  `hidden` on the rest), `shell.module.css`.
- Window list: `web/src/windows/model.ts` (`windows` in open order, `active`,
  `mru`, `dirty`, `titles`), `WindowsProvider.tsx` (store + router; the URL
  names the active window). `WindowProvider` gives each window `isActive` /
  `isActiveNow`, which gates its keyboard shortcuts.
- Per-device preferences live in localStorage (the keymap: `lib/platform.ts`),
  shown on the Company window's preferences and Help → Preferences.
- Phones keep the stacked windows; this is desktop only.

## Decisions already made (don't re-ask)

- Menu order follows QBD 2021 (done, `5ec1f35`).
- Tabs stay as an option ("One Window"); Multiple Windows is added, not swapped.
- Multiple Windows = frames inside the app, as QBD, **and** a Pop Out to a
  separate OS window (user, 2026-12-07: "Both").
- Tabs' sidebar = a preview of the selected row (user, 2026-12-07).

## Design (proposed)

- **The seam**: `WindowHost`'s `layout` (`tabs` | `floating`), chosen by the
  `desktopView` preference (`lib/prefs.ts`, localStorage, per device). Every
  window sits in a `WindowFrame` in both layouts, in open order, so switching
  views never remounts a window (unsaved edits survive; e2e checks it).
- **Floating state**: `shell/frameStore.ts`, keyed by window key: `{ x, y, w,
  h, minimized, maximized }`, dropped on close, kept while in tabs (switching
  back finds them). Z-order is the MRU list (active on top).
- **Placement**: a new window cascades from the top one (QBD's step), at a size
  per kind, or the size last given to that kind on this device.
- **Frame**: title bar (title, unsaved dot, Pop out, Minimize,
  Maximize/Restore, Close), drag by the title bar (double-click maximizes),
  resize from 8 handles, press anywhere brings it forward; minimized windows
  are buttons along the bottom. Focus returns to where it was in a frame when
  it comes forward by keyboard or menu.
- **Window menu**: Tile Vertically, Tile Horizontally, Cascade (disabled in
  One Window), Pop Out Window, Close Window, Close All, Next/Previous, the list.
  Geometry is pure (`windows/frames.ts`) and unit-tested.
- **View menu**: first on the bar (QBD: File, Edit, View, Lists…; we have no
  File/Edit): One Window, Multiple Windows (checked).
- **Pop Out**: `openNewWindow` (desktop app: a new company window; browser: a
  tab) at the window's path, then closes it here. Refused while unsaved.

## Plan / steps

1. [x] Menus in QBD order (`5ec1f35`).
2. [x] Settle questions 1 and 2 with the user.
3. [x] Layout seam + `desktopView` preference + View menu.
4. [x] Floating layout: frames, drag/resize, bring-forward, minimize/maximize.
5. [x] Window menu arrangements (pure functions + unit tests).
6. [x] e2e: switch views keeping edits, move, tile, minimize, maximize.
       Full suite 85/85 and 345 unit tests on the shared tree, 2026-12-07.
7. [x] Pop Out: e2e (a new tab at the window's path, fixture mode kept;
       refused while unsaved). In the desktop app it is the same
       `openNewWindow` as "Open another company in a new window"
       (`plans/desktop-windows.md` step 2), not yet tried there by hand.
8. [x] Screens follow their frame's width. Built: `.window` is the
       `lb-window` container; the forms toolbar and Home grid rules are
       `@container lb-window` (the old viewport widths less ~86px of shell);
       the 44 responsive `SimpleGrid`s are `type="container"` with keys from
       `lib/containerQueries.ts` (`CQ`: Mantine's breakpoints less ~160px).
       The shortcut overlay (a modal) keeps media queries. Screenshot at a
       third of 1440px: Home goes to one column, the check toolbar to icons.
       Full e2e: 85/86, and the 86th (the alpha notice's first save) timed
       out loading the app under load and passes alone. An earlier run had the
       Multiple Windows test time out once the same way (passes alone, and in
       this run).
9. [x] README / `plans/web-ui.md` shell section.
10. [x] Preview sidebar (One Window view). Built: `preview/`
       (store, `usePreview` / `usePreviewReporter` / `OfferPreview`,
       `PreviewPane`), View → Preview Pane (on by default, per device), wired
       into the Chart of Accounts, registers, the Item List, Other Names and
       report rows (their transaction or name). Full e2e 87/87, 347 unit. Find isn't wired: a click there opens the transaction, so it
       has no selection to preview. Original note: a window that can preview calls
       `usePreview(subject)` with its selected row (`txn` / `account` /
       `name` / `item` + id); the sidebar beside the active window shows a
       summary (transaction: type, number, date, name, amount, lines, memo;
       account: type, balance, recent register lines; name: contact, balance,
       recent transactions; item: type, price, cost, accounts) with Open.
       Shown only while the active window offers previews; View → Preview
       Pane toggles it (per device). First screens: Chart of Accounts,
       registers, item/other lists, reports' transaction rows, Find.
11. [x] Shipped in v0.1.0-alpha.3 (`bf4469e`, released 2026-12-07 6:59 PM PST
       (02:59Z)); cad-3's desktop app takes it on its next open.

12. [x] Follow-ups (`5de5b81`): Find's results are a KeyList (click selects
       and previews, Enter/double-click opens); in a third-width frame Home's
       lanes wrap and stack (`lb-flow` container), the check face goes to two
       columns by named grid areas, the Chart of Accounts' tools wrap. e2e
       asserts all three in the tiled step. Shipped in v0.1.0-alpha.4
       (`60faa6e`, released 2026-12-07 9:49 PM PST (05:49Z)).

Pop Out in the desktop app uses the same `window.open` path as the company
list's "Open in a new window" (`desktop/src-tauri/src/window.rs`
`on_new_window`: any trusted URL becomes a company window), so it needs no
desktop change; not yet tried by hand there.

## Open questions

(none)

## Findings

- Mantine's `Menu.Item` forces `role="menuitem"`: a `menuitemradio` role and
  `aria-checked` are dropped, so the View menu marks its choice with a check
  icon, as the Window menu's list does.
- Taking the title bar's `pointerdown` (for dragging) and timing a double press
  by hand misread a press soon after a click as a double-click (the e2e drag
  maximized instead: moved -28 px, expected 100). The native `dblclick` still
  fires after a prevented `pointerdown`; use it.
- Still cramped in a third-width frame: Home's workflow diagram clips at the
  right, and the check face's address block wraps. Fixed-layout pieces, not
  media queries; left for now.
- The first two full e2e runs were stopped at the background time limit: the
  compute budget held them in a queue for 57 min. Run with the 2 h limit.

## Things not to do

- Don't remove or degrade the tabs view; it stays the default until the user
  says otherwise.
- Don't unmount hidden/minimized windows (unsaved work lives in them).
