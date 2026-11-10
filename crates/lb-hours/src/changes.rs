//! The books' own edits to LibreHours' time, going the other way.
//!
//! Nothing is queued: a Books change is any linked transaction saved (or
//! deleted, or voided) since the link last looked, worked out from the
//! tables each time ([`crate::link::observe`]). LibreHours answers each one
//! with an [`Outcome`]; [`acknowledge`] records the answers, and a change
//! stays pending until it has one.

use lb_store::{Books, Result};

use crate::apply::Sender;
use crate::link;
use crate::proto::{HoursRecord, MAX_BATCH, Outcome};

/// Books changes LibreHours hasn't answered yet, oldest first, at most
/// `limit` (and never more than [`MAX_BATCH`]).
pub fn pending(books: &Books, sender: &Sender, limit: usize) -> Result<Vec<HoursRecord>> {
    let limit = limit.clamp(1, MAX_BATCH);
    books.write(&sender.actor(), |w| {
        let mut out = Vec::new();
        for mut l in link::maybe_pending(&w.tx, &sender.hours_instance)? {
            let txn = link::observe(&w.tx, &mut l)?;
            link::put(w, &l)?;
            if l.books_rev > l.acked_books_rev && out.len() < limit {
                let mut r = link::record_of(&l, txn.as_ref())?;
                if let Some(t) = &txn {
                    r.detail = link::who_changed(&w.tx, t.id)?;
                }
                out.push(r);
            }
        }
        Ok(out)
    })
}

/// LibreHours' answers to Books changes. An answer about anything but the
/// books' latest change to an entry still counts for that change, so a
/// later change is sent again rather than lost. Answers for entries this
/// LibreHours doesn't own are ignored.
pub fn acknowledge(books: &Books, sender: &Sender, outcomes: &[Outcome]) -> Result<()> {
    books.write(&sender.actor(), |w| {
        for o in outcomes {
            let Some(mut l) = link::get(&w.tx, o.entry_id())? else {
                continue;
            };
            if l.hours_instance != sender.hours_instance {
                continue;
            }
            let (books_rev, took_it) = match o {
                Outcome::Applied { books_rev, .. } | Outcome::Unchanged { books_rev, .. } => {
                    (*books_rev, true)
                }
                // Held in LibreHours for a person to settle; stop resending.
                Outcome::Conflict { books_rev, .. } => (*books_rev, false),
                // Worth another go later: leave it pending.
                Outcome::Refused {
                    retryable: true, ..
                } => continue,
                // Refused for good: stop resending; LibreHours shows why.
                Outcome::Refused { .. } => (l.books_rev, false),
            };
            let books_rev = books_rev.min(l.books_rev);
            if books_rev < l.acked_books_rev {
                continue;
            }
            l.acked_books_rev = books_rev;
            if took_it && books_rev == l.books_rev {
                // LibreHours now has the books' version: anything it had
                // waiting on a conflict is settled.
                l.held = None;
                if l.txn_id.is_none() && l.seen_edit_seq.is_none() {
                    l.deleted = true;
                }
            }
            link::put(w, &l)?;
        }
        Ok(())
    })
}

/// The books' version of one entry as it stands (for a status page, or to
/// answer "what do you have?").
pub fn current(
    books: &Books,
    sender: &Sender,
    entry_id: uuid::Uuid,
) -> Result<Option<HoursRecord>> {
    books.write(&sender.actor(), |w| {
        let Some(mut l) = link::get(&w.tx, entry_id)? else {
            return Ok(None);
        };
        if l.hours_instance != sender.hours_instance {
            return Ok(None);
        }
        let txn = link::observe(&w.tx, &mut l)?;
        link::put(w, &l)?;
        Ok(Some(link::record_of(&l, txn.as_ref())?))
    })
}
