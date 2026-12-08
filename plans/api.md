# LibreBooks HTTP API (v1 contract)

The JSON API the web UI, the desktop app and third parties use. Served by
`lb-server` under `/api/v1`. This document is the contract between the server
and the UI; change both together.

## Conventions

- **JSON** in and out. `Content-Type: application/json`.
- **Money** is an integer number of cents (`12345` = $123.45). Never a float,
  never a string.
- **Quantities, rates, percents** are decimal strings (`"1.5"`, `"220.00"`).
- **Dates** are `YYYY-MM-DD`. **Timestamps** are RFC 3339 UTC.
- **Ids** are UUID strings.
- **Types** are generated from Rust into `web/src/api/generated/` (ts-rs). Use
  them; don't hand-write shapes that exist there.
- **Optimistic concurrency.** Records carry `edit_seq`. Updates and deletes send
  the `edit_seq` they were read with; a stale one gets `409`.
- **Errors**: `{ "error": { "code": string, "message": string, "detail"?: any } }`

  | HTTP | code | When |
  | --- | --- | --- |
  | 400 | `invalid` | Bad input (message says what) |
  | 401 | `unauthenticated` | No or expired session |
  | 403 | `forbidden` | Role does not allow it |
  | 404 | `not_found` | |
  | 409 | `conflict` | Stale `edit_seq` (detail: `{expected, actual}`) or duplicate name (`duplicate`) |
  | 409 | `in_use` | Delete of something referenced |
  | 422 | `posting` | Posting rules refused it (detail: a `PostingError`) |
  | 423 | `closed_period` | Date on or before the closing date (detail: `{closing_date}`) |
  | 429 | `rate_limited` | |
  | 500 | `internal` | |

- **Auth**: a session cookie `lb_session` (HttpOnly, Secure except on loopback,
  SameSite=Strict). State-changing requests also need header
  `X-LibreBooks: 1` (CSRF guard; browsers can't send it cross-site without CORS).
  Desktop local mode uses a per-launch bearer token instead
  (`Authorization: Bearer <token>`).

## Server-level

| Method & path | Body → Response |
| --- | --- |
| `GET /health` | → `{ ok: true, version, mode: "server" \| "desktop" }` (no auth) |
| `GET /session` | → `{ user: {id, display_name, role, kind, alpha_notice}, companies: [{id, name, role}], sign_in, feedback }` or 401. `alpha_notice` is `{ version, accepted_at }` or null (plans/alpha-notice.md); `feedback` is true when this server collects in-app feedback (plans/feedback.md) |
| `POST /alpha-notice` | `{ version }` (≥ 1) → `{ version, accepted_at }`: the caller accepted the web UI's alpha-software notice. Kept on the user, or for the desktop's own session in `notices.json` in the data dir; the version never goes down. Nothing is enforced server-side |
| `POST /auth/login/start` | → `{ challenge_id, options }` (WebAuthn request options JSON for `@simplewebauthn/browser` `startAuthentication`) |
| `POST /auth/login/finish` | `{ challenge_id, credential }` → sets cookie, `{ user }` |
| `POST /auth/enroll/start` | `{ token }` → `{ challenge_id, options, purpose, display_name? }` (`startRegistration` options) |
| `POST /auth/enroll/finish` | `{ token, challenge_id, credential, display_name, passkey_name }` → sets cookie, `{ user }` |
| `POST /auth/device/challenge` | → `{ challenge_id, challenge }` (device-key login, thin clients) |
| `POST /auth/device/login` | `{ challenge_id, key_id, signature }` → sets cookie |
| `POST /auth/device/enroll` | `{ token, public_key, name }` → `{ key_id }` |
| `POST /auth/logout` | → 204 |
| `GET /auth/passkeys` | → my passkeys `[{id, name, created_at, last_used_at}]` |
| `DELETE /auth/passkeys/:id` | → 204 |
| `GET /auth/sessions` / `DELETE /auth/sessions/:id` | my signed-in devices |
| `POST /auth/enrollments` | admin: `{ purpose: "new_user" \| "add_device", role?, user_id?, ttl_minutes? }` → `MintedEnrolmentLink` (`MintedEnrolment` + `url`) |
| `GET /users`, `PATCH /users/:id`, `DELETE /users/:id` | admin user management |
| `GET /companies` | → `[{ id, name, role, color }]` (`color`: the company's `theme_color`, or null) |
| `POST /companies` | admin: `{ info: CompanyInfo, import?: { settings: ImportSettings, bridge_key? } }` → `{ id, name, role, color }` (what `GET /companies` lists). With `import`, the company starts with those QuickBooks import settings (its Web Connector user name and `.qwc` ids are minted fresh); they're checked first (400 `invalid` with `detail.problems`), so nothing is made when they can't work |
| `GET /companies/qbd` | admin: `QbdHost { sdk_available, quickbooks: QuickBooksInstall[] }`, how this server can reach QuickBooks before a company exists |
| `POST /companies/qbd/preview` | admin: `QbdPreviewBody { settings, bridge_key? }` → `QbdPreview { info: CompanyInfo, source_id, already: [{ id, name }] }`: QuickBooks' company information and preferences (`CompanyQuery`, `PreferencesQuery`; reads only) through the bridge or the SDK, and which companies here already hold its books. 400 for the Web Connector (it can't be asked before a company exists) |
| `POST /companies/import` | admin: multipart `file` (a `.lbk` from `GET /c/:company/backups/export` or the desktop app), `name?` → 201 `{ id, name, role, from: PortableManifest }`: a **new** company; nothing existing is replaced. 400 without a file; 422 `damaged` for a file that isn't a sound `.lbk`. Streams to disk; up to 8 GiB. |
| `GET /events?company=:id` | Server-Sent Events: `event: change`, `data: {kind, id, action}` |
| `GET /server` / `PUT /server` | admin: server settings (see "Server administration") |
| `POST /server/update/check`, `POST /server/update/install` | admin |
| `GET /server/tunnel` | admin: cloudflared status |

### In-app feedback (`plans/feedback.md`)

All of it answers 404 `feedback_off` unless `feedback.enabled`.

| Method & path | Body → Response |
| --- | --- |
| `POST /feedback` | `NewFeedback { comment, company_id?, context: FeedbackContext, screenshot_png? (base64 PNG ≤ 4 MB) }` → 201 `FeedbackItem`. Anyone signed in. |
| `GET /feedback/mine` | → `FeedbackItem[]` the caller sent here, newest first (`fixed_in` once a release's notes list its `fix_tag`) |
| `GET /feedback/:id`, `GET /feedback/:id/screenshot` | its sender or an admin (others get 404) → `FeedbackItem`, `image/png` |
| `GET /feedback?status=open\|resolved\|all` | admin → `FeedbackItem[]` (no images) |
| `POST /feedback/:id/resolve`, `…/reopen` | admin → `FeedbackItem` |
| `POST /feedback/ingest` | `Authorization: Bearer lbf_…` (a source token this server minted): another server forwarding a piece `{ origin_id, created_at, author, company, comment, context, app_version, screenshot_png? }` → 201 `{ id, new: true }`, or 200 `{ id, new: false }` when it already has it. 401 for an unknown or revoked token. |

### Server administration (admin only)

Settings live in `server.json` in the data folder; credentials never do (they
are references: `secret:<name>`, `env:NAME`, `file:/path`). Details and reasons:
`plans/server-ops.md`.

| Method & path | Body → Response |
| --- | --- |
| `GET /server` | → `{ version, data_dir, settings: ServerSettings, secrets: [{name, updated_at}], update: UpdateView, tunnel: TunnelView, backups: [{company_id, company_name, status: SchedulerStatus}], restart_required: string[], running }` |
| `PUT /server` | `ServerSettings` (whole) → same as `GET`. 400 `invalid` with `detail.problems: string[]` when something must be fixed first (a missing secret, a bad URL…). |
| `GET /server/secrets` | → `[{ name, updated_at }]`. Never values. |
| `PUT /server/secrets/:name` | `{ value }` → 204. Write-only. Names `[A-Za-z0-9._-]{1,128}`. |
| `DELETE /server/secrets/:name` | → 204; 404 if none; 409 `in_use` while the settings refer to it |
| `GET /server/update` | → `UpdateView { config, status: UpdateStatus \| null, unavailable: string \| null }` (`unavailable` says why, e.g. this build has no release signing key) |
| `POST /server/update/check` | → `UpdateView`. 409 `unavailable` without an updater; 502 `network` / `untrusted` |
| `POST /server/update/install` | `{ restart?: true }` → `{ installed: Installed, restarting }`. 409 `up_to_date`. With `restart`, the server shuts down gracefully and starts the new version (or exits 75 for its supervisor). |
| `GET /server/tunnel` | → `TunnelView { enabled, public_hostname, public_url, token_ref, token_set, tunnel_id, cloudflared_path, auto_download, cloudflared, preparing_since, status: TunnelStatus, problems, restart_required }` (`status.state.state` is `stopped` \| `starting` \| `connected` \| `reconnecting` \| `failed`) |
| `PUT /server/tunnel` | any of `{ enabled, public_hostname, token, cloudflared_path, auto_download }` (`""` clears a text field) → `TunnelView`. `token` is checked, saved as the secret `tunnel-token`, and never returned. |
| `GET /server/backups/status` | → `{ enabled, running, companies: [{company_id, company_name, status}] }` |

`ServerSettings`: `{ public_urls: string[], backups: BackupConfig, updates:
UpdateConfig, tunnel: TunnelConfig, access: {team_domain, audience: string[]} |
null, feeds: { auto_sync, every }, feedback: { enabled, forward: { url, token_ref }
| null } }` (durations ISO 8601, e.g. `"PT6H"`). Changing
`public_urls` or the tunnel hostname needs a restart for passkeys
(`restart_required` says so).

**Cloudflare Access**: with `access` set, a request that came through Cloudflare
(it has `cf-ray`) without a valid `Cf-Access-Jwt-Assertion` gets 403 with
`detail.reason = "cloudflare_access"`. Direct (LAN, localhost) requests are not
affected. `/qbwc` (below) is outside this check.

### The QuickBooks Web Connector endpoint: `/qbwc` (outside `/api/v1`)

`POST /qbwc` is the SOAP 1.1 service the QuickBooks Web Connector talks to
(`text/xml`; methods `serverVersion`, `clientVersion`, `authenticate`,
`sendRequestXML`, `receiveResponseXML`, `getLastError`, `connectionError`,
`closeConnection`, namespace `http://developer.intuit.com/`). It has no
session cookie and no CSRF header: the Web Connector signs in with the user
name from the company's `.qwc` and the password set through
`POST /c/:company/import/qbd/qbwc/password`, compared in constant time.
`authenticate` answers `nvu` (bad credentials), `none` (nothing queued),
`busy` (another Web Connector run is in this job's session) or the company
file to open (empty = the one QuickBooks has open). `GET /qbwc` is a plain-text
page for checking the URL in a browser. Put the path on a Cloudflare Access
bypass policy if the hostname is behind Access.

## Company-scoped: `/api/v1/c/:company`

### Company

| | |
| --- | --- |
| `GET /info` / `PUT /info` | `CompanyInfo` |
| `GET /closing-date` / `PUT /closing-date` | `{ closing_date: string \| null }` (admin) |

### Lists

Each list has the same five routes. `:list` is one of `accounts`, `entities`,
`items`, `classes`, `terms`, `payment-methods`, `sales-tax-codes`,
`sales-reps`, `types`, `payroll-items`.

| | |
| --- | --- |
| `POST /:list` | the record (`edit_seq` 0) → 201 the saved record. `POST /accounts` also takes `opening_balance` (natural sign) and `as_of` (default today): a journal entry against Opening Balance Equity in the same write. `POST /items` also takes `opening_quantity`, `opening_value` and `as_of` for an inventory item: an inventory adjustment against Opening Balance Equity, and the returned item carries the resulting on-hand quantity and average cost. Server rules: no record inside itself, a subaccount has its parent's type, only customers have jobs, a sales tax code is one to three characters. |
| `GET /:list?include_inactive=true` | → array (entities also take `kind=Customer\|Vendor\|Employee\|OtherName`; items `type=`) |
| `GET /:list/:id` | → record |
| `POST /:list` | record (`edit_seq: 0`; id may be supplied) → saved record |
| `PUT /:list/:id` | record (with current `edit_seq`) → saved record |
| `DELETE /:list/:id?edit_seq=N` | → 204, or 409 `in_use` |

### Transactions

| | |
| --- | --- |
| `GET /txns?…` | `TxnFilter` as query: `types=Check,Bill&from=&to=&entity_id=&include_jobs=true&account_id=&number=&text=&amount=&open_only=true&include_void=true&linked_to=<txn id>&limit=&offset=&descending=true` → `TxnSummary[]`. `linked_to` lists what was entered against a transaction (receipts and bills on a PO, invoices on a sales order or estimate, deposits of a payment) |
| `GET /txns/:id` | → `{ txn: Txn, postings: Posting[] }` |
| `POST /txns` | `Txn` (`edit_seq: 0`) → `SaveOutcome { txn, postings, total, sales_tax, warnings }` |
| `PUT /txns/:id` | `Txn` → `SaveOutcome` |
| `POST /txns/preview` | `Txn` → `{ postings, total, sales_tax, warnings }` without saving (live totals, the "show postings" view) |
| `POST /txns/:id/void` | `{ edit_seq }` → `SaveOutcome` |
| `DELETE /txns/:id?edit_seq=N` | → 204 |
| `GET /txns/next-number?type=Check&account_id=` | → `{ number: string \| null }` |
| `GET /txns/:id/history` | → audit entries |
| `GET /txns/:id/fulfilment` | → `Fulfilment { order_id, is_closed, remaining_amount, lines: LineFulfilment[] }` for a purchase order, sales order or estimate; 404 `not_found` for anything else. Each `LineFulfilment { line_id, item_id, ordered_quantity, fulfilled_quantity, ordered_amount, fulfilled_amount, is_closed, remaining_quantity, remaining_amount }` sums the linked lines of saved, non-void transactions (quantities are not capped: over-receipt shows). An estimate's progress is by amount. Text lines, subtotals and empty lines are left out. |

**Orders.** A purchase order, sales order or estimate is non-posting; what makes
it live is lines of later transactions linking back to its lines through
`TxnLine.linked_txn_id` / `linked_line_id`: an item receipt, bill, check or
credit card charge line → a PO line of the same vendor; a bill line → an item
receipt line of the same vendor (billed from a receipt; it doesn't count toward
the PO, the receipt did); an invoice or sales receipt line → a sales order line
of the same customer:job (a job rolls up to its customer); an invoice line → an
estimate line (progress invoicing). `POST`/`PUT /txns` refuses (400 `invalid`) a
link whose target doesn't exist, is the wrong type, belongs to another name, is
void, has no such line, is for a different item, or whose line or order is
closed (an edit may keep links it already had). `TxnLine.is_closed` (QBD's
"Clsd") and `Txn.is_manually_closed` (QBD's "Closed" stamp) round-trip through
`POST`/`PUT /txns`; an order is closed when stamped or when every line is closed
or fully fulfilled, and its `open_balance` is what remains (0 when closed), so
`open_only=true` lists open orders. Deleting an order something was entered
against is 400; voiding a receipt or invoice reopens what it fulfilled.

### Registers and balances

| | |
| --- | --- |
| `GET /accounts/:id/register?from=&to=` | → `{ opening: Money, lines: RegisterLine[] }` |
| `PUT /accounts/:id/register/:txn_id/cleared` | `{ status: ClearedStatus }` |
| `GET /balances?from=&to=` | → `AccountBalance[]` (debit-positive) |
| `GET /balances/names` | → `NameBalance[]`: every name with an open A/R or A/P item (`receivable`, `payable`, both positive = owed; credits and unapplied payments count against), with `*_total` rolling jobs up to their parent (the Customer/Vendor Centers' Balance and Balance Total) |
| `GET /open?entity_id=&kind=receivable\|payable\|purchase_orders\|sales_orders\|estimates` | → `TxnSummary[]`: a name's (and its jobs') open invoices/credits or bills/credits (Receive Payments / Pay Bills), or its open orders with `open_balance` = what remains (Receive Items against a PO, Create Invoice from a sales order or estimate) |
| `GET /undeposited` | payments waiting in Undeposited Funds (Make Deposits) |

### Payroll (`plans/payroll.md`)

Payroll items are a list (`/payroll-items`, the five routes above; `PayrollItem`).
Paychecks (`Paycheck`) and liability checks (`LiabilityCheck`) are ordinary
transactions (`/txns`) whose `Payroll` lines name a `payroll_item_id`; amounts
are positive in the item's own sense. `Txn.period_start` / `period_end` hold a
paycheck's pay period or the period a liability check pays for. Posting errors
of their own: `MissingPayrollItem`, `UnknownPayrollItem`, `NotALiability`,
`NegativeNetPay`.

| | |
| --- | --- |
| `GET /payroll/last-paychecks` | → `Txn[]`: each employee's most recent non-void paycheck (a new one starts from it) |
| `GET /payroll/liabilities?from=&to=` | → `LiabilityBalance[] { payroll_item_id, agency_id, liability_account_id, accrued, paid, balance }`, by item name: what paychecks dated in the range accrued per liability item, less what liability checks paid for it whose period end (else date) is in the range. Either end may be open; 400 when `from` is after `to` |
| `GET /payroll/ytd?employee_id=&as_of=&exclude=` | → `YtdAmount[] { payroll_item_id, amount }`: the employee's paychecks in `as_of`'s calendar year through `as_of`, leaving out `exclude` |
| `POST /payroll/pay-run` | `Txn[]` (new paychecks, `edit_seq` 0, at most 1000) → 201 `SaveOutcome[]`: saved in one write, all or none; a paycheck that won't post is 400 `invalid` naming it ("paycheck 2: …") |

### Reports

| | |
| --- | --- |
| `GET /reports` | → catalog `[{ id, name, category, params }]` |
| `POST /reports/run` | `ReportRequest` → `Report` |
| `POST /reports/export?format=csv\|xlsx\|pdf&paper=letter\|a4` | `ReportRequest` → the report as a file: `text/csv` (default), an Excel workbook (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) or a PDF (`application/pdf`; `paper` defaults to letter, landscape when the columns need it). `Content-Disposition: attachment; filename="<slug>.<ext>"` (`Profit_and_Loss.xlsx`). 400 `invalid` for any other format or paper. |
| `GET /saved/reports`, `POST /saved/reports`, … | memorized reports |

### Audit, attachments, import, feeds, backups

| | |
| --- | --- |
| `GET /audit?record_kind=&record_id=&before_id=&limit=` | audit trail |
| `POST /attachments` (multipart) / `GET /attachments/:id` | receipts, documents. `GET /attachments` lists the inbox; `?record_kind=&record_id=` one record's; `?all=true` everything. `GET /attachments/:id` takes the session cookie, a bearer token, or `?token=` (for `<img>`), like every route |
| `/import/qbd/…` | QuickBooks Desktop import (admin; below) |
| `/feeds/…` | bank feeds (below) |
| `/backups/…` | list, run now, verify, restore, export (below) |

### QuickBooks Desktop import (admin on the company)

Three transports feed one importer (`plans/qbd-import.md`): the QB Bridge, the
QuickBooks Web Connector (QuickBooks polls this server) and the QuickBooks SDK
(LibreBooks on the QuickBooks machine). One job (sync or parity) runs per
company at a time, in the background; status and reports are read back, with
`?wait=N` (seconds, at most 120) to long-poll until the running job finishes.
Types `ImportSettings`, `QbdTransport`, `SyncReport`, `ParityReport`, `ImportStatus`, `RunningJob`, `JobKind`, `SyncBody`, `ParityBody`, `ParityStatus`,
`SyncProgress` are lb-qbd's (`web/src/api/generated/`).

| | |
| --- | --- |
| `GET /import/qbd` | → `ImportStatus { settings: ImportSettings, bridge_key_set, qbwc_password_set, sdk_available, running: RunningJob \| null, last_sync: SyncReport \| null, last_parity: ParityReport \| null, last_error }`. `RunningJob { kind: "sync" \| "parity", transport, started_at, progress: SyncProgress \| null, percent, waiting_for_web_connector, web_connector_connected }` |
| `PUT /import/qbd` | `ImportSettings` plus write-only `bridge_key?` (saved as the secret `qbd.<company>.bridge-key`; `bridge.key_ref` then points at it) → `ImportStatus`. 400 `invalid` with `detail.problems` (empty bridge URL, no key, bad app URL…); 409 `duplicate` when another company uses the Web Connector user name. `qbwc.owner_id` / `file_id` are minted once and can't be changed. |
| `POST /import/qbd/sync` | `{ full?, sweep?, reimport?, txn_limit?, txn_from?, txn_to?, apply_credits?, entities? }` (all optional) → 202 `ImportStatus`. 409 `running` while a job runs; 400 when the settings have problems; 501 `unsupported` for the SDK on a build without it; 502 `network` when the bridge can't be reached. Over the Web Connector the job waits for its next poll. |
| `GET /import/qbd/status?wait=N` | → `ImportStatus`; with `wait`, returns as soon as the job finishes **or reports progress** (else after N s, max 120) |
| `POST /import/qbd/parity` | `{ as_of?, trial_balance? }` → 202 `ImportStatus` (same 409/400 rules) |
| `GET /import/qbd/parity?wait=N` | → `ParityStatus { running, job: RunningJob \| null, report: ParityReport \| null, error }` |
| events | A job emits `change` events with `kind: "import"`, `id: "sync" \| "parity"`, `action: started \| progress \| finished \| failed` on `GET /events`; saving the settings or the Web Connector password emits `id: "settings", action: updated`; the imported records themselves arrive as their own change events while it runs. |
| `GET /import/qbd/qbwc.qwc` | → `application/xml` download `librebooks-<slug>.qwc` for the QuickBooks Web Connector (`AppURL` = the company's `qbwc.app_url`, else the server's first public URL, else the tunnel hostname, else the request's origin, + `/qbwc`; `IsReadOnly` true). 400 unless the URL is `https://` or `http://localhost`. |
| `POST /import/qbd/qbwc/password` | `{ value }` (≥ 8 characters) → 204, or no body → `{ password }`: a generated one, shown this once. Saved as the secret `qbd.<company>.qbwc-password`. |

### Backups (admin on the company)

Each company backs up into its own folder (named by company id) in every
destination of the server's backup settings.

| | |
| --- | --- |
| `GET /backups` | → `{ backups: [{ destination, destination_name, manifest: Manifest }], errors: string[] }` newest first |
| `GET /backups/status` | → `{ enabled, destinations: string[], scheduler: SchedulerStatus \| null }` |
| `POST /backups/run` | → `BackupRecord` (one manual backup per company at a time) |
| `POST /backups/:id/verify?destination=` | `{ identities?: string[], passphrase? }` (optional) → `VerifyReport` |
| `POST /backups/:id/restore?destination=` | `{ name?, identities?, passphrase? }` → 201 `{ id, name, from: Manifest }`: a **new** company (also needs server admin); nothing existing is replaced. Default name "<name> (restored from <date>)". |
| `GET /backups/export` | → `application/zip` download, `<slug>.lbk` |

Errors: 404 unknown backup, 400 bad unlock/config, 422 `damaged` (checksum or
integrity), 502 `storage` (destination unreachable).

### Bank feeds

Types are lb-feeds' (`web/src/api/generated/`). Reading needs viewer, changes
bookkeeper. Multipart uploads use a `file` part plus text parts.

| | |
| --- | --- |
| `GET /feeds` | → `FeedAccountSummary[]` |
| `GET /feeds/txns?account_id=&connection_id=&statuses=new,matched&from=&to=&text=&amount=&limit=&offset=&descending=` | → `FeedTxn[]` |
| `GET /feeds/txns/:id` | → `FeedTxn` |
| `POST /feeds/detect` | multipart `file` → `{ kind: "Ofx" \| "Csv", csv?: CsvDetection, statements?: Statement[] }` |
| `POST /feeds/import` | multipart `file`, `account_id?`, `connection_id?`, `mapping?` (CsvMapping JSON), `statement?` (index) → `IngestReport`. A file whose account was imported before goes to that connection; a CSV without a confident mapping is 400 (detect first). |
| `GET /feeds/txns/:id/candidates?days=` | → `MatchCandidate[]` |
| `POST /feeds/txns/:id/match` | `{ txn_id }` → 204 |
| `POST /feeds/txns/:id/preview` | `AddRequest` → `{ txn, postings, total, sales_tax }` (nothing saved) |
| `POST /feeds/txns/:id/add` | `AddRequest` → 201 `AddOutcome` |
| `POST /feeds/txns/add-all` | `{ ids, request? }` → `BatchOutcome` |
| `POST /feeds/txns/ignore` | `{ ids }` → `{ ignored }` |
| `POST /feeds/txns/:id/undo` | → `FeedTxn` |
| `GET/POST /feeds/connections`, `GET/PUT /feeds/connections/:id`, `DELETE /feeds/connections/:id?edit_seq=` | `FeedConnection`. Credential references must be this company's own (`secret:feeds.<company>.…`), else 400; deleting removes credentials nothing else uses. |
| `PUT /feeds/connections/:id/credentials` | `{ value }` (password, PIN, access URL or token) → `FeedConnection`. Saved in the secret store; never returned. |
| `POST /feeds/connections/:id/sync` | → `IngestReport` |
| `POST /feeds/connections/:id/remote-accounts` | → `StatementAccount[]` (Direct Connect, SimpleFIN) |
| `POST /feeds/simplefin/claim` | `{ setup_token }` → `{ access: "secret:feeds.<company>.simplefin-…", accounts: StatementAccount[], errors }`; then create one connection per account with `access` and `remote_account_id` |
| `GET/POST /feeds/rules`, `GET/PUT/DELETE /feeds/rules/:id` | `FeedRule` |
| `POST /feeds/rules/reorder` | `{ ids }` → `FeedRule[]` |
| `POST /feeds/rules/apply` | `{ ids? , account_id? }` → `{ applied }` |
| `POST /feeds/amazon/orders` | multipart `file` (Amazon order-history CSV), `account_id?` → `{ matches: AmazonMatch[], orders: AmazonOrder[] }` (preview) |
| `POST /feeds/amazon/apply` | `{ matches, orders }` → `{ annotated }` |

Feed errors: 400 `invalid` (parse/bad input), 404, **409 `reconnect`** (the bank
or bridge refused the saved credentials; not the person's session), 502
`provider` / `network`, 501 `unsupported`. Online connections also download by
themselves (`feeds.every`, default 6 h).

## The LibreHours exchange: `/api/v1/c/:company/…`

Design and protocol: `plans/librehours-integration.md`. The wire types are
`lb-hours/src/proto.rs` (TypeScript: `HoursRecord`, `HoursOutcome`,
`HoursLists` and friends in `generated/`).

**Admin routes** (a person, Admin in the company):

| Method & path | Body → Response |
| --- | --- |
| `GET /hours-exchange` | → `HoursExchangeSettings` `{ enabled, mode: "push" \| "pull" \| "both", hours_instance, hours_url, key_ref, allow_job_create }` |
| `PUT /hours-exchange` | `HoursExchangeSettings` → the same, as saved. `key_ref` must be `secret:hours.<company>.…`; `hours_url` must be http(s) |
| `GET /integration-tokens` | → `[IntegrationTokenInfo]` (live tokens; never the secret) |
| `POST /integration-tokens` | `{ scope: "hours", name, ttl_days? }` → `MintedIntegrationToken` `{ token, info }`, the only time the secret is shown. 409 past 5 live per scope. Needs sign-in turned on |
| `DELETE /integration-tokens/:id` | → 204 |
| `PUT /hours-exchange/key` | `{ key }` → `HoursExchangeSettings`: LibreHours' key for pulling, kept as `secret:hours.<company>.key` and never shown again |
| `GET /hours-exchange/status` | → `{ last_attempt_at, last_ok_at, last_error, last_report }` for the last pull (in memory) |
| `POST /hours-exchange/fetch-now` | → `{ hours_instance, records, refused, conflicts, jobs, books_changes, sent_lists }`, or 502 `librehours` with the reason |

**Exchange endpoints** (a program: `Authorization: Bearer lbi_…`, a token of
this company with scope `hours`; plus `X-LibreHours-Instance: <id>`). No
cookie, no `X-LibreBooks`. 401 for any token that isn't this company's. 403
(`detail.reason`) when the exchange is off or the company only pulls. 409
`wrong_instance` when another LibreHours is paired. The first instance to
call is paired.

| Method & path | Body → Response |
| --- | --- |
| `GET /hours/hello` | → `{ protocol, books_company, company_name, hours_instance, mode, allow_job_create, max_batch }` |
| `GET /hours/lists` | → `HoursLists` with `ETag`; `If-None-Match` → 304 |
| `POST /hours/records` | `{ records: [HoursRecord] }` (≤ 200) → `{ outcomes: [HoursOutcome] }` |
| `GET /hours/changes?limit=` | → `{ records: [HoursRecord] }`: the books' own edits not yet answered |
| `POST /hours/outcomes` | `{ outcomes: [HoursOutcome] }` (answers to `changes`) → 204 |
| `POST /hours/jobs` | `{ requests: [HoursJobRequest] }` → `{ results: [HoursJobResult] }` |

**What a LibreHours must serve for pull mode** (LibreBooks calls it every
minute, and on "Fetch now"): `Authorization: Bearer <key LibreHours minted>`
and `X-LibreBooks-Company: <company id>` on every request. Plain http only to
loopback or private addresses. Redirects are not followed.

| Method & path (on LibreHours) | Body → Response |
| --- | --- |
| `GET /api/exchange/v1/hello` | → `{ hours_instance, protocol: 1 }` |
| `PUT /api/exchange/v1/lists` | `HoursLists` → 204 (sent only when the etag changed) |
| `GET /api/exchange/v1/pending?limit=200` | → `{ records: [HoursRecord], jobs: [HoursJobRequest], more }` |
| `POST /api/exchange/v1/outcomes` | `{ outcomes: [HoursOutcome], job_results: [HoursJobResult] }` → 204 |
| `POST /api/exchange/v1/books-changes` | `{ records: [HoursRecord] }` → `{ outcomes: [HoursOutcome] }` |
