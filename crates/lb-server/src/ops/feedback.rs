//! In-app feedback's background work (`plans/feedback.md`): forwarding what
//! people send here to a collector, and checking release notes for fixes.
//!
//! **Forwarding.** Every piece of feedback kept here waits in `feedback.db`'s
//! outbox. While `feedback.forward` is set, [`forward_loop`] hands what's due
//! to a [`Collector`], and records how it went: a failure waits longer each
//! time (a minute, doubling, at most six hours), so a collector that's down
//! for a week gets everything when it's back. A new piece wakes the loop.
//!
//! [`Collector`] is the seam for where feedback goes. The one real collector
//! is another LibreBooks server ([`LibreBooksCollector`]), which keeps what it
//! receives in its own `feedback.db` (`POST /feedback/ingest`, with the source
//! token it minted for this server).
//!
//! **Fixes.** Once a day, while there is feedback not yet known to be fixed
//! and update checks are on, [`fix_loop`] reads LibreBooks' release list (the
//! one the updater reads) and marks each piece whose fix tag a release's notes
//! list. Nothing about anyone's feedback is sent to ask.

use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use age::secrecy::ExposeSecret as _;
use jiff::Timestamp;
use lb_feedback::{FeedbackError, FeedbackStore, Forwarded};
use lb_update::FeedSource;
use lb_update::feed::{self, GhRelease};
use tokio::sync::{Notify, watch};

use super::settings::FeedbackSettings;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

/// The secret holding this server's token for its collector, as the CLI
/// saves it.
pub const FORWARD_SECRET: &str = "feedback-forward";

/// Most pieces sent in one pass.
const BATCH: u32 = 20;
/// How often the forwarder looks, besides being woken.
const FORWARD_EVERY: Duration = Duration::from_secs(60);
const FIRST_FORWARD: Duration = Duration::from_secs(20);
/// How often release notes are checked for fixes.
const FIX_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
const FIRST_FIX_CHECK: Duration = Duration::from_secs(5 * 60);
/// Largest release list read.
const RELEASES_LIMIT: usize = 8 * 1024 * 1024;

/// The feedback database (opened the first time it's needed, so a server
/// that never turns feedback on has no `feedback.db`), and what wakes the
/// forwarder.
#[derive(Default)]
pub struct FeedbackSlot {
    store: Mutex<Option<FeedbackStore>>,
    wake: Notify,
}

impl std::fmt::Debug for FeedbackSlot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FeedbackSlot").finish_non_exhaustive()
    }
}

impl FeedbackSlot {
    fn lock(&self) -> MutexGuard<'_, Option<FeedbackStore>> {
        self.store
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Send what's waiting now.
    pub fn wake(&self) {
        self.wake.notify_one();
    }
}

impl From<FeedbackError> for ApiError {
    fn from(e: FeedbackError) -> Self {
        use axum::http::StatusCode;
        match e {
            FeedbackError::Invalid(m) => ApiError::invalid(m),
            FeedbackError::NotFound(m) => ApiError::new(StatusCode::NOT_FOUND, "not_found", m),
            FeedbackError::Conflict(m) => ApiError::new(StatusCode::CONFLICT, "conflict", m),
            e => ApiError::internal(e.to_string()),
        }
    }
}

/// Whether this server collects feedback.
pub fn enabled(state: &AppState) -> bool {
    state.ops.settings().feedback.enabled
}

/// The feedback database, opening it if this is the first use.
pub fn store(state: &AppState) -> ApiResult<FeedbackStore> {
    let mut slot = state.ops.feedback.lock();
    if let Some(s) = &*slot {
        return Ok(s.clone());
    }
    let s = FeedbackStore::open_in(state.ops.data_dir())?;
    *slot = Some(s.clone());
    Ok(s)
}

/// The database if feedback is on; `feedback_off` (404) if not.
pub fn store_if_enabled(state: &AppState) -> ApiResult<FeedbackStore> {
    if !enabled(state) {
        return Err(ApiError::new(
            axum::http::StatusCode::NOT_FOUND,
            "feedback_off",
            "this server doesn't collect feedback",
        ));
    }
    store(state)
}

/// The settings changed: a new or changed collector gets everything waiting
/// at once, rather than at each piece's next retry.
pub(crate) fn settings_changed(state: &AppState, old: &FeedbackSettings, new: &FeedbackSettings) {
    if new.enabled && new.forward.is_some() && new.forward != old.forward {
        if let Ok(s) = store(state)
            && let Err(e) = s.retry_now(Timestamp::now())
        {
            tracing::warn!(error = %e, "couldn't reschedule feedback for the new collector");
        }
        state.ops.feedback.wake();
    }
}

/// Why a collector didn't take a piece of feedback.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct DeliveryError(pub String);

/// Somewhere feedback goes after it's kept here.
pub trait Collector: Send + Sync {
    /// Hand over one piece. Must be safe to repeat: a piece whose answer was
    /// lost is sent again.
    fn deliver(&self, item: &Forwarded) -> impl Future<Output = Result<(), DeliveryError>> + Send;
}

/// Another LibreBooks server collecting feedback (`POST /feedback/ingest`),
/// which keeps a piece once however often it's sent.
pub struct LibreBooksCollector {
    client: reqwest::Client,
    ingest_url: String,
    token: String,
}

impl std::fmt::Debug for LibreBooksCollector {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LibreBooksCollector")
            .field("ingest_url", &self.ingest_url)
            .finish_non_exhaustive()
    }
}

impl LibreBooksCollector {
    pub fn new(url: &str, token: String) -> Result<LibreBooksCollector, DeliveryError> {
        let url = super::peer_url(url, "the feedback collector's").map_err(DeliveryError)?;
        let client = reqwest::Client::builder()
            .user_agent(concat!(
                "LibreBooks/",
                env!("CARGO_PKG_VERSION"),
                " (feedback)"
            ))
            .timeout(Duration::from_secs(60))
            .connect_timeout(Duration::from_secs(20))
            // A redirect could carry the token somewhere else.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| DeliveryError(format!("the HTTP client: {e}")))?;
        Ok(LibreBooksCollector {
            client,
            ingest_url: format!(
                "{}/api/v1/feedback/ingest",
                url.as_str().trim_end_matches('/')
            ),
            token,
        })
    }
}

impl Collector for LibreBooksCollector {
    async fn deliver(&self, item: &Forwarded) -> Result<(), DeliveryError> {
        let res = self
            .client
            .post(&self.ingest_url)
            .bearer_auth(&self.token)
            .json(item)
            .send()
            .await
            .map_err(|e| DeliveryError(format!("couldn't reach the collector: {e}")))?;
        let status = res.status();
        if status.is_success() {
            return Ok(());
        }
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err(DeliveryError(
                "the collector refused this server's token; mint a new source token there \
                 (librebooks feedback source add) and save it here (librebooks feedback forward set)"
                    .into(),
            ));
        }
        let body: String = res
            .text()
            .await
            .unwrap_or_default()
            .chars()
            .take(300)
            .collect();
        Err(DeliveryError(format!(
            "the collector answered {status}: {body}"
        )))
    }
}

/// What one pass of the forwarder did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ForwardReport {
    pub sent: usize,
    pub failed: usize,
}

/// Send what's due to `collector`, recording each outcome.
pub async fn forward_due(
    store: &FeedbackStore,
    collector: &impl Collector,
) -> ApiResult<ForwardReport> {
    let s = store.clone();
    let due = tokio::task::spawn_blocking(move || s.due(Timestamp::now(), BATCH)).await??;
    let mut report = ForwardReport::default();
    for out in due {
        let result = collector.deliver(&out.item).await;
        let s = store.clone();
        let ok = result.is_ok();
        tokio::task::spawn_blocking(move || match result {
            Ok(()) => s.mark_sent(out.id, Timestamp::now()),
            Err(e) => s.mark_failed(out.id, &e.0, Timestamp::now()),
        })
        .await??;
        if ok {
            report.sent += 1;
        } else {
            report.failed += 1;
            // The collector is probably down: leave the rest for later.
            break;
        }
    }
    Ok(report)
}

/// One pass with the configured collector, if feedback is on and one is.
pub async fn forward_once(state: &AppState) -> ApiResult<ForwardReport> {
    let settings = state.ops.settings().feedback;
    let (true, Some(fwd)) = (settings.enabled, settings.forward) else {
        return Ok(ForwardReport::default());
    };
    let store = store(state)?;
    let token = state
        .ops
        .secrets
        .resolve(&fwd.token_ref)
        .map_err(|e| ApiError::invalid(format!("the feedback collector's token: {e}")))?;
    let collector = LibreBooksCollector::new(&fwd.url, token.expose_secret().trim().to_owned())
        .map_err(|e| ApiError::invalid(e.0))?;
    forward_due(&store, &collector).await
}

/// Forward due feedback to the collector until `stop` turns true. [`super::start`]
/// runs it for `librebooks serve`; the desktop app runs it on its own.
pub async fn forward_loop(state: AppState, mut stop: watch::Receiver<bool>) {
    let mut wait = FIRST_FORWARD;
    loop {
        tokio::select! {
            stopping = super::nap(wait, &mut stop) => if stopping { break },
            () = state.ops.feedback.wake.notified() => {}
        }
        wait = FORWARD_EVERY;
        match forward_once(&state).await {
            Ok(r) if r.sent > 0 || r.failed > 0 => {
                tracing::info!(sent = r.sent, failed = r.failed, "forwarded feedback");
            }
            Ok(_) => {}
            Err(e) => tracing::warn!(error = %e.message, "couldn't forward feedback"),
        }
    }
}

/// Mark the feedback whose fix tags `releases`' notes list, with the first
/// release that lists each. Answers how many were marked.
pub fn apply_release_notes(store: &FeedbackStore, releases: &[GhRelease]) -> ApiResult<usize> {
    let mut published: Vec<(lb_update::Version, &GhRelease)> = releases
        .iter()
        .filter(|r| !r.draft)
        .filter_map(|r| feed::tag_version(&r.tag_name).map(|v| (v, r)))
        .collect();
    published.sort_by(|a, b| a.0.cmp(&b.0));
    let fixes = lb_feedback::fixes::first_fixes(
        published
            .iter()
            .map(|(_, r)| (r.tag_name.as_str(), r.body.as_deref().unwrap_or(""))),
    );
    let mut marked = 0;
    for (id, tag) in store.unfixed_tags()? {
        if let Some(release) = fixes.get(&tag) {
            store.set_fixed_in(id, release)?;
            marked += 1;
        }
    }
    Ok(marked)
}

/// Read the release list and mark what it says is fixed.
pub async fn check_fixes(state: &AppState) -> ApiResult<usize> {
    let store = store(state)?;
    let s = store.clone();
    if tokio::task::spawn_blocking(move || s.unfixed_tags())
        .await??
        .is_empty()
    {
        return Ok(0);
    }
    let releases = fetch_releases(&FeedSource::default())
        .await
        .map_err(ApiError::internal)?;
    tokio::task::spawn_blocking(move || apply_release_notes(&store, &releases)).await?
}

async fn fetch_releases(source: &FeedSource) -> Result<Vec<GhRelease>, String> {
    let client = reqwest::Client::builder()
        .user_agent(concat!(
            "LibreBooks/",
            env!("CARGO_PKG_VERSION"),
            " (fix check)"
        ))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("the HTTP client: {e}"))?;
    let res = client
        .get(source.releases_url())
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("couldn't read the release list: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("the release list answered {}", res.status()));
    }
    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("couldn't read the release list: {e}"))?;
    if bytes.len() > RELEASES_LIMIT {
        return Err("the release list is too large".into());
    }
    feed::parse_releases(&bytes).map_err(|e| format!("the release list is unreadable: {e}"))
}

/// Check release notes for fixed feedback once a day until `stop` turns true.
/// Run like [`forward_loop`].
pub async fn fix_loop(state: AppState, mut stop: watch::Receiver<bool>) {
    let mut wait = FIRST_FIX_CHECK;
    loop {
        if super::nap(wait, &mut stop).await {
            break;
        }
        wait = FIX_EVERY;
        let settings = state.ops.settings();
        if !settings.feedback.enabled || !settings.updates.check {
            continue;
        }
        match check_fixes(&state).await {
            Ok(0) => {}
            Ok(n) => tracing::info!(fixed = n, "release notes say feedback was fixed"),
            Err(e) => tracing::warn!(error = %e.message, "couldn't check feedback for fixes"),
        }
    }
}

#[cfg(test)]
mod tests {
    use lb_feedback::{Author, FeedbackContext, Submission};

    use super::*;

    fn release(tag: &str, notes: &str) -> GhRelease {
        serde_json::from_value(serde_json::json!({
            "tag_name": tag,
            "html_url": "https://example.com",
            "body": notes,
        }))
        .unwrap()
    }

    #[test]
    fn release_notes_mark_feedback_fixed_by_the_earliest_release() {
        let store = FeedbackStore::in_memory().unwrap();
        let item = store
            .submit(
                &Submission {
                    author: Author {
                        id: None,
                        name: "This computer".into(),
                    },
                    company: None,
                    comment: "x".into(),
                    context: FeedbackContext::default(),
                    app_version: "0.1.0".into(),
                    screenshot: None,
                },
                Timestamp::now(),
            )
            .unwrap();
        let line = format!("Fixed feedback: {}", item.fix_tag);
        // Newest first, as GitHub lists them.
        let releases = [
            release("v0.1.1", &line),
            release("v0.1.0", &line),
            release("nightly", &line),
        ];
        assert_eq!(apply_release_notes(&store, &releases).unwrap(), 1);
        assert_eq!(
            store.get(item.id).unwrap().unwrap().fixed_in.as_deref(),
            Some("v0.1.0")
        );
        assert_eq!(apply_release_notes(&store, &releases).unwrap(), 0);
    }
}
