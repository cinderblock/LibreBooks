# Company theme colour, and New Company from QuickBooks

## Goal

User (2026-12-07):

1. "Each company should have an optional theme so when multiple companies are
   open, it's easy to tell the windows apart."
2. "The New Company should have an import from QuickBooks that gets all the
   company data (name/address/etc)."

## Environment

- Company information: `lb-core` `CompanyInfo` (JSON doc in the company file,
  `#[serde(default)]`, so new fields need no migration). Edited in
  `web/src/screens/CompanyInfoFields.tsx` (shared by Company → Company
  Information and the picker's New company).
- Company list: `lb-server` `state.rs` `Companies::list` → `CompanySummary`;
  `/companies` and `/session` list it; `web/src/shell/CompanyPicker.tsx`.
- QuickBooks import: `lb-qbd` (sources, `qbxml::lists::company_info`,
  `sync::derive_source_id`), `lb-server/src/import.rs` (`make_source`,
  settings, secrets), `routes/import.rs` (`PUT /import/qbd` stores settings and
  the bridge key), web `screens/admin/Import.tsx`.
- Theme: `web/src/theme` (Mantine `createTheme`, `tokens.css`), `App.tsx` holds
  `MantineProvider`.

## Decisions already made (don't re-ask)

- **Theme = an accent colour**, stored in the company's information
  (`CompanyInfo.theme_color`, optional; none = LibreBooks green), so every
  user and device sees the same colour for the same company.
- **What it colours**: Mantine's primary colour (buttons, selection, links,
  the accent tokens), the favicon and menu-bar logo, a band along the top of
  the menu bar, and the company's mark in the company picker.
- **Palette**: Mantine's own scales: blue, indigo, violet, grape, pink, red,
  orange, cyan. (Green is the default; yellow/lime don't carry white text.)
- **Seam**: `App` owns the accent (`AccentProvider`); `CompanyShell` sets it
  from the company's information and clears it on leaving. MantineProvider's
  `theme.primaryColor` is the one backend (the standard Mantine way to change
  the primary colour at run time). `tokens.css` accent tokens follow
  `--mantine-primary-color-*` instead of naming `brand`.
- **New company → From QuickBooks** reads QBD's company information and
  preferences through the same transports the import uses, fills the New
  company form (still editable), saves that connection as the new company's
  import settings, and (checkbox, on by default) starts the full import and
  opens the Import window.
  - Bridge and SDK read before the company exists (`POST
    /companies/qbd/preview`). The Web Connector can't (QuickBooks polls us
    only once the `.qwc` is installed for a company), so for it the user names
    the company and the first sync brings the information in (the sync already
    copies company information).
  - The preview says if another company here is already bound to that
    QuickBooks company (same `qbd.source_id`), as a warning, not a refusal.
  - `POST /companies` takes an optional `import { settings, bridge_key }`;
    settings are checked before the company is created, so a bad connection
    never leaves a half-made company.
- The desktop app's OS title bar isn't tinted (Tauri 2 has no caption-colour
  API); the window title already carries the company name.

## Plan / steps

1. [x] `CompanyColor` + `CompanyInfo.theme_color` (lb-core), in
       `CompanySummary` (lb-server), ts bindings.
2. [x] Server: share the settings-store logic (`import::apply_settings`), split
       `make_source` so a key can come from the request, `GET /companies/qbd`
       (SDK here? which QuickBooks), `POST /companies/qbd/preview`, `POST
       /companies` with `import`. Tests in `lb-server/tests/import.rs`.
3. [x] Web: `AccentMantineProvider`, tokens, favicon/logo tint, menu-bar band,
       colour chooser in `CompanyInfoFields`, picker marks. (The menu-bar
       logo stays green: `DesktopShell.tsx` is mid-edit by the multi-window
       thread; the band and favicon carry the colour.)
4. [x] Web: New company → From QuickBooks; fixtures client; unit tests.
5. [x] e2e (`e2e/companies.desktop.spec.ts`): pick a colour, see the accent change; New company from QuickBooks
       in fixture mode.
6. [x] README / plans/web-ui.md notes.

## Findings / gotchas

- Rust tests on sentinel (`rbuild`): `lb-server --test import` 7/7, bindings
  regenerated (pulled back with `--pull web/src/api/generated`; Linux writes
  LF, so every generated file shows stat-dirty until staged; only
  `CompanyInfo.ts` and the five new ones differ).
- noook was saturated (queue of 5, ~12 cores outside the budget): a local
  `cargo test` sat queued for an hour and was killed by the harness limit.
- Web: `bun test src/` 345/345 (after adding `ColorSwatch.css` to
  `mantineStyles.ts`, which its test demanded); `companies.desktop.spec.ts`
  3/3; `tsc` clean.

## Things not to do

- Don't write to QuickBooks: the preview only uses `CompanyQuery` and
  `PreferencesQuery` (GET-only bridge client, read-only SDK session).
- Don't make a company before its import settings are known to be valid.
