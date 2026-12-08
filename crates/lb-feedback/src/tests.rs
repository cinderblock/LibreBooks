use pretty_assertions::assert_eq;

use super::*;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot really the rest of a png";

fn now() -> Timestamp {
    "2026-12-07T20:00:00Z".parse().unwrap()
}

fn context() -> FeedbackContext {
    FeedbackContext {
        route: "/c/x/register".into(),
        window: Some("Checking".into()),
        target: Some(FeedbackTarget {
            selector: "table > tbody > tr:nth-of-type(3)".into(),
            tag: "tr".into(),
            role: Some("row".into()),
            name: Some("12/01/2026 Check 1042".into()),
            text: None,
            test_id: None,
            rect: Rect {
                x: 10.0,
                y: 20.0,
                width: 300.0,
                height: 24.0,
            },
        }),
        viewport: FeedbackViewport {
            width: 1440.0,
            height: 900.0,
            scale: 2.0,
        },
        shell: "desktop".into(),
        layout: Some("one_window".into()),
        theme: "dark".into(),
        user_agent: "test".into(),
        ui_version: "0.1.0".into(),
    }
}

fn submission(author: Option<&str>, comment: &str) -> Submission {
    Submission {
        author: Author {
            id: author.map(str::to_owned),
            name: author.unwrap_or("This computer").to_owned(),
        },
        company: Some(CompanyRef {
            id: CompanyId::new(),
            name: "Acme".into(),
        }),
        comment: comment.into(),
        context: context(),
        app_version: "0.1.0-alpha.3".into(),
        screenshot: Some(PNG.to_vec()),
    }
}

#[test]
fn feedback_is_kept_and_queued_for_the_collector() {
    let store = FeedbackStore::in_memory().unwrap();
    let item = store
        .submit(
            &submission(Some("u1"), "  The total is off by a cent  "),
            now(),
        )
        .unwrap();
    assert_eq!(item.comment, "The total is off by a cent");
    assert_eq!(item.fix_tag, fix_tag(item.id));
    assert!(item.has_screenshot);
    assert_eq!(item.source, None);
    assert_eq!(item.context, context());
    assert_eq!(
        item.forward,
        Some(ForwardState {
            attempts: 0,
            sent_at: None,
            last_error: None
        })
    );
    assert_eq!(store.screenshot(item.id).unwrap().unwrap(), PNG);
    assert_eq!(store.get(item.id).unwrap().unwrap(), item);

    let due = store.due(now(), 10).unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].item.origin_id, item.id);
    assert_eq!(
        decode_png(due[0].item.screenshot_png.as_deref().unwrap()).unwrap(),
        PNG
    );
}

#[test]
fn bad_feedback_is_refused() {
    let store = FeedbackStore::in_memory().unwrap();
    let mut s = submission(None, "   ");
    assert!(matches!(
        store.submit(&s, now()),
        Err(FeedbackError::Invalid(_))
    ));
    s.comment = "ok".into();
    s.screenshot = Some(b"GIF89a".to_vec());
    assert!(matches!(
        store.submit(&s, now()),
        Err(FeedbackError::Invalid(_))
    ));
    s.screenshot = None;
    s.context.user_agent = "x".repeat(MAX_CONTEXT);
    assert!(matches!(
        store.submit(&s, now()),
        Err(FeedbackError::Invalid(_))
    ));
}

#[test]
fn each_person_sees_their_own() {
    let store = FeedbackStore::in_memory().unwrap();
    store.submit(&submission(Some("u1"), "one"), now()).unwrap();
    store.submit(&submission(Some("u2"), "two"), now()).unwrap();
    store.submit(&submission(None, "local"), now()).unwrap();
    let mine = |a: Option<&str>| -> Vec<String> {
        store
            .list_by(a)
            .unwrap()
            .into_iter()
            .map(|i| i.comment)
            .collect()
    };
    assert_eq!(mine(Some("u1")), ["one"]);
    assert_eq!(mine(None), ["local"]);
    assert_eq!(store.list(StatusFilter::All).unwrap().len(), 3);
}

#[test]
fn resolving_and_fixing_move_it_out_of_open() {
    let store = FeedbackStore::in_memory().unwrap();
    let a = store.submit(&submission(Some("u1"), "a"), now()).unwrap();
    let b = store.submit(&submission(Some("u1"), "b"), now()).unwrap();
    let c = store.submit(&submission(Some("u1"), "c"), now()).unwrap();

    let resolved = store.set_resolved(a.id, Some("Cameron"), now()).unwrap();
    assert_eq!(resolved.resolved_by.as_deref(), Some("Cameron"));
    store.set_fixed_in(b.id, "v0.1.0").unwrap();
    store.set_fixed_in(b.id, "v0.2.0").unwrap(); // the first release stays

    let ids = |f| -> Vec<Uuid> { store.list(f).unwrap().into_iter().map(|i| i.id).collect() };
    assert_eq!(ids(StatusFilter::Open), [c.id]);
    assert_eq!(ids(StatusFilter::Resolved).len(), 2);
    assert_eq!(
        store.get(b.id).unwrap().unwrap().fixed_in.as_deref(),
        Some("v0.1.0")
    );
    assert_eq!(store.unfixed_tags().unwrap().len(), 2);

    store.set_resolved(a.id, None, now()).unwrap();
    assert_eq!(ids(StatusFilter::Open).len(), 2);
    assert!(matches!(
        store.set_resolved(Uuid::new_v4(), None, now()),
        Err(FeedbackError::NotFound(_))
    ));
}

#[test]
fn failures_back_off_and_success_is_recorded() {
    let store = FeedbackStore::in_memory().unwrap();
    let item = store.submit(&submission(None, "x"), now()).unwrap();
    store.mark_failed(item.id, "collector down", now()).unwrap();
    assert_eq!(store.due(now(), 10).unwrap().len(), 0);
    let later = now() + jiff::SignedDuration::from_secs(61);
    assert_eq!(store.due(later, 10).unwrap()[0].attempts, 1);
    // The second failure waits two minutes.
    store.mark_failed(item.id, "still down", later).unwrap();
    assert_eq!(
        store
            .due(later + jiff::SignedDuration::from_secs(61), 10)
            .unwrap()
            .len(),
        0
    );
    let summary = store.outbox().unwrap();
    assert_eq!(summary.waiting, 1);
    assert_eq!(summary.last_error.as_deref(), Some("still down"));

    store.retry_now(later).unwrap();
    assert_eq!(store.due(later, 10).unwrap().len(), 1);
    store.mark_sent(item.id, later).unwrap();
    assert_eq!(store.due(later, 10).unwrap().len(), 0);
    let summary = store.outbox().unwrap();
    assert_eq!((summary.waiting, summary.sent), (0, 1));
    assert_eq!(summary.last_error, None);
    let fwd = store.get(item.id).unwrap().unwrap().forward.unwrap();
    assert_eq!(fwd.attempts, 3);
    assert_eq!(fwd.sent_at, Some(later));
}

#[test]
fn a_collector_keeps_forwarded_feedback_once_with_the_senders_tag() {
    let origin = FeedbackStore::in_memory().unwrap();
    let sent = origin.submit(&submission(Some("u1"), "x"), now()).unwrap();
    let outgoing = origin.due(now(), 1).unwrap().remove(0);

    let collector = FeedbackStore::in_memory().unwrap();
    let token = collector.add_source("cad-3", now()).unwrap();
    assert!(token.starts_with(SOURCE_PREFIX));
    let source = collector
        .check_source(&token, Some("10.0.0.5"), now())
        .unwrap()
        .unwrap();
    assert_eq!(source, "cad-3");

    let (id, new) = collector.ingest(&source, &outgoing.item, now()).unwrap();
    assert!(new);
    assert_eq!(
        collector.ingest(&source, &outgoing.item, now()).unwrap(),
        (id, false)
    );
    let got = collector.get(id).unwrap().unwrap();
    assert_eq!(got.fix_tag, sent.fix_tag);
    assert_eq!(got.source.as_deref(), Some("cad-3"));
    assert_eq!(got.origin_id, Some(sent.id));
    assert_eq!(got.forward, None);
    assert_eq!(collector.screenshot(id).unwrap().unwrap(), PNG);
    // Forwarded feedback isn't anyone's "mine" here, and isn't forwarded on.
    assert_eq!(collector.list_by(Some("u1")).unwrap().len(), 0);
    assert_eq!(collector.due(now(), 10).unwrap().len(), 0);
    assert_eq!(
        collector.unfixed_tags().unwrap(),
        [(id, sent.fix_tag.clone())]
    );
}

#[test]
fn source_tokens_are_checked_and_revoked() {
    let store = FeedbackStore::in_memory().unwrap();
    let token = store.add_source("cad-3", now()).unwrap();
    assert!(matches!(
        store.add_source("cad-3", now()),
        Err(FeedbackError::Conflict(_))
    ));
    assert!(matches!(
        store.add_source("  ", now()),
        Err(FeedbackError::Invalid(_))
    ));
    assert_eq!(store.check_source("lbf_nope", None, now()).unwrap(), None);
    assert_eq!(
        store.check_source("lbs_session", None, now()).unwrap(),
        None
    );
    store
        .check_source(&format!(" {token}\n"), Some("1.2.3.4"), now())
        .unwrap()
        .unwrap();
    let listed = store.sources().unwrap();
    assert_eq!(listed[0].last_used_ip.as_deref(), Some("1.2.3.4"));

    store.revoke_source("cad-3").unwrap();
    assert_eq!(store.check_source(&token, None, now()).unwrap(), None);
    assert!(matches!(
        store.revoke_source("cad-3"),
        Err(FeedbackError::NotFound(_))
    ));
}

#[test]
fn the_file_survives_reopening_and_refuses_strangers() {
    let dir = tempfile::tempdir().unwrap();
    let store = FeedbackStore::open_in(dir.path()).unwrap();
    store.submit(&submission(None, "kept"), now()).unwrap();
    drop(store);
    let store = FeedbackStore::open_in(dir.path()).unwrap();
    assert_eq!(store.list(StatusFilter::All).unwrap()[0].comment, "kept");

    let other = dir.path().join("other.db");
    let conn = Connection::open(&other).unwrap();
    conn.pragma_update(None, "application_id", 0x1234).unwrap();
    drop(conn);
    assert!(matches!(
        FeedbackStore::open(&other),
        Err(FeedbackError::Corrupt(_))
    ));
}
