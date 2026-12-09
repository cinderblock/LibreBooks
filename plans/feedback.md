# In-app feedback

## Goal

A **Feedback** mode people can turn on from the header: the pointer becomes a
picker, they click any element, type what they think, and send it. The note
carries what they pointed at (window, screen, element) and, unless they untick
it, a screenshot. Only offered where the server collects feedback.

## Decisions already made (don't re-ask)

Cameron, 2026-12-07:

1. **Where it lands: both.** Every server that collects keeps feedback in its
   own `feedback.db`, and, when a collector is configured, also forwards each
   item to it. The collector is just another LibreBooks server with
   collection on and a source token minted for the sender. No new kind of
   infrastructure.
2. **Capture**: the comment, the element's identity (window, screen, route,
   accessible name, role, a CSS path), app version, who sent it, the viewport,
   and **a screenshot** (PNG of the window around the element with the element
   outlined) that the person can untick before sending.
3. **Reading**: CLI and API only (`librebooks feedback …`, admin `GET
   /feedback`). No new screen.
4. **Off by default.** `server.json` → `feedback.enabled`. `/session` says
   whether it's on; the web UI shows the Feedback button only then.

5. **"Was it fixed?"** (Cameron, 2026-12-07, mid-build: "a little local UI
   could be nice"): a **My feedback** window lists what the person sent and
   whether it's fixed, and in which release.
6. **Fix tags** (my design, from Cameron's "random uuid included in fixes /
   rainbow tables?"): ids are random UUID v4, so anything derived from them
   leaks only a count. The public **fix tag** is the first 16 hex of
   SHA-256(`librebooks-feedback:` + id); the id itself never goes public.
   Fix commits carry `Fixes-Feedback: <tag>`; the release workflow lists them
   in the release notes (`Fixed feedback: <tag> <tag> …`). Each server reads
   the GitHub releases list it already reads for updates and matches its own
   items' tags locally. No Bloom filter: 16 chars a fix is already tiny.

Mine (reversible, say if wrong):

- **Its own crate, `lb-feedback`**, own SQLite file `feedback.db` in the data
  dir (never a company file, never the auth DB): feedback isn't books and isn't
  auth, and a desktop app in local mode has no auth DB at all.
- **The seam:** `FeedbackSink` (store one item, idempotent by origin id). One
  real backend each side: `FeedbackStore` (SQLite) locally; the forwarder is an
  outbox in the same DB drained by a background task that POSTs to the
  collector's `/feedback/ingest`.
- **Source tokens** (`lbf_`, 256-bit, stored as SHA-256) live in
  `feedback.db`, one per sending server, using lb-auth's token code (its
  `secret` module made public). Not lb-auth integration tokens: those are
  company-scoped by design, and feedback isn't per company.
- The sender's token for the collector is a secret reference in
  `server.json` (`feedback.forward.token: "secret:feedback-forward"`), like
  every other credential. Optional Cloudflare Access service token, as the
  LibreHours pull has.
- **Who may send:** anyone signed in (any role), and the desktop's local
  session. **Who may read/resolve:** `ManageServer`.
- **Alpha gate:** sending feedback is `exempt` in `API_ACCESS` (it doesn't
  change any books).
- Screenshot via `modern-screenshot` (DOM → canvas, no server round trip).
  Capped at 4 MB; downscaled to at most 1600 px wide.

## API

- `GET /session` → `feedback: bool`.
- `POST /feedback` (any principal; 404 `feedback_off` when disabled):
  `{ comment, company_id?, context, screenshot_png? (base64) }` → `{ id }`.
- `GET /feedback/mine` (any principal) → what the caller sent here.
- `GET /feedback/{id}`, `GET /feedback/{id}/screenshot`: its sender or an admin.
- `GET /feedback?status=open|resolved|all` (ManageServer) → items, no images.
- `GET /feedback/{id}/screenshot` (ManageServer) → `image/png`.
- `POST /feedback/{id}/resolve`, `POST /feedback/{id}/reopen` (ManageServer).
- `POST /feedback/ingest` (Bearer `lbf_…`, collector only): one forwarded item,
  idempotent by `(source, origin_id)`.

## CLI

- `librebooks feedback list [--all|--resolved]`, `show <id>`,
  `screenshot <id> <file.png>`, `resolve <id>`, `reopen <id>`,
  `export <file.jsonl>`.
- `librebooks feedback enable|disable`.
- Collector: `feedback source add <name>` (prints the token once),
  `source list`, `source revoke <name>`.
- Sender: `feedback forward set <url>` (token from stdin into the secret
  store), `forward clear`, `forward status`.

## Progress

- [x] lb-auth: `secret` public
- [x] lb-feedback crate: schema, store, sources, outbox, fix tags, tests
- [x] lb-server: settings, routes, `/session`, ingest, forwarder + fix-check
      tasks, `Collector` seam, 6 API tests
- [x] lb-update: `GhRelease.body` (release notes, for fix tags)
- [x] CLI (`crates/librebooks/src/feedback.rs`)
- [x] TS types (`gen:types` now includes lb-feedback)
- [x] `cargo test --workspace` (sentinel) and clippy pass
- [x] Release workflow: gather `Fixes-Feedback:` trailers into the notes
      (pipeline checked against a scratch repo; first real run is the next release)
- [x] Web: API client, access table, fixtures; Feedback mode (`web/src/feedback/`:
      button, picker, screenshot via modern-screenshot, send dialog); My Feedback
      window (avatar menu); unit tests (`status.test.ts`); e2e desktop + 375px
- [x] README, plans/api.md
- [x] Full e2e suite: 91/91 (three mobile tests matched "Give feedback" as "Back"; now exact)

## Rollout (Cameron, 2026-12-08: "turn it on on cad-3 and collect data here (or steamboat if that's better)")

- [x] cad-3: desktop app and CLI updated alpha.2/alpha.1 → **v0.1.0-alpha.4**
      (SHA256SUMS minisign-verified; installer `/S`; old CLIs kept as `*.prev.exe`,
      older ones in `releases\older-bin`), then `librebooks --data-dir
      %LOCALAPPDATA%\LibreBooks-dogfood\books feedback enable`, 2026-12-08.
- [x] Collector on **noook** (Cameron chose it over steamboat, 2026-12-08):
      Windows service `LibreBooksFeedback` (alpha.4 CLI, account LocalService),
      `C:\ProgramData\LibreBooks-feedback\{bin,data}`, `--bind 0.0.0.0:8745`,
      firewall rule "LibreBooks feedback collector (from cad-3)" (TCP 8745 from
      10.255.0.18 only, Private profile). Read it with
      `librebooks --data-dir C:\ProgramData\LibreBooks-feedback\data feedback list`.
- [x] Source `cad-3` minted on noook and piped straight into cad-3's
      `feedback forward set http://10.255.0.77:8745` (token never displayed).
      cad-3 reaches `/api/v1/health` on noook; ingest without a token → 403.
- [x] Desktop app runs the forwarder and fix check (it never ran `ops::start`, so
      local-mode feedback could never leave the machine).
- [x] Released **v0.1.0-alpha.5** (Cameron: "release", 2026-12-08); CI and the
      Release workflow green, 15 assets, signed. Installed on cad-3 (desktop and
      CLI, minisign-verified): its desktop app now forwards to noook.
- [x] Weekly triage (Cameron, 2026-12-08): T3 scheduled task "LibreBooks: weekly
      feedback triage" (`scheduled-task:b2ab764e-72ef-4d10-a7cc-9ff5a89f1bae`),
      Mondays 9:00 AM Pacific, a new thread each run. It watches until 1:00 PM
      (the accountant works on cad-3 Monday mornings) with a background poll of
      `feedback list` every 2 minutes, fixes easy, obvious items as they arrive
      (commit trailer `Fixes-Feedback`, push, resolve), and posts write-ups of
      the rest for Cameron right away. It never releases or changes
      infrastructure.
- [ ] First real item: not yet seen end to end (the app wasn't open on cad-3).
      Check with `feedback list` on noook after someone sends one.

## Findings / gotchas

- The collector's `/feedback/ingest` takes only the source token. A collector
  behind Cloudflare Access would also need Access service-token headers from
  the sender (not built; LibreHours' pull doesn't send them either).
- A running server reads `server.json` once: `librebooks feedback enable` and
  `forward set` take effect at its next start (`PUT /server` applies at once).
- `librebooks serve` runs the feedback loops from `ops::start`; the desktop app
  (local mode) runs only those two, not the rest of `ops::start`.
- The sender accepts http only to loopback or a private IP literal
  (`peer_url`): a `.tsl` name needs https.
- noook's 10.255.0.77 is already a UniFi fixed address (ops
  `unifi/config/tomsawyerlabs.yaml`, `host: noook`, MAC 1c:69:7a:0d:50:32,
  applied 2026-11-20 for the CI VLAN rule). Windows still shows it as "Dhcp"
  because a reservation is handed out over DHCP.
- Fix checks run only while `updates.check` is on (an air-gapped server that
  turned update checks off makes no other outbound calls either).

## Things not to do

- Don't send feedback anywhere public (GitHub issues): screenshots show books.
- Don't enable it by default.
