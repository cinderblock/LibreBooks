//! Customer jobs LibreHours asks for.
//!
//! LibreHours lets people create a job on the spot while tracking. The books
//! own the job list, so that's a request: created at once when the company
//! allows it (`ExchangeSettings::allow_job_create`), otherwise kept for
//! someone in Books to create or turn down. Asking again with the same
//! request id answers with what happened the first time.

use lb_core::{Entity, EntityKind};
use lb_store::{Books, Result, StoreError, Writer, codec, entities};
use rusqlite::{OptionalExtension as _, params};

use crate::apply::Sender;
use crate::proto::{JobRequest, JobResult};

/// Longest job name (QuickBooks' limit).
pub const MAX_JOB_NAME: usize = 41;

/// Answer a batch of job requests.
pub fn request_jobs(
    books: &Books,
    sender: &Sender,
    allow_create: bool,
    requests: &[JobRequest],
) -> Vec<JobResult> {
    let actor = sender.actor();
    requests
        .iter()
        .map(|req| {
            match books.write(&actor, |w| one(w, sender, allow_create, req)) {
                Ok(r) => r,
                Err(StoreError::Duplicate { name, .. }) => JobResult::Refused {
                    request_id: req.request_id,
                    message: format!(
                        "\"{name}\" already exists in the books; link to it instead"
                    ),
                },
                Err(e @ StoreError::Invalid(_)) => JobResult::Refused {
                    request_id: req.request_id,
                    message: e.to_string(),
                },
                Err(e) => {
                    tracing::warn!(request = %req.request_id, error = %e, "couldn't take a job request");
                    JobResult::Pending {
                        request_id: req.request_id,
                    }
                }
            }
        })
        .collect()
}

fn one(
    w: &mut Writer<'_>,
    sender: &Sender,
    allow_create: bool,
    req: &JobRequest,
) -> Result<JobResult> {
    let id = req.request_id;
    let earlier: Option<(String, Option<String>, Option<String>, String)> =
        w.tx.query_row(
            "SELECT state, entity_id, message, hours_instance FROM hours_job_request
             WHERE request_id = ?1",
            [id.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    if let Some((state, entity, message, instance)) = earlier {
        if instance != sender.hours_instance {
            return Ok(JobResult::Refused {
                request_id: id,
                message: "another LibreHours already made this request".to_owned(),
            });
        }
        return Ok(match (state.as_str(), entity) {
            ("created", Some(e)) => JobResult::Created {
                request_id: id,
                id: codec::parse_id(&e)?,
            },
            ("refused", _) => JobResult::Refused {
                request_id: id,
                message: message.unwrap_or_else(|| "turned down in the books".to_owned()),
            },
            _ => JobResult::Pending { request_id: id },
        });
    }

    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > MAX_JOB_NAME {
        return Ok(JobResult::Refused {
            request_id: id,
            message: format!("a job's name is 1 to {MAX_JOB_NAME} characters"),
        });
    }
    if let Some(parent) = req.parent
        && !matches!(entities::find(&w.tx, parent)?, Some(e) if e.kind == EntityKind::Customer)
    {
        return Ok(JobResult::Refused {
            request_id: id,
            message: format!("{parent} isn't a customer or job in the books"),
        });
    }

    let (state, entity) = if allow_create {
        let mut job = Entity::blank(EntityKind::Customer, name);
        job.parent_id = req.parent;
        let saved = entities::save(w, job)?;
        ("created", Some(saved.id))
    } else {
        ("pending", None)
    };
    w.tx.execute(
        "INSERT INTO hours_job_request (request_id, hours_instance, name, parent_id, state,
                                        entity_id, created_at, decided_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, CASE WHEN ?5 = 'created' THEN ?7 END)",
        params![
            id.to_string(),
            sender.hours_instance,
            name,
            req.parent.map(|p| p.to_string()),
            state,
            entity.map(|e| e.to_string()),
            lb_store::now(),
        ],
    )?;
    Ok(match entity {
        Some(e) => JobResult::Created {
            request_id: id,
            id: e,
        },
        None => JobResult::Pending { request_id: id },
    })
}
