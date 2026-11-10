//! A company's LibreHours pairing, kept in the company file
//! (`setting` key `hours.exchange`).
//!
//! The pairing names one LibreHours instance. It is set the first time a
//! LibreHours introduces itself, or by an admin, and after that every
//! message must come from that instance: a credential pasted into the wrong
//! LibreHours is refused rather than mixing two businesses' time.

use lb_store::{Books, Result, StoreError, Writer, company};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

const KEY: &str = "hours.exchange";

/// Who opens the conversation (`plans/librehours-integration.md`, decision 2).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, rename = "HoursMode")]
pub enum Mode {
    /// LibreHours sends to the books (it needs the books reachable).
    #[default]
    Push,
    /// The books ask LibreHours (nothing reaches into the books).
    Pull,
    /// Both: push for speed, pull to catch up.
    Both,
}

impl Mode {
    pub fn pushes(self) -> bool {
        matches!(self, Mode::Push | Mode::Both)
    }
    pub fn pulls(self) -> bool {
        matches!(self, Mode::Pull | Mode::Both)
    }
}

/// The pairing and how it works.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, rename = "HoursExchangeSettings")]
pub struct ExchangeSettings {
    /// Off: nothing is exchanged, whatever else is set.
    pub enabled: bool,
    #[serde(default)]
    pub mode: Mode,
    /// The paired LibreHours (its instance id). `None` until one introduces
    /// itself or an admin sets it.
    #[serde(default)]
    pub hours_instance: Option<String>,
    /// Pull: LibreHours' address (`https://time.example.com`).
    #[serde(default)]
    pub hours_url: Option<String>,
    /// Pull: where LibreHours' exchange key is (`secret:hours.<company>.key`).
    #[serde(default)]
    pub key_ref: Option<String>,
    /// Create customer jobs LibreHours asks for, rather than waiting for
    /// someone here.
    #[serde(default)]
    pub allow_job_create: bool,
}

pub fn load(books: &Books) -> Result<ExchangeSettings> {
    books.read(|c| {
        company::setting(c, KEY)?
            .map(|s| serde_json::from_str(&s).map_err(StoreError::from))
            .transpose()
            .map(Option::unwrap_or_default)
    })
}

pub fn save(w: &mut Writer<'_>, settings: &ExchangeSettings) -> Result<()> {
    company::set_setting(w, KEY, &serde_json::to_string(settings)?)
}

/// Bind the pairing to `instance` if it isn't bound yet. `Ok(true)` if
/// `instance` is (now) the paired one, `Ok(false)` if another one is.
pub fn pair(w: &mut Writer<'_>, instance: &str) -> Result<bool> {
    let mut s: ExchangeSettings = company::setting(&w.tx, KEY)?
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or_default();
    if let Some(i) = s.hours_instance.as_deref() {
        return Ok(i == instance);
    }
    s.hours_instance = Some(instance.to_owned());
    save(w, &s)?;
    Ok(true)
}
