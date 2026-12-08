//! What a piece of feedback is: what the person said, what they pointed at,
//! and what became of it.

use jiff::Timestamp;
use lb_core::CompanyId;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use crate::error::{FeedbackError, Result};

/// Longest comment, in characters.
pub const MAX_COMMENT: usize = 10_000;
/// Largest screenshot, in bytes (a PNG).
pub const MAX_SCREENSHOT: usize = 4 * 1024 * 1024;
/// Largest context, as JSON.
pub const MAX_CONTEXT: usize = 16 * 1024;

/// Where on the page, in CSS pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, rename = "FeedbackRect")]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The element the person pointed at.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeedbackTarget {
    /// A CSS path to it from the window it's in (or the page).
    pub selector: String,
    /// Its tag name, lower case (`button`).
    pub tag: String,
    /// Its ARIA role, explicit or implied.
    #[serde(default)]
    #[ts(optional)]
    pub role: Option<String>,
    /// Its accessible name: what a screen reader would call it.
    #[serde(default)]
    #[ts(optional)]
    pub name: Option<String>,
    /// The text in it, shortened.
    #[serde(default)]
    #[ts(optional)]
    pub text: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub test_id: Option<String>,
    pub rect: Rect,
}

/// The size of the browser window.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeedbackViewport {
    pub width: f64,
    pub height: f64,
    /// Device pixels per CSS pixel.
    pub scale: f64,
}

/// Where the person was and what they pointed at.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FeedbackContext {
    /// The page's path and query.
    pub route: String,
    /// The window it's in (its title), when it's in one.
    #[serde(default)]
    #[ts(optional)]
    pub window: Option<String>,
    /// What they pointed at; absent for feedback about the whole page.
    #[serde(default)]
    #[ts(optional)]
    pub target: Option<FeedbackTarget>,
    pub viewport: FeedbackViewport,
    /// `desktop` or `mobile`.
    pub shell: String,
    /// `one_window` or `multiple_windows` (the desktop shell's View menu).
    #[serde(default)]
    #[ts(optional)]
    pub layout: Option<String>,
    /// `light` or `dark`.
    pub theme: String,
    pub user_agent: String,
    /// The web UI's own version, which can trail the server's while a page
    /// from before an update is still open.
    pub ui_version: String,
}

/// What the web UI sends (`POST /feedback`).
#[derive(Clone, Debug, PartialEq, Deserialize, TS)]
#[ts(export)]
pub struct NewFeedback {
    pub comment: String,
    /// The company the person had open.
    #[serde(default)]
    #[ts(optional)]
    pub company_id: Option<CompanyId>,
    pub context: FeedbackContext,
    /// A PNG, base64 (standard alphabet). Absent when they unticked it.
    #[serde(default)]
    #[ts(optional)]
    pub screenshot_png: Option<String>,
}

/// Who sent it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "FeedbackAuthor")]
pub struct Author {
    /// Their user id on the server they sent it from; `None` for the desktop
    /// app's own session ("This computer") and open mode.
    pub id: Option<String>,
    pub name: String,
}

/// The company they had open.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "FeedbackCompany")]
pub struct CompanyRef {
    pub id: CompanyId,
    pub name: String,
}

/// A piece of feedback to keep, as the server makes it from a [`NewFeedback`].
#[derive(Clone, Debug, PartialEq)]
pub struct Submission {
    pub author: Author,
    pub company: Option<CompanyRef>,
    pub comment: String,
    pub context: FeedbackContext,
    /// The server's version.
    pub app_version: String,
    pub screenshot: Option<Vec<u8>>,
}

/// A piece of feedback as one server sends it to another
/// (`POST /feedback/ingest`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Forwarded {
    /// Its id on the server it was sent to first.
    pub origin_id: Uuid,
    pub created_at: Timestamp,
    pub author: Author,
    pub company: Option<CompanyRef>,
    pub comment: String,
    pub context: FeedbackContext,
    pub app_version: String,
    /// base64 (standard alphabet).
    #[serde(default)]
    pub screenshot_png: Option<String>,
}

/// How forwarding it to the collector is going.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct ForwardState {
    pub attempts: u32,
    pub sent_at: Option<Timestamp>,
    pub last_error: Option<String>,
}

/// A piece of feedback, as listed (the screenshot is fetched on its own).
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[ts(export)]
pub struct FeedbackItem {
    pub id: Uuid,
    /// What release notes name it by when it's fixed ([`crate::fix_tag`]).
    pub fix_tag: String,
    pub created_at: Timestamp,
    pub received_at: Timestamp,
    /// The server that forwarded it here (its source name); `None` if it was
    /// sent here.
    pub source: Option<String>,
    /// Its id on that server.
    pub origin_id: Option<Uuid>,
    pub author: Author,
    pub company: Option<CompanyRef>,
    pub comment: String,
    pub context: FeedbackContext,
    pub app_version: String,
    pub has_screenshot: bool,
    pub resolved_at: Option<Timestamp>,
    pub resolved_by: Option<String>,
    /// The release whose notes say it's fixed (its tag).
    pub fixed_in: Option<String>,
    /// Forwarding, for feedback sent here; `None` for feedback forwarded here.
    pub forward: Option<ForwardState>,
}

/// Which feedback to list.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, rename = "FeedbackStatusFilter")]
pub enum StatusFilter {
    /// Neither resolved nor fixed.
    #[default]
    Open,
    Resolved,
    All,
}

impl NewFeedback {
    /// Check sizes, and decode the screenshot.
    pub fn screenshot_bytes(&self) -> Result<Option<Vec<u8>>> {
        self.screenshot_png.as_deref().map(decode_png).transpose()
    }
}

/// Decode a base64 PNG, checking its size and that it is one.
pub fn decode_png(b64: &str) -> Result<Vec<u8>> {
    use base64::Engine as _;
    // base64 is 4/3 the size: refuse before decoding something huge.
    if b64.len() > MAX_SCREENSHOT / 3 * 4 + 4 {
        return Err(FeedbackError::Invalid(format!(
            "the screenshot is larger than {} MB",
            MAX_SCREENSHOT / 1024 / 1024
        )));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| FeedbackError::Invalid(format!("the screenshot isn't base64: {e}")))?;
    check_png(&bytes)?;
    Ok(bytes)
}

/// The base64 of a PNG, for sending.
pub fn encode_png(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn check_png(bytes: &[u8]) -> Result<()> {
    const MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() > MAX_SCREENSHOT {
        return Err(FeedbackError::Invalid(format!(
            "the screenshot is larger than {} MB",
            MAX_SCREENSHOT / 1024 / 1024
        )));
    }
    if !bytes.starts_with(MAGIC) {
        return Err(FeedbackError::Invalid("the screenshot isn't a PNG".into()));
    }
    Ok(())
}

impl Submission {
    /// Refuse what can't be kept: an empty or huge comment, a huge context, a
    /// screenshot that isn't a PNG.
    pub fn validate(&self) -> Result<()> {
        validate_parts(&self.comment, &self.context, self.screenshot.as_deref())
    }
}

impl Forwarded {
    pub fn validate(&self) -> Result<Option<Vec<u8>>> {
        let shot = self.screenshot_png.as_deref().map(decode_png).transpose()?;
        validate_parts(&self.comment, &self.context, shot.as_deref())?;
        Ok(shot)
    }
}

fn validate_parts(comment: &str, context: &FeedbackContext, shot: Option<&[u8]>) -> Result<()> {
    if comment.trim().is_empty() {
        return Err(FeedbackError::Invalid("say what you think first".into()));
    }
    if comment.chars().count() > MAX_COMMENT {
        return Err(FeedbackError::Invalid(format!(
            "feedback is at most {MAX_COMMENT} characters"
        )));
    }
    let json = serde_json::to_string(context)
        .map_err(|e| FeedbackError::Invalid(format!("the context: {e}")))?;
    if json.len() > MAX_CONTEXT {
        return Err(FeedbackError::Invalid(format!(
            "the context is larger than {} KB",
            MAX_CONTEXT / 1024
        )));
    }
    if let Some(shot) = shot {
        check_png(shot)?;
    }
    Ok(())
}
