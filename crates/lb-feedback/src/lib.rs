//! In-app feedback: what people pointed at and said, kept by the server they
//! said it on, forwarded to a collector, and checked against release notes for
//! a fix.
//!
//! [`FeedbackStore`] is the whole of it: its own SQLite file (`feedback.db` in
//! the data folder, never a company file or the auth database), holding
//!
//! - **feedback**: sent here by people, or forwarded here by other servers
//!   (a *collector* is just a LibreBooks server that accepts forwarded
//!   feedback);
//! - the **outbox**: every piece sent here, waiting to go to the collector if
//!   one is configured. Sending is the server's job (`lb-server`'s
//!   `ops::feedback`); this crate only says what's due and records how it went;
//! - **sources**: the servers allowed to forward here, each with its own
//!   token (`lbf_…`, stored as SHA-256), minted and revoked by name.
//!
//! "Was it fixed?" is in [`fixes`]. Decisions and their reasons:
//! `plans/feedback.md`.

mod error;
pub mod fixes;
mod model;
mod schema;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use jiff::Timestamp;
use lb_core::CompanyId;
use rusqlite::{Connection, OpenFlags, OptionalExtension as _, Row, params};
use serde::Serialize;
use ts_rs::TS;
use uuid::Uuid;

pub use error::{FeedbackError, Result};
pub use fixes::fix_tag;
pub use model::{
    Author, CompanyRef, FeedbackContext, FeedbackItem, FeedbackTarget, FeedbackViewport,
    ForwardState, Forwarded, MAX_COMMENT, MAX_CONTEXT, MAX_SCREENSHOT, NewFeedback, Rect,
    StatusFilter, Submission, decode_png, encode_png,
};

/// The feedback database in the data folder.
pub const FILE: &str = "feedback.db";
/// "LBfb": marks a SQLite file as a LibreBooks feedback database.
pub const APPLICATION_ID: i32 = 0x4C42_6662;
/// Prefix of source tokens (a server's credential for forwarding here).
pub const SOURCE_PREFIX: &str = "lbf_";
/// Longest source name.
const MAX_SOURCE_NAME: usize = 100;

/// Longest wait before retrying a piece of feedback the collector didn't take.
pub const MAX_RETRY: Duration = Duration::from_secs(6 * 60 * 60);

/// A server allowed to forward feedback here (never its token).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[ts(export, rename = "FeedbackSource")]
pub struct SourceInfo {
    pub name: String,
    pub created_at: Timestamp,
    pub revoked_at: Option<Timestamp>,
    pub last_used_at: Option<Timestamp>,
    pub last_used_ip: Option<String>,
}

/// How forwarding is going, overall.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, TS)]
#[ts(export, rename = "FeedbackOutbox")]
pub struct OutboxSummary {
    /// Waiting to be sent.
    pub waiting: u64,
    pub sent: u64,
    pub last_sent_at: Option<Timestamp>,
    /// The newest failure among those waiting.
    pub last_error: Option<String>,
}

/// One piece of feedback due to go to the collector.
#[derive(Clone, Debug, PartialEq)]
pub struct Outgoing {
    pub id: Uuid,
    pub attempts: u32,
    pub item: Forwarded,
}

/// The feedback database. Cheap to clone; clones share one connection.
#[derive(Clone)]
pub struct FeedbackStore {
    inner: Arc<Inner>,
}

struct Inner {
    conn: Mutex<Connection>,
    path: PathBuf,
}

impl std::fmt::Debug for FeedbackStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FeedbackStore")
            .field("path", &self.inner.path)
            .finish_non_exhaustive()
    }
}

impl FeedbackStore {
    /// Open (creating if needed) `feedback.db` in `data_dir`.
    pub fn open_in(data_dir: &Path) -> Result<FeedbackStore> {
        FeedbackStore::open(&data_dir.join(FILE))
    }

    /// Open (creating if needed) the feedback database at `path`, upgrading
    /// its schema if it is from an older LibreBooks.
    pub fn open(path: &Path) -> Result<FeedbackStore> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )?;
        FeedbackStore::from_connection(conn, path)
    }

    /// A feedback database in memory, for tests.
    pub fn in_memory() -> Result<FeedbackStore> {
        FeedbackStore::from_connection(Connection::open_in_memory()?, Path::new(":memory:"))
    }

    fn from_connection(mut conn: Connection, path: &Path) -> Result<FeedbackStore> {
        let app: i32 = conn.query_row("PRAGMA application_id", [], |r| r.get(0))?;
        if app != 0 && app != APPLICATION_ID {
            return Err(FeedbackError::Corrupt(format!(
                "{} isn't a LibreBooks feedback database",
                path.display()
            )));
        }
        if path != Path::new(":memory:") {
            let _: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
        }
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.pragma_update(None, "application_id", APPLICATION_ID)?;
        migrate(&mut conn)?;
        Ok(FeedbackStore {
            inner: Arc::new(Inner {
                conn: Mutex::new(conn),
                path: path.to_owned(),
            }),
        })
    }

    pub fn path(&self) -> &Path {
        &self.inner.path
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.inner
            .conn
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Keep a piece of feedback sent here, and queue it for the collector.
    pub fn submit(&self, s: &Submission, now: Timestamp) -> Result<FeedbackItem> {
        s.validate()?;
        let id = Uuid::new_v4();
        let context = context_json(&s.context)?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO feedback (id, created_at, received_at, author_id, author_name,
                                   company_id, company_name, comment, context, app_version,
                                   screenshot)
             VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id.to_string(),
                ms(now),
                s.author.id,
                s.author.name,
                s.company.as_ref().map(|c| c.id.to_string()),
                s.company.as_ref().map(|c| c.name.clone()),
                s.comment.trim(),
                context,
                s.app_version,
                s.screenshot,
            ],
        )?;
        tx.execute(
            "INSERT INTO outbox (feedback_id, next_at) VALUES (?1, ?2)",
            params![id.to_string(), ms(now)],
        )?;
        let item = get(&tx, id)?.ok_or_else(|| FeedbackError::Corrupt("lost a new row".into()))?;
        tx.commit()?;
        Ok(item)
    }

    /// Keep a piece of feedback another server forwarded, from `source`.
    /// Forwarding it again changes nothing: the answer is the id it was given
    /// the first time, and `false`.
    pub fn ingest(&self, source: &str, f: &Forwarded, now: Timestamp) -> Result<(Uuid, bool)> {
        let screenshot = f.validate()?;
        let context = context_json(&f.context)?;
        let conn = self.conn();
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM feedback WHERE source = ?1 AND origin_id = ?2",
                params![source, f.origin_id.to_string()],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            return Ok((parse_uuid(&id)?, false));
        }
        let id = Uuid::new_v4();
        conn.execute(
            "INSERT INTO feedback (id, created_at, received_at, source, origin_id, author_id,
                                   author_name, company_id, company_name, comment, context,
                                   app_version, screenshot)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id.to_string(),
                ms(f.created_at),
                ms(now),
                source,
                f.origin_id.to_string(),
                f.author.id,
                f.author.name,
                f.company.as_ref().map(|c| c.id.to_string()),
                f.company.as_ref().map(|c| c.name.clone()),
                f.comment.trim(),
                context,
                f.app_version,
                screenshot,
            ],
        )?;
        Ok((id, true))
    }

    /// Feedback, newest first.
    pub fn list(&self, filter: StatusFilter) -> Result<Vec<FeedbackItem>> {
        let cond = match filter {
            StatusFilter::Open => "f.resolved_at IS NULL AND f.fixed_in IS NULL",
            StatusFilter::Resolved => "(f.resolved_at IS NOT NULL OR f.fixed_in IS NOT NULL)",
            StatusFilter::All => "1",
        };
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "{SELECT} WHERE {cond} ORDER BY f.created_at DESC, f.id"
        ))?;
        let rows = stmt.query_map([], item)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .collect()
    }

    /// What one person sent here, newest first. `author` `None` is the
    /// desktop app's own session and open mode, which have no user.
    pub fn list_by(&self, author: Option<&str>) -> Result<Vec<FeedbackItem>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "{SELECT} WHERE f.source IS NULL AND f.author_id IS ?1
             ORDER BY f.created_at DESC, f.id"
        ))?;
        let rows = stmt.query_map([author], item)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .collect()
    }

    pub fn get(&self, id: Uuid) -> Result<Option<FeedbackItem>> {
        get(&self.conn(), id)
    }

    /// The screenshot, if it has one.
    pub fn screenshot(&self, id: Uuid) -> Result<Option<Vec<u8>>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT screenshot FROM feedback WHERE id = ?1",
                [id.to_string()],
                |r| r.get::<_, Option<Vec<u8>>>(0),
            )
            .optional()?
            .flatten())
    }

    /// Mark it dealt with (`by` names who), or, with `None`, open again.
    pub fn set_resolved(&self, id: Uuid, by: Option<&str>, now: Timestamp) -> Result<FeedbackItem> {
        let conn = self.conn();
        let n = match by {
            Some(by) => conn.execute(
                "UPDATE feedback SET resolved_at = ?2, resolved_by = ?3 WHERE id = ?1",
                params![id.to_string(), ms(now), by],
            )?,
            None => conn.execute(
                "UPDATE feedback SET resolved_at = NULL, resolved_by = NULL WHERE id = ?1",
                [id.to_string()],
            )?,
        };
        if n == 0 {
            return Err(not_found(id));
        }
        get(&conn, id)?.ok_or_else(|| not_found(id))
    }

    /// Feedback not yet known to be fixed, with its fix tag, for checking
    /// against release notes.
    pub fn unfixed_tags(&self) -> Result<Vec<(Uuid, String)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id, origin_id FROM feedback WHERE fixed_in IS NULL")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, origin) = row?;
            let id = parse_uuid(&id)?;
            let first = origin.as_deref().map(parse_uuid).transpose()?.unwrap_or(id);
            out.push((id, fix_tag(first)));
        }
        Ok(out)
    }

    /// A release's notes say this is fixed.
    pub fn set_fixed_in(&self, id: Uuid, release: &str) -> Result<()> {
        self.conn().execute(
            "UPDATE feedback SET fixed_in = ?2 WHERE id = ?1 AND fixed_in IS NULL",
            params![id.to_string(), release],
        )?;
        Ok(())
    }

    /// Feedback due to go to the collector, oldest first.
    pub fn due(&self, now: Timestamp, limit: u32) -> Result<Vec<Outgoing>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT f.id, o.attempts, f.created_at, f.author_id, f.author_name, f.company_id,
                    f.company_name, f.comment, f.context, f.app_version, f.screenshot
             FROM outbox o JOIN feedback f ON f.id = o.feedback_id
             WHERE o.sent_at IS NULL AND o.next_at <= ?1
             ORDER BY f.created_at, f.id
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![ms(now), limit], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, u32>(1)?,
                r.get::<_, i64>(2)?,
                author(r, 3)?,
                company(r, 5)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, Option<Vec<u8>>>(10)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, attempts, created, author, company, comment, context, version, shot) = row?;
            let id = parse_uuid(&id)?;
            out.push(Outgoing {
                id,
                attempts,
                item: Forwarded {
                    origin_id: id,
                    created_at: from_ms(created)?,
                    author,
                    company: company?,
                    comment,
                    context: parse_context(&context)?,
                    app_version: version,
                    screenshot_png: shot.as_deref().map(encode_png),
                },
            });
        }
        Ok(out)
    }

    /// The collector has it.
    pub fn mark_sent(&self, id: Uuid, now: Timestamp) -> Result<()> {
        self.conn().execute(
            "UPDATE outbox SET sent_at = ?2, attempts = attempts + 1, last_error = NULL
             WHERE feedback_id = ?1",
            params![id.to_string(), ms(now)],
        )?;
        Ok(())
    }

    /// The collector didn't take it: try again later, waiting longer each
    /// time (a minute, doubling, at most [`MAX_RETRY`]).
    pub fn mark_failed(&self, id: Uuid, error: &str, now: Timestamp) -> Result<()> {
        let conn = self.conn();
        let attempts: u32 = conn
            .query_row(
                "SELECT attempts FROM outbox WHERE feedback_id = ?1",
                [id.to_string()],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| not_found(id))?;
        let wait = Duration::from_secs(60)
            .saturating_mul(1 << attempts.min(16))
            .min(MAX_RETRY);
        conn.execute(
            "UPDATE outbox SET attempts = attempts + 1, last_error = ?2, next_at = ?3
             WHERE feedback_id = ?1",
            params![id.to_string(), error, ms(now) + wait.as_millis() as i64],
        )?;
        Ok(())
    }

    /// Retry everything waiting now (forwarding was just set up or changed).
    pub fn retry_now(&self, now: Timestamp) -> Result<()> {
        self.conn().execute(
            "UPDATE outbox SET next_at = ?1 WHERE sent_at IS NULL",
            [ms(now)],
        )?;
        Ok(())
    }

    pub fn outbox(&self) -> Result<OutboxSummary> {
        let conn = self.conn();
        let (waiting, sent, last_sent): (i64, i64, Option<i64>) = conn.query_row(
            "SELECT count(*) FILTER (WHERE sent_at IS NULL),
                    count(*) FILTER (WHERE sent_at IS NOT NULL),
                    max(sent_at)
             FROM outbox",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let last_error = conn
            .query_row(
                "SELECT last_error FROM outbox
                 WHERE sent_at IS NULL AND last_error IS NOT NULL
                 ORDER BY next_at DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(OutboxSummary {
            waiting: waiting.unsigned_abs(),
            sent: sent.unsigned_abs(),
            last_sent_at: last_sent.map(from_ms).transpose()?,
            last_error,
        })
    }

    /// Allow a server to forward feedback here. Answers its token, which is
    /// shown this once and never stored.
    pub fn add_source(&self, name: &str, now: Timestamp) -> Result<String> {
        let name = name.trim();
        if name.is_empty()
            || name.chars().count() > MAX_SOURCE_NAME
            || name.chars().any(char::is_control)
        {
            return Err(FeedbackError::Invalid(format!(
                "a source needs a name of 1 to {MAX_SOURCE_NAME} characters"
            )));
        }
        let token = lb_auth::secret::new_token::<32>(SOURCE_PREFIX);
        let hash = lb_auth::secret::hash(&token);
        let conn = self.conn();
        let taken: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM source WHERE name = ?1)",
            [name],
            |r| r.get(0),
        )?;
        if taken {
            return Err(FeedbackError::Conflict(format!(
                "there is already a source named {name:?}; revoke it first to replace its token"
            )));
        }
        conn.execute(
            "INSERT INTO source (name, token_hash, created_at) VALUES (?1, ?2, ?3)",
            params![name, hash.as_slice(), ms(now)],
        )?;
        Ok(token)
    }

    pub fn sources(&self) -> Result<Vec<SourceInfo>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT name, created_at, revoked_at, last_used_at, last_used_ip
             FROM source ORDER BY created_at, name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (name, created, revoked, used, ip) = row?;
            out.push(SourceInfo {
                name,
                created_at: from_ms(created)?,
                revoked_at: revoked.map(from_ms).transpose()?,
                last_used_at: used.map(from_ms).transpose()?,
                last_used_ip: ip,
            });
        }
        Ok(out)
    }

    /// Stop accepting feedback from a source. Its feedback stays. The name
    /// is freed for a new token.
    pub fn revoke_source(&self, name: &str) -> Result<()> {
        let n = self
            .conn()
            .execute("DELETE FROM source WHERE name = ?1", [name.trim()])?;
        if n == 0 {
            return Err(FeedbackError::NotFound(format!(
                "there is no source named {name:?}"
            )));
        }
        Ok(())
    }

    /// The source a token belongs to, recording its use; `None` for a token
    /// that isn't (or is no longer) one.
    pub fn check_source(
        &self,
        token: &str,
        ip: Option<&str>,
        now: Timestamp,
    ) -> Result<Option<String>> {
        if !token.trim().starts_with(SOURCE_PREFIX) {
            return Ok(None);
        }
        let hash = lb_auth::secret::hash(token);
        let conn = self.conn();
        let name: Option<String> = conn
            .query_row(
                "SELECT name FROM source WHERE token_hash = ?1 AND revoked_at IS NULL",
                [hash.as_slice()],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(name) = &name {
            conn.execute(
                "UPDATE source SET last_used_at = ?2, last_used_ip = ?3 WHERE name = ?1",
                params![name, ms(now), ip],
            )?;
        }
        Ok(name)
    }
}

fn migrate(conn: &mut Connection) -> Result<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    let known = schema::MIGRATIONS.len() as i64;
    if current > known {
        return Err(FeedbackError::TooNew {
            found: current,
            known,
        });
    }
    for (i, sql) in schema::MIGRATIONS.iter().enumerate().skip(current as usize) {
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        // Another process may have migrated while we waited for the lock.
        let now: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if now > i as i64 {
            continue;
        }
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i as i64 + 1)?;
        tx.commit()?;
    }
    Ok(())
}

const SELECT: &str = "SELECT f.id, f.created_at, f.received_at, f.source, f.origin_id,
        f.author_id, f.author_name, f.company_id, f.company_name, f.comment, f.context,
        f.app_version, f.screenshot IS NOT NULL, f.resolved_at, f.resolved_by, f.fixed_in,
        o.attempts, o.sent_at, o.last_error, o.feedback_id IS NOT NULL
    FROM feedback f LEFT JOIN outbox o ON o.feedback_id = f.id";

fn get(conn: &Connection, id: Uuid) -> Result<Option<FeedbackItem>> {
    conn.query_row(&format!("{SELECT} WHERE f.id = ?1"), [id.to_string()], item)
        .optional()?
        .transpose()
}

/// A row of [`SELECT`]. The outer `Result` is SQLite's; the inner one is a
/// row whose values don't parse.
fn item(r: &Row<'_>) -> rusqlite::Result<Result<FeedbackItem>> {
    let id: String = r.get(0)?;
    let origin: Option<String> = r.get(4)?;
    let context: String = r.get(10)?;
    let author = author(r, 5)?;
    let company = company(r, 7)?;
    let created: i64 = r.get(1)?;
    let received: i64 = r.get(2)?;
    let resolved: Option<i64> = r.get(13)?;
    let sent: Option<i64> = r.get(17)?;
    let in_outbox: bool = r.get(19)?;
    let attempts: Option<u32> = r.get(16)?;
    let last_error: Option<String> = r.get(18)?;
    let source: Option<String> = r.get(3)?;
    let comment: String = r.get(9)?;
    let app_version: String = r.get(11)?;
    let has_screenshot: bool = r.get(12)?;
    let resolved_by: Option<String> = r.get(14)?;
    let fixed_in: Option<String> = r.get(15)?;
    Ok((|| {
        let id = parse_uuid(&id)?;
        let origin_id = origin.as_deref().map(parse_uuid).transpose()?;
        Ok(FeedbackItem {
            id,
            fix_tag: fix_tag(origin_id.unwrap_or(id)),
            created_at: from_ms(created)?,
            received_at: from_ms(received)?,
            source,
            origin_id,
            author,
            company: company?,
            comment,
            context: parse_context(&context)?,
            app_version,
            has_screenshot,
            resolved_at: resolved.map(from_ms).transpose()?,
            resolved_by,
            fixed_in,
            forward: if in_outbox {
                Some(ForwardState {
                    attempts: attempts.unwrap_or(0),
                    sent_at: sent.map(from_ms).transpose()?,
                    last_error,
                })
            } else {
                None
            },
        })
    })())
}

fn author(r: &Row<'_>, at: usize) -> rusqlite::Result<Author> {
    Ok(Author {
        id: r.get(at)?,
        name: r.get(at + 1)?,
    })
}

fn company(r: &Row<'_>, at: usize) -> rusqlite::Result<Result<Option<CompanyRef>>> {
    let id: Option<String> = r.get(at)?;
    let name: Option<String> = r.get(at + 1)?;
    Ok(match id {
        None => Ok(None),
        Some(id) => id
            .parse::<CompanyId>()
            .map(|id| {
                Some(CompanyRef {
                    id,
                    name: name.unwrap_or_default(),
                })
            })
            .map_err(|e| FeedbackError::Corrupt(format!("company id {id:?}: {e}"))),
    })
}

fn context_json(c: &FeedbackContext) -> Result<String> {
    serde_json::to_string(c).map_err(|e| FeedbackError::Invalid(format!("the context: {e}")))
}

fn parse_context(s: &str) -> Result<FeedbackContext> {
    serde_json::from_str(s).map_err(|e| FeedbackError::Corrupt(format!("a context: {e}")))
}

fn parse_uuid(s: &str) -> Result<Uuid> {
    Uuid::parse_str(s).map_err(|e| FeedbackError::Corrupt(format!("id {s:?}: {e}")))
}

fn not_found(id: Uuid) -> FeedbackError {
    FeedbackError::NotFound(format!("there is no feedback {id}"))
}

fn ms(t: Timestamp) -> i64 {
    t.as_millisecond()
}

fn from_ms(ms: i64) -> Result<Timestamp> {
    Timestamp::from_millisecond(ms).map_err(|e| FeedbackError::Corrupt(format!("a time: {e}")))
}

#[cfg(test)]
mod tests;
