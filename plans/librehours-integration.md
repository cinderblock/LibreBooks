# LibreHours ↔ LibreBooks: the hours exchange

> Parent plan: `plans/librebooks.md`, decision 16. LibreHours' side lives in
> `C:\Users\camer\git\Personal Projects\time-tracker` (repo
> `cinderblock/LibreHours`), with a pointer at `plans/librebooks-exchange.md`
> there.

## Goal

LibreHours (time tracking) sends people's hours into LibreBooks (the books) as
TimeTracking transactions. LibreBooks sends LibreHours the lists that time is
booked against: people, customers:jobs, service items and wage items.

User's requirements (2026-11-09):

- **Agnostic about direction.** Either side can start the conversation:
  - **Books asks Hours** for new hours (pull). The books then need no inbound
    reachability, which was the original security worry.
  - **Hours pushes to Books when someone submits**, so time shows up in the
    books straight away.
- **The admin picks the working modes** to suit their setup and security
  standards: pull only, push only, or both.

LibreHours with QuickBooks Desktop, and either product on its own, keep working
unchanged.

## Environment / context

- **LibreBooks.** The server is `crates/lb-server` (axum), with
  company-scoped routes at `/api/v1/c/{company}/…` (`routes/mod.rs:39-176`).
  - The CSRF guard is skipped when an `Authorization` header is present
    (`auth.rs:405-413`).
  - Cloudflare Access guards everything except `/qbwc`, which is merged
    outside it (`lib.rs:91-97`).
  - Errors are `{error:{code,message,detail?}}`, with closed periods as
    `423 closed_period`.
- **LibreBooks auth.** Users are `Viewer < Bookkeeper < Admin`, and the
  `Permission` enum is `ReadBooks, WriteBooks, AdminBooks, ManageUsers,
  ManageServer`. Sessions, device keys and the desktop local token all belong
  to a user. **There is no machine principal or scoped token yet.** The closing
  date is skipped for Admin (`auth.rs:237`).
- **TimeTracking in LibreBooks.** `TxnType::TimeTracking` doesn't post.
  - The header `entity_id` is the person. There is one line: `item_id`
    (service), `entity_id` (customer:job), `quantity` (hours), `description`
    (notes) and `billable`.
  - The QBD import puts the wage item in `line.extra`, although
    `TxnLine.payroll_item_id` exists.
  - `POST /c/{c}/txns` lets the client pick `txn.id`, and posting the same id
    again is a 409.
  - The `external_ref(source, kind, external_id → local_kind, local_id,
    edit_sequence, hash, synced_at)` table already maps QBD ids.
  - There is no timesheet UI yet (master plan 8b).
- **LibreBooks secrets** are `secrets.age`, with settings holding only
  `secret:`/`env:`/`file:` references. `CompanySecrets` limits a company to its
  own `secret:<area>.<company>.*` entries.
- **LibreBooks background work** follows the `ops::feeds` loop pattern: a
  5-minute tick, a per-connection lock, in-memory attempt records, and a
  "Sync now" button that calls the same code.
- **LibreHours.**
  - Its seam is `AccountingBackend` (`src/accounting/types.ts`), with delivery
    `none | push | poll`.
  - The backend is chosen **only** by the `ACCOUNTING_BACKEND` environment
    variable, as a singleton (`src/accounting/index.ts`).
  - There is no outbox: `listWork` works out what to do from table state
    (`src/sync.ts:616-698`).
  - Sync columns sit on `time_entries` (`remote_txn_id`,
    `remote_edit_sequence`, `sync_*`, `duplicate_check`, …).
  - Submitting sends nothing by itself: the push timer is
    `ACCOUNTING_SYNC_EVERY_SECONDS`.
  - **There is no machine API**: every `/api/*` route needs the session cookie
    plus an exact `Origin` match. The only exception is `/qbwc`, which has its
    own SOAP username and password.
  - All secrets come from the environment; nothing secret is stored in the
    database.
- **LibreHours' QuickBooks-shaped parts that the exchange makes unnecessary:**
  the find-before-first-send duplicate check, lost-answer recovery by
  matching job + minutes + note, and `editSequence` staleness. They stay for
  the QuickBooks backends.

## Decisions already made (don't re-ask)

1. **Two separate products**, and the exchange is the only coupling (master
   plan decision 16).
2. **Both directions are supported, and the admin chooses.** The modes are
   *off*, *pull* (Books asks Hours), *push* (Hours sends to Books) and *both*.
   They can be combined because every message is idempotent (decision 4).
3. **One protocol, two transports.** The messages are the same whoever opens
   the connection. Pull and push differ only in which side holds the
   credential and dials out. Whoever dials carries traffic in both
   directions in one session, as the Web Connector does today:
   - **Pull:** Books gives Hours the lists, asks for pending records, and
     answers with an outcome for each.
   - **Push:** Hours fetches the lists, sends records, and gets the outcomes
     back.
4. **Records are keyed by the LibreHours entry id, with a revision.**
   - Each entry carries its UUID and a monotonically increasing `revision`.
     Books applies a record only if its revision is newer than the last one it
     applied. An older or equal revision returns the stored outcome again.
   - That replaces txnId/editSequence, lost-answer recovery and
     find-by-day dedupe for this backend.
   - Books records the mapping in `external_ref` with source
     `librehours:<hours instance id>`, kind `time` and the entry UUID as the
     external id. `edit_sequence` holds the revision.
5. **One LibreHours instance pairs with one LibreBooks company.**
   - Both sides store the other's identity: Books keeps the Hours instance id,
     and Hours keeps the Books company id.
   - Every message names both, so a credential pasted into the wrong place is
     refused rather than cross-wiring two businesses.
6. **Each side mints the credential for its own inbound door.** The admin
   pastes it into the other side.
   - **Pull:** Hours mints an *exchange key*, and Books stores it as
     `secret:hours.<company>.key`.
   - **Push:** Books mints an *integration token* (a new machine principal),
     and Hours stores it.
   - Keys are random, at least 256 bits, shown once and stored hashed. Two can
     be active at once so they can be rotated without downtime. Each is
     revocable and records when it was last used.
7. **Machine principals in LibreBooks can't do anything else.**
   - An integration token is scoped to one company and to the `hours`
     endpoints only.
   - It can't read the books, other lists or reports, and it never counts as
     Admin, so the closing date always applies to it.
   - It writes only TimeTracking transactions under its own `external_ref`
     source, plus customer jobs if the admin allows that (decision 9).
8. **Books validates everything.** A compromised LibreHours can at most offer
   wrong hours for linked people. Books refuses:
   - people, jobs or items that aren't in the lists it published;
   - dates on or before the closing date;
   - more than 24 hours for one person on one day;
   - revisions that go backwards.

   Each refusal is reported as an outcome that Hours shows its admin.
9. **Lists flow from Books to Hours. Hours may ask for a new customer job.**
   - Books publishes people (employees, vendors, other names), customers:jobs,
     service items and wage payroll items.
   - Hours can request a job, but **Books creates it only if the admin turned
     that on**. Otherwise the request waits for a bookkeeper in Books.
10. **Notes stay clean**: the note is the entry's note, and nothing else. It
    becomes the invoice line's description, as it does with QuickBooks.
    Anything extra goes in `extra.librehours`: the entry URL, and optionally
    start and stop times and who approved it.
11. **The pull mode needs nothing from Books to be reachable.** The push mode
    needs Books' `hours` endpoints reachable from Hours, over a LAN, a tailnet,
    or the Cloudflare tunnel. Because of the tunnel case, Hours' client can
    send Cloudflare Access service-token headers. The admin can also choose
    to serve the `hours` endpoints outside the Access guard, as `/qbwc` is,
    since they have their own credential.
12. **LibreHours' backend becomes an admin setting**, and the environment can
    still pin it.
    - If `ACCOUNTING_BACKEND` is set, it wins and the page shows it as locked.
      Some organisations' security standards need that.
    - Otherwise the admin picks the backend on the Accounting page.

## Protocol (draft v1)

JSON over HTTPS. Plain http is allowed only to loopback or private addresses,
and only if the admin says so. Every request names `{ hours_instance,
books_company }`. Authentication is `Authorization: Bearer <key>`. Field names
are snake_case, to match LibreBooks' API.

**Records (Hours → Books)**

```jsonc
{
  "entry_id": "uuid",            // LibreHours entry id; the idempotency key
  "revision": 7,                 // bumps on every change to a sent field
  "state": "live" | "deleted",   // deleted = remove/void the Books txn
  "date": "2026-11-09",          // wall-clock work date
  "person": "<books entity id>",
  "job": "<books entity id>" | null,
  "service_item": "<books item id>" | null,
  "wage_item": "<books payroll item id>" | null,
  "hours": "1.5",                // decimal string, as LibreBooks' API
  "billable": true,
  "notes": "…",
  "detail": { "url": "…", "segments": [...], "approved_by": "…" } // optional
}
```

**Outcomes (Books → Hours)**, one per record:

- `applied {books_txn_id, revision}`
- `unchanged {books_txn_id, revision}`, sent when the revision was not newer
- `refused {code, message, retryable}`. The codes are `unknown_person`,
  `unknown_job`, `unknown_item`, `closed_period`, `billed` (already invoiced,
  so Books won't change it), `changed_in_books`, `too_many_hours`, `invalid`
  and `revoked`.

**Lists (Books → Hours)**

- A full snapshot: `{ people[], jobs[], service_items[], wage_items[],
  etag }`. These lists are hundreds of rows, not millions, and `If-None-Match`
  makes an unchanged poll nearly free.
- Each row has `id`, `name`, `full_name`, `parent`, `active` and `kind`.
- Rows may also carry `aka: ["qbd:<ListID>"]`. That is how Hours relinks
  people and jobs it knew by QuickBooks ids when a company moves from QBD to
  Books (see "Cutover").

**Job requests (Hours → Books)**: `{request_id, name, parent}`, answered with
`created {id}`, `pending` or `refused {code}`.

**Push transport** (Books serves these, under `/api/v1/c/{company}/hours/`):

| Method | Path | Body → reply |
| --- | --- | --- |
| `GET` | `hello` | → `{ books_company, hours_instance, protocol: 1, modes, allow_job_create }` |
| `GET` | `lists` | → snapshot (`ETag`) |
| `POST` | `records` | `{ records: [...] }` (≤ 200) → `{ outcomes: [...] }` |
| `POST` | `jobs` | `{ requests: [...] }` → `{ results: [...] }` |

**Pull transport** (Hours serves these, under `/api/exchange/v1/`):

| Method | Path | Body → reply |
| --- | --- | --- |
| `GET` | `hello` | → `{ hours_instance, books_company, protocol: 1, modes }` |
| `PUT` | `lists` | snapshot → `204` (Books sends it when its `etag` changed) |
| `GET` | `pending?limit=200&wait=25` | → `{ records: [...], jobs: [...], more }`. `wait` long-polls, so pull mode can get time to the books within seconds, with no inbound connection to Books |
| `POST` | `outcomes` | `{ outcomes: [...], job_results: [...] }` → `204` |

A record is *pending* while its revision is newer than the last outcome Hours
received for it. That works out from table state the same way as `listWork`,
so there's no new outbox.

## Behaviour

- **Push on submit.** In push mode, submitting (or approving, when approval is
  required) schedules a send about two seconds later, which absorbs a burst of
  submits. The periodic loop stays as the retry and catch-up path.
- **Both modes at once** works without coordination. Whichever transport
  reaches a record first applies it, and the other gets `unchanged`.
- **Edits in Books** (recommended, see open question 2): a TimeTracking
  transaction that came from Hours is **read-only** in Books' forms, with
  "Edit in LibreHours" linking to the entry. A bookkeeper can **Detach** it,
  which makes it an ordinary transaction. Hours' later revisions are then
  refused with `changed_in_books`, and Hours shows that the way it shows "left
  as they are" today.
- **Reopen and resubmit** in Hours produces a new revision, and Books amends
  the transaction. If the transaction is on an invoice (`HasBeenBilled`), the
  outcome is `refused billed`, and Hours lists it as it lists billed QuickBooks
  records today.
- **Deletes**: an entry deleted in Hours after it was sent becomes a `deleted`
  record. Books deletes the transaction, and voids it instead if it's billed or
  in a closed period. Either way the result is reported back.
- **Closed periods**: refused with `closed_period`. An integration token is
  never Admin, so the override path doesn't exist for it.

## Cutover from QuickBooks Desktop

A company that used LibreHours with QBD, then moves its books into LibreBooks:

1. Books has imported the QBD file, so every QBD time record is already a Books
   transaction with `external_ref qbd:<file>/<TxnID>`, and every person and job
   has a QBD ListID.
2. When the admin switches Hours to the LibreBooks backend, Hours relinks its
   people, jobs and items through the lists' `aka` QBD ids. No hand-linking is
   needed.
3. Entries Hours already sent to QBD carry `remote_txn_id`. Hours sends them
   once with `adopt: "qbd:<TxnID>"`, and Books links the existing imported
   transaction to the entry rather than creating a second one.

## Plan / steps

Phase 0: design ← current

- [x] Map both codebases (2026-11-09).
- [ ] The user signs off on the open questions below.
- [ ] Protocol fixtures: a shared set of JSON request/response examples in
  both repos. Contract tests on each side load the same files, which stops the
  hand-written TypeScript and the Rust from drifting apart.

Phase 1: LibreBooks

1. lb-auth **machine principals**: integration tokens scoped to (company,
   `HoursExchange`). They are minted, listed and revoked by an Admin, stored
   hashed, can be rotated, and record when they were last used. They use their
   own `Principal` kind, which `books_for` refuses everywhere except the
   `hours` routes.
2. A **`lb-hours` crate**: it builds the lists snapshot, applies records
   (validate → upsert the TimeTracking transaction → `external_ref` → outcome),
   handles job requests and adoption, and enforces the read-only/detach rule.
   It is pure, so it can be tested against an in-memory store.
3. lb-server **push endpoints** under `/c/{company}/hours/`, with an optional
   mount outside the Access guard.
4. lb-server **pull client**: an `ops::hours` loop using the feeds pattern. It
   handles long-poll, a "Fetch now" button, backoff, and recording attempts.
   The key is in `secret:hours.<company>.key`.
5. The **web UI**: Company settings → LibreHours. It covers the mode, the
   Hours URL and key (pull), integration tokens (push), "allow job create",
   status and recent exchanges. It also adds the read-only and Detach
   behaviour to the transaction form.

Phase 2: LibreHours

6. The backend becomes **an admin setting** (decision 12), and the admin
   chooses the mode.
7. **Exchange keys**: minted, hashed and rotated on the Accounting page, with
   the `/api/exchange/v1/*` routes. These use bearer auth, without the session
   or Origin checks.
8. A **`librebooks` backend**: the push client plus the pull server, both
   speaking the shared protocol. It adds an entry `revision`, outcome columns
   and immediate send on submit. The QuickBooks-only dedupe is skipped for it.
9. **Cutover**: relink through `aka`, and adopt sent QBD records.

Phase 3: proof

10. A fake-peer test on each side, with LibreHours' Playwright fake Books and
    LibreBooks' fake Hours. Then one end-to-end run: real `lb-server` and real
    LibreHours, in pull, push and both modes.

## Findings / gotchas

- `POST /txns` already lets the client choose the transaction id. But
  `external_ref` is the better key: it survives a Detach, and a reused UUID
  can't collide across sources.
- LibreBooks has no "changed since" on lists, which is why the protocol uses
  snapshots with an ETag. If lists ever grow large, the audit table's ids could
  serve as a cursor.
- Requests through LibreBooks' tunnel must pass Cloudflare Access
  (`ops/access.rs:79-108`). Push mode through the tunnel needs either Access
  service-token headers or the outside-the-guard mount.
- LibreHours keeps no secrets in its database today, but push mode needs it to
  store Books' integration token (open question 1).

## Open questions for the user

1. **Where LibreHours keeps the Books token (push mode).** Recommendation: in
   the database, encrypted with a key from a new `SECRETS_KEY` environment
   variable. An environment variable `LIBREBOOKS_TOKEN` overrides it, for
   organisations that want every secret in their deployment tooling.
2. **Edits in Books to time that came from Hours.** Recommendation: read-only,
   with "Edit in LibreHours" and an explicit Detach (see "Behaviour"). The
   alternative, letting a Books edit win and showing Hours a conflict, recreates
   the QuickBooks stale-record dance this protocol gets rid of.
3. **Extra detail in Books.** Should start and stop times and the approver go
   to Books (`extra.librehours`, shown on the transaction), or just the entry
   link? Recommendation: send them, behind a LibreHours setting that's on by
   default. Payroll audits ask for exactly this.
4. **The default mode for a new pairing.** Recommendation: *pull*, which needs
   nothing inbound to the books. The setup screen explains push and both.

## Things not to do

- Don't put markers or references in `notes`, because they print on invoices.
- Don't give integration tokens Admin, or any path around the closing date.
- Don't trust Hours' lists or ids. Books checks every reference against what it
  published.
- Don't build an outbox in LibreHours. Pending work is worked out from table
  state, as `listWork` does.
- Don't merge, vendor or submodule either product into the other.

## Progress log

- [x] 2026-11-09: both codebases mapped, and this plan drafted.
