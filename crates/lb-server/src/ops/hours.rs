//! Asking LibreHours for time (the exchange's *pull* mode,
//! `plans/librehours-integration.md`).
//!
//! In pull mode the books dial out and nothing reaches into them: every
//! minute, each company whose exchange is on and pulls calls its LibreHours'
//! `/api/exchange/v1/*` with the key LibreHours minted for it. One
//! conversation ([`pull_once`]), in order:
//!
//! 1. `hello`: which LibreHours this is. The first one pairs with the
//!    company; any other is refused.
//! 2. `lists`: the lists time is booked against, sent only when they changed
//!    since the last time this server sent them.
//! 3. `pending` → `outcomes`: LibreHours' records, applied here, with an
//!    answer each. Job requests are answered alongside.
//! 4. `books-changes`: the books' own edits to that time, with LibreHours'
//!    answers recorded.
//!
//! The same function serves "Fetch now". Attempts are remembered in memory
//! for the status page: a restart forgets them, and nothing depends on them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use age::secrecy::ExposeSecret as _;
use jiff::Timestamp;
use lb_core::CompanyId;
use lb_hours::settings::{self, ExchangeSettings};
use lb_hours::{
    HoursRecord, JobRequest, JobResult, MAX_BATCH, Outcome, PROTOCOL, Sender, apply_records,
    changes, jobs, lists,
};
use lb_store::Books;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::watch;

use crate::state::AppState;

/// How often the loop pulls.
const PULL_EVERY: Duration = Duration::from_secs(60);
/// The first pull after start.
const FIRST_PULL: Duration = Duration::from_secs(30);
/// Most rounds of `pending` (each up to [`MAX_BATCH`] records) in one
/// conversation, so one huge backlog can't hold the loop forever.
const MAX_ROUNDS: usize = 20;

/// The header naming the company asking (pull mode's counterpart of
/// `X-LibreHours-Instance`).
pub const COMPANY_HEADER: &str = "x-librebooks-company";

/// The last pull of a company, for its status page.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PullStatus {
    pub last_attempt_at: Option<Timestamp>,
    pub last_ok_at: Option<Timestamp>,
    /// Why the last attempt failed; `None` if it worked.
    pub last_error: Option<String>,
    /// What the last good conversation moved.
    pub last_report: Option<PullReport>,
}

/// What one conversation moved.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PullReport {
    pub hours_instance: String,
    /// LibreHours' records answered (applied, repeats, conflicts, refusals).
    pub records: usize,
    pub refused: usize,
    pub conflicts: usize,
    /// Job requests answered.
    pub jobs: usize,
    /// The books' own changes delivered.
    pub books_changes: usize,
    /// The lists went too (they had changed).
    pub sent_lists: bool,
}

#[derive(Debug, Default)]
pub(crate) struct HoursSlots {
    status: Mutex<HashMap<CompanyId, PullStatus>>,
    /// The lists' etag last delivered per company.
    sent_etag: Mutex<HashMap<CompanyId, String>>,
    locks: Mutex<HashMap<CompanyId, Arc<tokio::sync::Mutex<()>>>>,
}

fn guard<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl HoursSlots {
    pub fn status(&self, company: CompanyId) -> PullStatus {
        guard(&self.status)
            .get(&company)
            .cloned()
            .unwrap_or_default()
    }

    fn lock_for(&self, company: CompanyId) -> Arc<tokio::sync::Mutex<()>> {
        guard(&self.locks).entry(company).or_default().clone()
    }

    /// Forget what was sent, so the next pull sends the lists again (the
    /// pairing changed, or LibreHours asked).
    pub fn forget_lists(&self, company: CompanyId) {
        guard(&self.sent_etag).remove(&company);
    }
}

/// The secret name LibreHours' key is kept under for `company`.
pub fn key_secret_name(company: CompanyId) -> String {
    format!("hours.{company}.key")
}

/// A pull that couldn't happen or failed, in words for the status page.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct PullError(pub String);

impl PullError {
    fn new(m: impl Into<String>) -> PullError {
        PullError(m.into())
    }
}

/// Credentials go over HTTPS. Plain HTTP only to this machine or a private
/// network address (a LibreHours on the LAN, tests).
fn check_url(raw: &str) -> Result<url::Url, PullError> {
    let url = url::Url::parse(raw)
        .map_err(|e| PullError::new(format!("LibreHours' address {raw:?} isn't a URL: {e}")))?;
    let private = match url.host() {
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback() || ip.is_unique_local(),
        None => false,
    };
    match url.scheme() {
        "https" => Ok(url),
        "http" if private => Ok(url),
        "http" => Err(PullError::new(
            "LibreHours' address must be https unless it's on this machine or a private network",
        )),
        s => Err(PullError::new(format!(
            "LibreHours' address must be http(s), not {s}"
        ))),
    }
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> lb_store::Result<T> + Send + 'static,
) -> Result<T, PullError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| PullError::new(format!("a worker failed: {e}")))?
        .map_err(|e| PullError::new(format!("the books: {e}")))
}

struct Peer {
    client: reqwest::Client,
    base: String,
    key: String,
    company: CompanyId,
}

impl Peer {
    fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("{}/{path}", self.base))
            .bearer_auth(&self.key)
            .header(COMPANY_HEADER, self.company.to_string())
    }

    async fn send<T: for<'de> Deserialize<'de>>(
        &self,
        what: &str,
        req: reqwest::RequestBuilder,
    ) -> Result<Option<T>, PullError> {
        let res = req
            .send()
            .await
            .map_err(|e| PullError::new(format!("couldn't reach LibreHours ({what}): {e}")))?;
        let status = res.status();
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(PullError::new(format!(
                "LibreHours refused the key ({status}); mint a new one there and save it here"
            )));
        }
        if !status.is_success() {
            let body = res.text().await.unwrap_or_default();
            let body: String = body.chars().take(300).collect();
            return Err(PullError::new(format!(
                "LibreHours answered {status} to {what}: {body}"
            )));
        }
        if status == reqwest::StatusCode::NO_CONTENT {
            return Ok(None);
        }
        res.json::<T>().await.map(Some).map_err(|e| {
            PullError::new(format!(
                "LibreHours' answer to {what} wasn't understood: {e}"
            ))
        })
    }
}

#[derive(Deserialize)]
struct Hello {
    hours_instance: String,
    protocol: u32,
}

#[derive(Deserialize)]
struct Pending {
    #[serde(default)]
    records: Vec<HoursRecord>,
    #[serde(default)]
    jobs: Vec<JobRequest>,
    #[serde(default)]
    more: bool,
}

#[derive(Deserialize)]
struct OutcomesReply {
    #[serde(default)]
    outcomes: Vec<Outcome>,
}

/// Put a person's name on the books' changes going to LibreHours, for
/// "Changed in LibreBooks by …": lb-hours names the user by id
/// (`detail.changed_by_user`), and only the server knows names. Without
/// sign-in there are no names to give, and the id is dropped either way.
pub(crate) fn name_changers(state: &AppState, records: &mut [HoursRecord]) {
    let store = state.sessions.as_ref().map(|s| &s.store);
    for r in records {
        let Some(detail) = r.detail.as_mut().and_then(|d| d.as_object_mut()) else {
            continue;
        };
        let Some(user) = detail.remove("changed_by_user") else {
            continue;
        };
        let name = user
            .as_str()
            .and_then(|u| u.parse::<lb_core::UserId>().ok())
            .and_then(|id| store?.user(id).ok())
            .map(|u| u.display_name);
        if let Some(name) = name {
            detail.insert("changed_by".to_owned(), name.into());
        }
    }
}

/// One conversation with `company`'s LibreHours, now. Records the result for
/// the status page either way.
pub async fn pull_once(state: &AppState, company: CompanyId) -> Result<PullReport, PullError> {
    let lock = state.ops.hours.lock_for(company);
    let _one = lock.lock().await;
    let result = converse(state, company).await;
    let mut status = guard(&state.ops.hours.status);
    let s = status.entry(company).or_default();
    s.last_attempt_at = Some(Timestamp::now());
    match &result {
        Ok(report) => {
            s.last_ok_at = s.last_attempt_at;
            s.last_error = None;
            s.last_report = Some(report.clone());
        }
        Err(e) => s.last_error = Some(e.0.clone()),
    }
    result
}

async fn converse(state: &AppState, company: CompanyId) -> Result<PullReport, PullError> {
    let books = state
        .companies
        .get(company)
        .map_err(|e| PullError::new(e.message))?;
    let b = books.clone();
    let settings = blocking(move || settings::load(&b)).await?;
    let (url, key_ref) = ready(&settings)?;
    if !key_ref.starts_with(&format!("secret:{}", key_secret_name(company))) {
        return Err(PullError::new(
            "LibreHours' key must be this company's own secret",
        ));
    }
    let url = check_url(url)?;
    let key = state
        .ops
        .secrets
        .resolve(key_ref)
        .map_err(|e| PullError::new(format!("LibreHours' key: {e}")))?;
    let client = reqwest::Client::builder()
        .user_agent(concat!("LibreBooks/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(20))
        // A redirect could carry the key somewhere else.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| PullError::new(format!("the HTTP client: {e}")))?;
    let peer = Peer {
        client,
        base: format!("{}/api/exchange/v1", url.as_str().trim_end_matches('/')),
        key: key.expose_secret().trim().to_owned(),
        company,
    };

    // 1. Who is this?
    let hello: Hello = peer
        .send("hello", peer.req(reqwest::Method::GET, "hello"))
        .await?
        .ok_or_else(|| PullError::new("LibreHours sent an empty hello"))?;
    if hello.protocol != PROTOCOL {
        return Err(PullError::new(format!(
            "LibreHours speaks exchange protocol {}, this LibreBooks {PROTOCOL}; update one of them",
            hello.protocol
        )));
    }
    let sender = Sender {
        hours_instance: hello.hours_instance.clone(),
        name: format!(
            "LibreHours ({})",
            url.host_str().unwrap_or("unknown address")
        ),
    };
    let (b, instance, actor) = (books.clone(), hello.hours_instance.clone(), sender.actor());
    if !blocking(move || b.write(&actor, |w| settings::pair(w, &instance))).await? {
        return Err(PullError::new(format!(
            "{} is a different LibreHours from the one this company is paired with",
            url.host_str().unwrap_or("that address")
        )));
    }
    let mut report = PullReport {
        hours_instance: hello.hours_instance,
        ..PullReport::default()
    };

    // 2. The lists, if they changed.
    let b = books.clone();
    let snapshot = blocking(move || b.read(lists::snapshot)).await?;
    let sent = guard(&state.ops.hours.sent_etag).get(&company).cloned();
    if sent.as_deref() != Some(snapshot.etag.as_str()) {
        peer.send::<serde_json::Value>(
            "lists",
            peer.req(reqwest::Method::PUT, "lists").json(&snapshot),
        )
        .await?;
        guard(&state.ops.hours.sent_etag).insert(company, snapshot.etag.clone());
        report.sent_lists = true;
    }

    // 3. LibreHours' records and job requests, answered.
    for _ in 0..MAX_ROUNDS {
        let pending: Pending = peer
            .send(
                "pending",
                peer.req(reqwest::Method::GET, &format!("pending?limit={MAX_BATCH}")),
            )
            .await?
            .unwrap_or(Pending {
                records: Vec::new(),
                jobs: Vec::new(),
                more: false,
            });
        if pending.records.is_empty() && pending.jobs.is_empty() {
            break;
        }
        let (b, s) = (books.clone(), sender.clone());
        let allow = settings.allow_job_create;
        let more = pending.more;
        let (outcomes, job_results): (Vec<Outcome>, Vec<JobResult>) = blocking(move || {
            Ok((
                apply_records(&b, &s, &pending.records),
                jobs::request_jobs(&b, &s, allow, &pending.jobs),
            ))
        })
        .await?;
        report.records += outcomes.len();
        report.jobs += job_results.len();
        for o in &outcomes {
            match o {
                Outcome::Refused { .. } => report.refused += 1,
                Outcome::Conflict { .. } => report.conflicts += 1,
                _ => {}
            }
        }
        peer.send::<serde_json::Value>(
            "outcomes",
            peer.req(reqwest::Method::POST, "outcomes")
                .json(&json!({ "outcomes": outcomes, "job_results": job_results })),
        )
        .await?;
        if !more {
            break;
        }
    }

    // 4. The books' own changes, delivered.
    for _ in 0..MAX_ROUNDS {
        let (b, s) = (books.clone(), sender.clone());
        let mut records = blocking(move || changes::pending(&b, &s, MAX_BATCH)).await?;
        if records.is_empty() {
            break;
        }
        name_changers(state, &mut records);
        let n = records.len();
        let reply: OutcomesReply = peer
            .send(
                "books-changes",
                peer.req(reqwest::Method::POST, "books-changes")
                    .json(&json!({ "records": records })),
            )
            .await?
            .unwrap_or(OutcomesReply {
                outcomes: Vec::new(),
            });
        if reply.outcomes.is_empty() {
            break;
        }
        let (b, s) = (books.clone(), sender.clone());
        blocking(move || changes::acknowledge(&b, &s, &reply.outcomes)).await?;
        report.books_changes += n;
        if n < MAX_BATCH {
            break;
        }
    }
    Ok(report)
}

/// The address and key reference of a company that pulls, or why it can't.
fn ready(s: &ExchangeSettings) -> Result<(&str, &str), PullError> {
    if !s.enabled {
        return Err(PullError::new("the LibreHours exchange is off"));
    }
    if !s.mode.pulls() {
        return Err(PullError::new(
            "this company takes pushes from LibreHours; it doesn't ask",
        ));
    }
    let url = s
        .hours_url
        .as_deref()
        .ok_or_else(|| PullError::new("LibreHours' address isn't set"))?;
    let key = s
        .key_ref
        .as_deref()
        .ok_or_else(|| PullError::new("LibreHours' key isn't saved"))?;
    Ok((url, key))
}

/// The loop.
pub(crate) async fn run(state: AppState, mut stop: watch::Receiver<bool>) {
    let mut wait = FIRST_PULL;
    loop {
        if super::nap(wait, &mut stop).await {
            break;
        }
        wait = PULL_EVERY;
        let s = state.clone();
        let Ok(companies) = tokio::task::spawn_blocking(move || {
            s.companies
                .ids()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|id| s.companies.get(id).ok().map(|b| (id, b)))
                .filter(|(_, b): &(CompanyId, Books)| {
                    settings::load(b).is_ok_and(|x| x.enabled && x.mode.pulls())
                })
                .map(|(id, _)| id)
                .collect::<Vec<_>>()
        })
        .await
        else {
            continue;
        };
        for company in companies {
            if *stop.borrow() {
                return;
            }
            match pull_once(&state, company).await {
                Ok(r) if r.records + r.books_changes + r.jobs > 0 => tracing::info!(
                    %company,
                    records = r.records,
                    books_changes = r.books_changes,
                    jobs = r.jobs,
                    "exchanged time with LibreHours"
                ),
                Ok(_) => {}
                Err(e) => tracing::warn!(%company, error = %e, "couldn't pull from LibreHours"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_only_go_over_https_unless_close_by() {
        assert!(check_url("https://time.example.com").is_ok());
        assert!(check_url("http://127.0.0.1:3000").is_ok());
        assert!(check_url("http://localhost:3000").is_ok());
        assert!(check_url("http://192.168.1.20").is_ok());
        assert!(check_url("http://[::1]:3000").is_ok());
        assert!(check_url("http://time.example.com").is_err());
        assert!(check_url("http://8.8.8.8").is_err());
        assert!(check_url("ftp://time.example.com").is_err());
        assert!(check_url("not a url").is_err());
    }
}
