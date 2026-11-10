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
4. **Records are keyed by the LibreHours entry id, with a counter per side.**
   - Each entry carries its UUID and two counters, one per side (see
     "Two-way edits"). A change the receiver has already applied returns the
     stored outcome again, so every message can be repeated safely.
   - That replaces txnId/editSequence, lost-answer recovery and
     find-by-day dedupe for this backend.
   - Books keeps the mapping and both counters in its own company-file table,
     `hours_link` (lb-store migration 6), not in `external_ref` or the
     transaction's `extra`. A bookkeeper's form save can't disturb them there.
     The transaction's `extra.librehours` still names the entry, for display.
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
     and Hours reads it from `LIBREBOOKS_TOKEN` (decision 14).
   - Keys are random, at least 256 bits, shown once and stored hashed. Two can
     be active at once so they can be rotated without downtime. Each is
     revocable and records when it was last used.
7. **Machine principals in LibreBooks can't do anything else.**
   - An integration token is scoped to one company and to the `hours`
     endpoints only.
   - It can't read the books, other lists or reports, and it never counts as
     Admin, so the closing date always applies to it.
   - It writes only TimeTracking transactions linked through `hours_link`,
     plus customer jobs if the admin allows that (decision 9).
8. **Books validates everything.** A compromised LibreHours can at most offer
   wrong hours for linked people. Books refuses:
   - people, jobs or items that aren't in the lists it published;
   - dates on or before the closing date;
   - more than 24 hours for one person on one day;
   - counters that go backwards (treated as repeats).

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
13. **Edits go both ways** (user, 2026-11-09: "can't we make it
    bi-directional?"). A bookkeeper can change Hours' time in Books, and the
    change flows back to the entry in Hours. See "Two-way edits".
14. **Push mode's token is an environment variable only** (user, 2026-11-09):
    `LIBREBOOKS_TOKEN` on LibreHours. LibreHours keeps no secrets in its
    database. The Accounting page offers push only when the variable is set,
    and says how to set it.
15. **Extra detail goes to Books** (user, 2026-11-09): start and stop times,
    pauses and the approver go in `extra.librehours`, never in the notes. A
    LibreHours setting, on by default, turns it off.
16. **New pairings default to push** (user, 2026-11-09). Pull and both are a
    choice away on the same screen.
17. **Time that starts in Books goes to LibreHours too** (user, 2026-11-10:
    "why not?"). A TimeTracking transaction a bookkeeper enters in Books for
    someone LibreHours knows appears on that person's day, already
    submitted, marked as entered in LibreBooks by whoever entered it. Books
    mints the entry id, and from then on it is an ordinary two-way record.
    Guards:
    - **No backfill**: only transactions created after the pairing, so
      imported QuickBooks history never floods LibreHours.
    - **Only linked people**: time for someone LibreHours doesn't know stays
      in Books.
    - Nothing merges it with time the employee entered too; a duplicate
      shows on their day, where they can see it.
    Built after the edits flow works.

## Protocol (draft v1)

JSON over HTTPS. Plain http is allowed only to loopback or private addresses,
and only if the admin says so. Every request names `{ hours_instance,
books_company }`. Authentication is `Authorization: Bearer <key>`. Field names
are snake_case, to match LibreBooks' API.

**Records (Hours → Books)**

```jsonc
{
  "entry_id": "uuid",            // LibreHours entry id; the idempotency key
  "hours_rev": 7,                // LibreHours' change counter
  "books_rev": 2,                // LibreBooks' change counter
  // The sender bumps its own counter. The receiver's counter is as the sender
  // last saw it, which is how the receiver spots a change made on top of an
  // older version.
  "state": "live" | "deleted",   // deleted = remove the Books txn
  "date": "2026-11-09",          // wall-clock work date
  "person": "<books entity id>",
  "job": "<books entity id>" | null,
  "service_item": "<books item id>" | null,
  "wage_item": "<books payroll item id>" | null,
  "hours": "1.5",                // decimal string, as LibreBooks' API
  "billable": true,
  "billed": false,               // Books → Hours: on an invoice, so locked
  "notes": "…",
  "detail": { "url": "…", "segments": [...], "approved_by": "…" }, // optional
  "adopt": "qbd:<TxnID>"         // optional, see "Cutover"
}
```

**Outcomes (Books → Hours)**, one per record:

These are tagged by `result` (`lb-hours/src/proto.rs` is the reference):

- `applied {entry_id, txn_id, hours_rev, books_rev}`, giving both counters as
  they now stand.
- `unchanged {…same}`, sent for a repeat.
- `conflict {entry_id, hours_rev, books_rev, theirs}`, meaning both sides
  changed the record since they last agreed. The counters are those of the
  change being answered, and `theirs` is the receiver's own version. Nothing
  was overwritten.
- `refused {entry_id, code, message, retryable}`. The codes are
  `unknown_person`, `unknown_job`, `unknown_item`, `unknown_wage_item`,
  `closed_period`, `billed`, `too_many_hours`, `invalid`, `wrong_instance`,
  and `busy` (the only retryable one).

The same outcomes answer Books' changes going to Hours.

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
| `GET` | `changes?after=<cursor>&wait=25` | → Books' edits `{ records: [...], cursor }` |
| `POST` | `outcomes` | Hours' outcomes for Books' edits → `204` |
| `POST` | `jobs` | `{ requests: [...] }` → `{ results: [...] }` |

**Pull transport** (Hours serves these, under `/api/exchange/v1/`):

| Method | Path | Body → reply |
| --- | --- | --- |
| `GET` | `hello` | → `{ hours_instance, books_company, protocol: 1, modes }` |
| `PUT` | `lists` | snapshot → `204` (Books sends it when its `etag` changed) |
| `GET` | `pending?limit=200&wait=25` | → `{ records: [...], jobs: [...], more }`. `wait` long-polls, so pull mode can get time to the books within seconds, with no inbound connection to Books |
| `POST` | `outcomes` | `{ outcomes: [...], job_results: [...] }` → `204` |
| `POST` | `books-changes` | Books' edits `{ records: [...] }` → `{ outcomes: [...] }` |

A record is *pending* while its revision is newer than the last outcome Hours
received for it. That works out from table state the same way as `listWork`,
so there's no new outbox.

## Behaviour

- **Push on submit.** In push mode, submitting (or approving, when approval is
  required) schedules a send about two seconds later, which absorbs a burst of
  submits. The periodic loop stays as the retry and catch-up path.
- **Both modes at once** works without coordination. Whichever transport
  reaches a record first applies it, and the other gets `unchanged`.
- **Edits in Books** flow back to Hours: see "Two-way edits".
- **Reopen and resubmit** in Hours produces a new revision, and Books amends
  the transaction. If the transaction is on an invoice (`HasBeenBilled`), the
  outcome is `refused billed`, and Hours lists it as it lists billed QuickBooks
  records today.
- **Deletes**: an entry deleted in Hours after it was sent becomes a `deleted`
  record. Books deletes the transaction, and voids it instead if it's billed or
  in a closed period. Either way the result is reported back.
- **Closed periods**: refused with `closed_period`. An integration token is
  never Admin, so the override path doesn't exist for it.

## Two-way edits

Each record carries **two counters**: `hours_rev` is bumped by LibreHours and
`books_rev` by LibreBooks. A change is sent as the full record plus the other
side's counter as the sender last saw it.

- **Applying.** The receiver applies a change only if its own counter in the
  message equals its current one, meaning it hasn't changed the record since.
  It then stores the sender's new counter. A sender counter that isn't newer
  is a repeat.
- **Conflict.** If both sides changed the record since they last agreed, the
  change is **held** and nothing is overwritten. LibreHours shows it with the
  two versions side by side and "keep LibreHours' / keep LibreBooks'", using
  the held-entry pattern it already has. Whichever version is kept is sent
  with both counters bumped. Conflicts should be rare: an employee and a
  bookkeeper editing the same day's line at the same time.
- **What a Books edit can change:** date, hours, job, service item, wage item,
  billable and notes. The person can't change (that would be a different
  person's time), and a bookkeeper can't edit their way past the closing date.
- **How LibreHours applies an hours change.** The entry becomes a
  duration-only entry, the same toggle as Edit entry's "it was just two
  hours". Its start and stop times are kept in history (nothing is ever really
  deleted there, and undo works), and the entry says "Changed in LibreBooks by
  <name>". The person sees it on their day, and gets a notification if they
  have that kind turned on.
- **Deleting in Books** sends `state: deleted`. LibreHours deletes the entry,
  which can be undone there, and says who deleted it.
- **Status.** A Books edit never changes the Hours entry's status: submitted
  or approved time stays so. It is the books' own correction, made by someone
  allowed to edit the books.
- **Invoiced is final on both sides.** Once a transaction is on an invoice,
  Books refuses changes from Hours with `billed`. LibreHours shows the entry
  as locked ("on invoice 1234") and doesn't offer to edit it. A Books user can
  still edit it after removing it from the invoice, as in QuickBooks.
- **Transport.** Each side keeps a change stream for the other.
  - *Push mode:* Hours dials, so it also fetches Books' changes
    (`GET changes?after=<cursor>`).
  - *Pull mode:* Books dials, so it delivers its changes
    (`POST books-changes`).
  - Both modes use the same outcome codes.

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

Phase 0: design

- [x] Map both codebases (2026-11-09).
- [x] The user answered the open questions (decisions 13–16).
- [ ] Protocol fixtures: a shared set of JSON request/response examples in
  both repos. Contract tests on each side load the same files, which stops the
  hand-written TypeScript and the Rust from drifting apart.

Phase 1: LibreBooks (done; Phase 2, LibreHours' side, is next)

1. lb-auth **machine principals**: integration tokens scoped to (company,
   `HoursExchange`). They are minted, listed and revoked by an Admin, stored
   hashed, can be rotated, and record when they were last used. They use their
   own `Principal` kind, which `books_for` refuses everywhere except the
   `hours` routes.
2. A **`lb-hours` crate**: it builds the lists snapshot, applies records
   (validate → upsert the TimeTracking transaction → `hours_link` → outcome),
   keeps the two counters, holds conflicts, keeps the change stream of Books'
   own edits, and handles job requests and adoption.
   It is pure, so it can be tested against an in-memory store.
3. lb-server **push endpoints** under `/c/{company}/hours/`, with an optional
   mount outside the Access guard.
4. lb-server **pull client**: an `ops::hours` loop using the feeds pattern. It
   handles long-poll, a "Fetch now" button, backoff, and recording attempts.
   The key is in `secret:hours.<company>.key`.
5. The **web UI**: Company settings → LibreHours. It covers the mode, the
   Hours URL and key (pull), integration tokens (push), "allow job create",
   status and recent exchanges. The transaction form marks time that came from
   LibreHours, with a link to the entry and its extra detail.

Phase 2: LibreHours

6. The backend becomes **an admin setting** (decision 12), and the admin
   chooses the mode.
7. **Exchange keys**: minted, hashed and rotated on the Accounting page, with
   the `/api/exchange/v1/*` routes. These use bearer auth, without the session
   or Origin checks.
8. A **`librebooks` backend**: the push client plus the pull server, both
   speaking the shared protocol. It adds the two counters, outcome columns,
   immediate send on submit, applying Books' edits (duration-only, "Changed
   in LibreBooks by …", notification) and the conflict view. The QuickBooks-only dedupe is skipped for it.
9. **Cutover**: relink through `aka`, and adopt sent QBD records.

**Phase 2 design (LibreHours side, 2026-11-10)** ← current

- *Backend choice* (step 6): `ACCOUNTING_BACKEND` becomes optional. When set
  it pins the backend; otherwise the `accounting_backend` setting picks it,
  default `none`. A new kind, `librebooks`. The page offers only backends
  whose environment credentials exist (QB Bridge: URL + key; Web Connector:
  password). `librebooks` is always offered, since pull needs nothing from the
  environment. The sync loop starts at boot whatever the backend, and each
  tick asks which backend is current, so a change takes effect without a
  restart.
- *Settings* (not secrets): `librebooks_mode` (push, pull or both; default
  push), `librebooks_url` and `librebooks_company` (push: where to send),
  `hours_instance` (a UUID made once), `librebooks_paired_company` (set by
  the first caller), `librebooks_lists_etag`, `librebooks_send_detail`
  (default on), `librebooks_cutover_at`.
- *Environment* (secrets): `LIBREBOOKS_TOKEN`, plus optional
  `LIBREBOOKS_ACCESS_CLIENT_ID` and `LIBREBOOKS_ACCESS_CLIENT_SECRET` (the
  Cloudflare Access service token, sent as `CF-Access-Client-Id/-Secret`).
- *Exchange keys* (step 7): table `exchange_keys` (`lhx_` + 32 random bytes,
  stored as a SHA-256, prefix kept for display, at most two live, last used
  at and from). Routes `/api/exchange/v1/{hello,lists,pending,outcomes,
  books-changes}` take a bearer key and `X-LibreBooks-Company`, with no
  session or Origin check. They answer 404 unless the backend is `librebooks`
  and the mode pulls.
- *Entry columns* (step 8), migration 015: `lb_hours_rev`, `lb_rev_hash`
  (the fingerprint of the record at that revision), `lb_acked_rev`,
  `lb_books_rev` (Books' counter as last seen), `lb_conflict` (Books' version
  held for a person to settle, as JSON), `lb_billed`, `lb_changed` (who
  changed it in Books, and when, as JSON), `lb_adopt` (`qbd:<TxnID>` during
  cutover), `payroll_item_id` (Books can change the wage item).
  `remote_txn_id`, `status`, `sync_error`, `sync_next_at` and
  `remote_deleted_at` are reused as the QuickBooks backends use them, so the
  day screen and the overview keep working.
- *Revisions are computed, not hooked.* When an entry is gathered for
  sending, the record it would become is fingerprinted. If the fingerprint
  differs from `lb_rev_hash`, `lb_hours_rev` goes up by one and the new hash
  is stored. A record is pending while `lb_hours_rev > lb_acked_rev`, or while
  it is `sync_failed` and due for a retry. Not an outbox.
- *Hours* go as minutes ÷ 60 to six decimal places (Books' limit). Coming
  back, they are rounded to the nearest second.
- *A Books edit* applies to the entry unless LibreHours has a change Books
  hasn't seen: an unacknowledged revision, a sendable entry whose
  fingerprint moved, or an entry reopened for editing. In those cases it is a
  conflict and both sides hold. Applying an hours change turns the entry into
  a plain duration (the segments go, as with Edit entry's conversion; the
  audit keeps them). The fingerprint is then taken from the result, so the
  books' version isn't echoed back.
- *Who changed it*: lb-hours puts `detail.changed_by` and `changed_at` (from
  the books' audit trail, with names resolved by lb-server) on records it
  sends back.
Phase 3: proof

10. A fake-peer test on each side, with LibreHours' Playwright fake Books and
    LibreBooks' fake Hours. Then one end-to-end run: real `lb-server` and real
    LibreHours, in pull, push and both modes.

## Findings / gotchas

- `POST /txns` already lets the client choose the transaction id. But
  `hours_link` is the better key: it keeps Hours' ids apart from Books' own,
  and the counters live where no form save can touch them.
- Books' own edits are *noticed*, not hooked. A linked transaction whose
  `edit_seq` differs from `hours_link.seen_edit_seq` was saved by someone
  else, and that counts as one Books change. Deletion (`txn_id` set to NULL by
  the foreign key) and voids are noticed the same way. Nothing in
  `txns::save` knows about LibreHours.
- lb-store's `older_files_get_their_orders_open_balances_on_open` test fakes
  a version-3 file by dropping later migrations' tables. Every new migration
  table has to be added to that drop list (`hours_link` and
  `hours_job_request` were).
- `Actor` gained `via: Option<String>`, which the audit trail writes as the
  note when the caller gives none. That's how a change made with no user
  still says "LibreHours (…)" in history.
- LibreBooks has no "changed since" on lists, which is why the protocol uses
  snapshots with an ETag. If lists ever grow large, the audit table's ids could
  serve as a cursor.
- Requests through LibreBooks' tunnel must pass Cloudflare Access
  (`ops/access.rs:79-108`). Push mode through the tunnel needs either Access
  service-token headers or the outside-the-guard mount.
- LibreHours keeps no secrets in its database today, but push mode needs it to
  read Books' integration token: settled by decision 14 (environment only).

## Open questions for the user

Answered and recorded as decisions 13–17: where the token lives, edits made
in Books, extra detail, the default mode (2026-11-09), and time that starts
in Books (2026-11-10).

None open.

## Things not to do

- Don't put markers or references in `notes`, because they print on invoices.
- Don't let either side silently overwrite the other: a change based on a
  stale counter is held, never applied.
- Don't give integration tokens Admin, or any path around the closing date.
- Don't trust Hours' lists or ids. Books checks every reference against what it
  published.
- Don't build an outbox in LibreHours. Pending work is worked out from table
  state, as `listWork` does.
- Don't merge, vendor or submodule either product into the other.

## Progress log

- [x] 2026-11-09: step 5, the web UI. A company window, LibreHours
  (`web/src/screens/admin/LibreHours.tsx`, path `/librehours`, under Company →
  Administration and the Company page's admin tiles; admin-gated like Import
  and Backups). It has the on/off switch, Push / Pull / Both with a sentence on
  what each needs, "Let LibreHours create customer jobs", and the paired
  instance with Forget… (a confirm, then `hours_instance: null`).
  - Pull: LibreHours' address and the write-only key, the last pull (polled
    every 20 s) and Fetch now with its report or error.
  - Push: the integration tokens (last used and from where, expiry, revoke in
    the app's dialog) and New token, shown once with `LIBREBOOKS_TOKEN`, the
    server's address and the company id to copy.
  - Time from LibreHours shows a "From LibreHours" note (link to the entry,
    start and stop times, approver) in `TxnWindow`, since there is no
    TimeTracking form yet (`components/HoursOriginNote.tsx`,
    `lib/librehours.ts`). TxnWindow is read-only for that type, so the note
    says changes made in the books go back to LibreHours, not "here".
  - API methods in `ApiClient`, `HttpApiClient`, the fixtures
    (`api/fixtures/hours.ts`, which mirrors the server's validation and pull
    refusals) and `API_ACCESS`. The fixture seeds one TimeTracking transaction
    from LibreHours with a fixed id.
  - `bun run check` (tsc + 329 unit tests) passes. The three new Playwright
    tests (`--grep LibreHours`, headless, desktop and 375 px) pass; the full
    e2e suite wasn't run.
  - Gap: the window is gated on the *server* admin role, as its neighbours
    are, while the routes accept a *company* admin. A company-only admin
    doesn't see it.
- [x] 2026-11-09: both codebases mapped, and this plan drafted.
- [x] 2026-11-09: open questions 1–4 answered (decisions 13–16). Two-way
  edits added.
- [x] 2026-11-09: step 4, the pull client (`lb-server/src/ops/hours.rs`).
  Every minute it pulls for each company whose exchange is on and pulls:
  `hello` (which pairs), `lists` (only when the etag changed), `pending` →
  `outcomes` (records and job requests), then `books-changes`. Redirects are
  off, and plain http only to loopback or private addresses. "Fetch now",
  status, and the key saved as `secret:hours.<company>.key` are the admin
  routes. Tested against a fake LibreHours on a loopback port; all lb-server
  tests and clippy pass. Not yet: long-poll `wait`, and a per-company pull
  interval (fixed at 60 s).
- [x] 2026-11-09: step 3, lb-server push endpoints
  (`routes/hours.rs`) at `/c/{company}/hours/*`, which take a program's
  integration token and pair on the first call. Also the admin routes
  `hours-exchange` (settings) and `integration-tokens`. 7 HTTP tests
  (`tests/hours.rs`). The lb-server tests and clippy pass. Contract in
  `plans/api.md`. Not done yet: long-poll `wait` on `changes`, and the
  outside-the-Access-guard mount (decision 11). Hours can send Cloudflare
  Access service-token headers meanwhile.
- [x] 2026-11-09: step 2, the `lb-hours` crate. It covers records in,
  lists out, Books' edits back, conflicts held, invoiced time locked, QBD
  adoption, job requests, and the pairing setting. Also lb-store migration 6
  (`hours_link`, `hours_job_request`) and `Actor.via`. 17 exchange tests pass;
  the lb-store, lb-feeds and lb-hours tests pass; clippy is clean on lb-hours,
  lb-store, lb-feeds and lb-server.
- [x] 2026-11-09: step 1, lb-auth integration tokens (`lbi_`, migration 3,
  `src/integration.rs`, `tests/integration_tokens.rs`, 9 tests). lb-auth's
  tests and clippy pass.
