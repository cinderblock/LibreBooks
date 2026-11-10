//! Integration tokens: credentials for another program, not a person.
//!
//! A person signs in with a passkey or device key and gets a session; a
//! program that LibreBooks trusts with one narrow job (LibreHours sending
//! hours, first) gets an **integration token** instead. It is a different kind
//! of credential on purpose:
//!
//! - It names one **company** and one **scope** ([`IntegrationScope`]), and
//!   checking it answers an [`IntegrationPrincipal`], never a [`Principal`].
//!   Every route that serves people takes a `Principal`, so an integration
//!   token can't open them: it isn't a weaker session, it's not a session.
//! - It has its own prefix (`lbi_`), which [`AuthStore::validate_session`]
//!   refuses, and which secret scanners and people can recognise in a paste.
//! - It belongs to no user, so it has no role and is never an admin: nothing
//!   it does can pass the closing date.
//!
//! Tokens are 256-bit random, shown once and stored as SHA-256 (see
//! [`crate::secret`]). They don't expire unless minted with a lifetime. They
//! are rotated by minting a second one, moving the program over, and revoking
//! the first, so a company can hold a few at once. Each remembers when, and
//! from where, it was last used.
//!
//! Minting, listing and revoking need `AdminBooks` in the company: wiring a
//! program into the books is administering them.

use std::fmt;
use std::time::Duration;

use jiff::Timestamp;
use lb_core::{CompanyId, UserId};
use rusqlite::{OptionalExtension as _, params};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::clock::{add, dur_ms, from_ms, ms, opt_from_ms};
use crate::error::{AuthError, Result};
use crate::model::{ClientInfo, IntegrationTokenId, Principal};
use crate::perm::Permission;
use crate::{AuthStore, secret, users};

/// Most live tokens one company may hold for one scope. Enough to rotate
/// (old and new side by side) with room for a mistake; few enough that a
/// forgotten pile can't grow.
pub const MAX_LIVE_PER_SCOPE: i64 = 5;

/// Longest token name.
const MAX_NAME: usize = 100;

/// What an integration token may do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum IntegrationScope {
    /// LibreHours' exchange endpoints (`/c/{company}/hours/*`): read the lists
    /// time is booked against, and send TimeTracking. Nothing else.
    Hours,
}

impl IntegrationScope {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            IntegrationScope::Hours => "hours",
        }
    }
}

impl std::str::FromStr for IntegrationScope {
    type Err = AuthError;
    fn from_str(s: &str) -> Result<IntegrationScope> {
        match s {
            "hours" => Ok(IntegrationScope::Hours),
            _ => Err(AuthError::Corrupt(format!(
                "unknown integration scope {s:?}"
            ))),
        }
    }
}

/// What an admin asks for when minting (`POST /c/{company}/integration-tokens`).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, TS)]
#[ts(export)]
pub struct NewIntegrationToken {
    pub scope: IntegrationScope,
    /// What it's for, as the admin will recognise it in the list
    /// ("LibreHours at time.example.com").
    pub name: String,
    /// Days until it stops working; absent for no expiry.
    #[ts(optional)]
    pub ttl_days: Option<u32>,
}

/// A token as listed (never the secret).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct IntegrationTokenInfo {
    pub id: IntegrationTokenId,
    pub company_id: CompanyId,
    pub scope: IntegrationScope,
    pub name: String,
    /// Who minted it; `None` if that person has since been deleted.
    pub created_by: Option<UserId>,
    pub created_at: Timestamp,
    pub expires_at: Option<Timestamp>,
    pub last_used_at: Option<Timestamp>,
    /// The address it was last used from, as the server saw it.
    pub last_used_ip: Option<String>,
}

/// A freshly minted token. `token` is the secret, returned exactly once and
/// never stored. Its `Debug` hides it.
#[derive(Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct MintedIntegrationToken {
    pub token: String,
    pub info: IntegrationTokenInfo,
}

impl fmt::Debug for MintedIntegrationToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MintedIntegrationToken")
            .field("token", &"<secret>")
            .field("info", &self.info)
            .finish()
    }
}

/// The program making a request, once its token checked out. Not a
/// [`Principal`]: it can't be handed to anything that serves people.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IntegrationPrincipal {
    pub token_id: IntegrationTokenId,
    pub company_id: CompanyId,
    pub scope: IntegrationScope,
    /// The token's name, for audit trails and logs.
    pub name: String,
}

impl IntegrationPrincipal {
    /// `Ok` if this token is for `scope` in `company`. A token for another
    /// company is answered as if it didn't exist (`Unauthenticated`), so a
    /// program can't learn which companies a server holds.
    pub fn require(&self, company: CompanyId, scope: IntegrationScope) -> Result<()> {
        if self.company_id == company && self.scope == scope {
            Ok(())
        } else {
            Err(AuthError::Unauthenticated)
        }
    }
}

fn info_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<RawInfo> {
    Ok(RawInfo {
        id: r.get(0)?,
        company_id: r.get(1)?,
        scope: r.get(2)?,
        name: r.get(3)?,
        created_by: r.get(4)?,
        created_at: r.get(5)?,
        expires_at: r.get(6)?,
        last_used_at: r.get(7)?,
        last_used_ip: r.get(8)?,
    })
}

const INFO_COLUMNS: &str = "id, company_id, scope, name, created_by, created_at, expires_at,
                            last_used_at, last_used_ip";

struct RawInfo {
    id: String,
    company_id: String,
    scope: String,
    name: String,
    created_by: Option<String>,
    created_at: i64,
    expires_at: Option<i64>,
    last_used_at: Option<i64>,
    last_used_ip: Option<String>,
}

impl RawInfo {
    fn parse(self) -> Result<IntegrationTokenInfo> {
        Ok(IntegrationTokenInfo {
            id: self
                .id
                .parse()
                .map_err(|_| AuthError::Corrupt(format!("bad token id {:?}", self.id)))?,
            company_id: parse_company(&self.company_id)?,
            scope: self.scope.parse()?,
            name: self.name,
            created_by: self
                .created_by
                .as_deref()
                .map(users::parse_user_id)
                .transpose()?,
            created_at: from_ms(self.created_at),
            expires_at: opt_from_ms(self.expires_at),
            last_used_at: opt_from_ms(self.last_used_at),
            last_used_ip: self.last_used_ip,
        })
    }
}

fn parse_company(s: &str) -> Result<CompanyId> {
    s.parse()
        .map_err(|_| AuthError::Corrupt(format!("bad company id {s:?}")))
}

fn clean_name(name: &str) -> Result<String> {
    let name: String = name
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_NAME)
        .collect();
    if name.is_empty() {
        return Err(AuthError::Invalid(
            "give the token a name, so you'll know what it's for".to_owned(),
        ));
    }
    Ok(name)
}

impl AuthStore {
    /// Mint a token for `company`. Needs `AdminBooks` there. The secret is in
    /// the answer and nowhere else.
    pub fn create_integration_token(
        &self,
        by: &Principal,
        company: CompanyId,
        new: &NewIntegrationToken,
    ) -> Result<MintedIntegrationToken> {
        self.authorize_company(by, company, Permission::AdminBooks)?;
        let name = clean_name(&new.name)?;
        let now = self.now();
        let expires_at = match new.ttl_days {
            Some(0) => {
                return Err(AuthError::Invalid(
                    "a token's lifetime is at least one day".to_owned(),
                ));
            }
            Some(days) => Some(add(now, Duration::from_secs(u64::from(days) * 86_400))),
            None => None,
        };
        let token = secret::new_token::<32>(secret::INTEGRATION_PREFIX);
        let id = IntegrationTokenId::new();
        self.write(|tx| {
            let live: i64 = tx.query_row(
                "SELECT count(*) FROM integration_token
                 WHERE company_id = ?1 AND scope = ?2 AND revoked_at IS NULL
                   AND (expires_at IS NULL OR expires_at > ?3)",
                params![company.to_string(), new.scope.as_str(), ms(now)],
                |r| r.get(0),
            )?;
            if live >= MAX_LIVE_PER_SCOPE {
                return Err(AuthError::Conflict(format!(
                    "this company already has {live} tokens for this; revoke one you no longer use first"
                )));
            }
            tx.execute(
                "INSERT INTO integration_token
                     (id, token_hash, company_id, scope, name, created_by, created_at, expires_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id.to_string(),
                    secret::hash(&token).as_slice(),
                    company.to_string(),
                    new.scope.as_str(),
                    name,
                    by.user_id.to_string(),
                    ms(now),
                    expires_at.map(ms),
                ],
            )?;
            Ok(())
        })?;
        Ok(MintedIntegrationToken {
            token,
            info: IntegrationTokenInfo {
                id,
                company_id: company,
                scope: new.scope,
                name,
                created_by: Some(by.user_id),
                created_at: from_ms(ms(now)),
                expires_at: expires_at.map(|t| from_ms(ms(t))),
                last_used_at: None,
                last_used_ip: None,
            },
        })
    }

    /// `company`'s tokens that still work, newest first. Needs `AdminBooks`.
    pub fn list_integration_tokens(
        &self,
        by: &Principal,
        company: CompanyId,
    ) -> Result<Vec<IntegrationTokenInfo>> {
        self.authorize_company(by, company, Permission::AdminBooks)?;
        let now = ms(self.now());
        self.read(|c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {INFO_COLUMNS} FROM integration_token
                 WHERE company_id = ?1 AND revoked_at IS NULL
                   AND (expires_at IS NULL OR expires_at > ?2)
                 ORDER BY created_at DESC, id DESC"
            ))?;
            let rows = stmt.query_map(params![company.to_string(), now], info_from_row)?;
            rows.map(|r| r?.parse()).collect()
        })
    }

    /// Stop a token working, at once. Needs `AdminBooks` in its company. A
    /// token of another company is `NotFound`, as is one already revoked.
    pub fn revoke_integration_token(
        &self,
        by: &Principal,
        company: CompanyId,
        id: IntegrationTokenId,
    ) -> Result<()> {
        self.authorize_company(by, company, Permission::AdminBooks)?;
        let now = ms(self.now());
        self.write(|tx| {
            let changed = tx.execute(
                "UPDATE integration_token SET revoked_at = ?3, revoked_by = ?4
                 WHERE id = ?1 AND company_id = ?2 AND revoked_at IS NULL",
                params![
                    id.to_string(),
                    company.to_string(),
                    now,
                    by.user_id.to_string()
                ],
            )?;
            if changed == 0 {
                return Err(AuthError::NotFound {
                    kind: "integration token",
                    id: id.to_string(),
                });
            }
            Ok(())
        })
    }

    /// Check an integration token (the `Authorization: Bearer` value) and say
    /// which program it is. Every failure is `Unauthenticated`, and failures
    /// count against `client`'s rate limit like a wrong password would, so a
    /// token can't be guessed by asking.
    pub fn validate_integration_token(
        &self,
        token: &str,
        client: &ClientInfo,
    ) -> Result<IntegrationPrincipal> {
        self.guarded(client, || self.check_integration_token(token, client))
    }

    fn check_integration_token(
        &self,
        token: &str,
        client: &ClientInfo,
    ) -> Result<IntegrationPrincipal> {
        let token = token.trim();
        if !token.starts_with(secret::INTEGRATION_PREFIX) {
            return Err(AuthError::Unauthenticated);
        }
        let now = ms(self.now());
        let hash = secret::hash(token);
        let row = self.read(|c| {
            Ok(c.query_row(
                &format!(
                    "SELECT {INFO_COLUMNS}, revoked_at FROM integration_token WHERE token_hash = ?1"
                ),
                [hash.as_slice()],
                |r| Ok((info_from_row(r)?, r.get::<_, Option<i64>>(9)?)),
            )
            .optional()?)
        })?;
        let Some((raw, None)) = row else {
            return Err(AuthError::Unauthenticated);
        };
        if raw.expires_at.is_some_and(|e| now >= e) {
            return Err(AuthError::Unauthenticated);
        }
        let ip = client.ip.map(|ip| ip.to_string());
        let stale = raw
            .last_used_at
            .is_none_or(|t| now - t >= dur_ms(self.inner.config.touch_interval));
        if stale || ip != raw.last_used_ip {
            self.write(|tx| {
                tx.execute(
                    "UPDATE integration_token SET last_used_at = ?2, last_used_ip = ?3
                     WHERE id = ?1",
                    params![raw.id, now, ip],
                )?;
                Ok(())
            })?;
        }
        let info = raw.parse()?;
        Ok(IntegrationPrincipal {
            token_id: info.id,
            company_id: info.company_id,
            scope: info.scope,
            name: info.name,
        })
    }
}
