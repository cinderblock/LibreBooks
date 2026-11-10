//! Integration tokens: a program's credential for one company and one scope.

mod common;

use common::*;
use lb_auth::{
    AuthError, AuthStore, CompanyId, IntegrationScope, MAX_LIVE_PER_SCOPE, NewIntegrationToken,
    Principal, Role,
};

/// A signed-in person with `role` (through a local session, the quickest way).
fn person(store: &AuthStore, role: Role) -> Principal {
    let user = store.create_user("Someone", role).unwrap();
    let session = store.create_local_session(user.id, None).unwrap();
    store.validate_session(&session.token).unwrap()
}

fn hours(name: &str) -> NewIntegrationToken {
    NewIntegrationToken {
        scope: IntegrationScope::Hours,
        name: name.to_owned(),
        ttl_days: None,
    }
}

fn company() -> CompanyId {
    CompanyId::new()
}

#[test]
fn a_minted_token_identifies_its_company_and_scope() {
    let (store, _) = store();
    let admin = person(&store, Role::Admin);
    let books = company();
    let minted = store
        .create_integration_token(&admin, books, &hours("LibreHours at time.example.com"))
        .unwrap();
    assert!(minted.token.starts_with("lbi_"));
    assert_eq!(minted.token.len(), 4 + 43);
    assert!(!format!("{minted:?}").contains(&minted.token));

    let program = store
        .validate_integration_token(&minted.token, &client())
        .unwrap();
    assert_eq!(program.company_id, books);
    assert_eq!(program.scope, IntegrationScope::Hours);
    assert_eq!(program.token_id, minted.info.id);
    assert_eq!(program.name, "LibreHours at time.example.com");
    program.require(books, IntegrationScope::Hours).unwrap();
    assert!(matches!(
        program.require(company(), IntegrationScope::Hours),
        Err(AuthError::Unauthenticated)
    ));
}

#[test]
fn an_integration_token_is_not_a_session_and_a_session_is_not_one() {
    let (store, _) = store();
    let admin = person(&store, Role::Admin);
    let minted = store
        .create_integration_token(&admin, company(), &hours("LibreHours"))
        .unwrap();
    assert!(matches!(
        store.validate_session(&minted.token),
        Err(AuthError::Unauthenticated)
    ));

    let user = store.create_user("Someone else", Role::Admin).unwrap();
    let session = store.create_local_session(user.id, None).unwrap();
    assert!(matches!(
        store.validate_integration_token(&session.token, &client()),
        Err(AuthError::Unauthenticated)
    ));
}

#[test]
fn only_a_company_admin_mints_lists_and_revokes() {
    let (store, _) = store();
    let admin = person(&store, Role::Admin);
    let books = company();
    let minted = store
        .create_integration_token(&admin, books, &hours("LibreHours"))
        .unwrap();

    for role in [Role::Bookkeeper, Role::Viewer] {
        let someone = person(&store, role);
        store
            .grant_company_access(someone.user_id, books, role)
            .unwrap();
        assert!(matches!(
            store.create_integration_token(&someone, books, &hours("Mine")),
            Err(AuthError::Forbidden(_))
        ));
        assert!(matches!(
            store.list_integration_tokens(&someone, books),
            Err(AuthError::Forbidden(_))
        ));
        assert!(matches!(
            store.revoke_integration_token(&someone, books, minted.info.id),
            Err(AuthError::Forbidden(_))
        ));
    }

    let listed = store.list_integration_tokens(&admin, books).unwrap();
    assert_eq!(listed, vec![minted.info.clone()]);
    assert_eq!(
        store.list_integration_tokens(&admin, company()).unwrap(),
        vec![]
    );
}

#[test]
fn revoking_stops_it_at_once_and_only_in_its_own_company() {
    let (store, _) = store();
    let admin = person(&store, Role::Admin);
    let books = company();
    let minted = store
        .create_integration_token(&admin, books, &hours("LibreHours"))
        .unwrap();

    assert!(matches!(
        store.revoke_integration_token(&admin, company(), minted.info.id),
        Err(AuthError::NotFound { .. })
    ));
    store
        .revoke_integration_token(&admin, books, minted.info.id)
        .unwrap();
    assert!(matches!(
        store.validate_integration_token(&minted.token, &client()),
        Err(AuthError::Unauthenticated)
    ));
    assert_eq!(
        store.list_integration_tokens(&admin, books).unwrap(),
        vec![]
    );
    assert!(matches!(
        store.revoke_integration_token(&admin, books, minted.info.id),
        Err(AuthError::NotFound { .. })
    ));
}

#[test]
fn a_token_with_a_lifetime_stops_when_it_ends() {
    let (store, clock) = store();
    let admin = person(&store, Role::Admin);
    let books = company();
    let minted = store
        .create_integration_token(
            &admin,
            books,
            &NewIntegrationToken {
                ttl_days: Some(30),
                ..hours("Short-lived")
            },
        )
        .unwrap();
    assert!(minted.info.expires_at.is_some());
    clock.advance(days(29));
    store
        .validate_integration_token(&minted.token, &client())
        .unwrap();
    clock.advance(days(1));
    assert!(matches!(
        store.validate_integration_token(&minted.token, &client()),
        Err(AuthError::Unauthenticated)
    ));
    assert_eq!(
        store.list_integration_tokens(&admin, books).unwrap(),
        vec![]
    );

    assert!(matches!(
        store.create_integration_token(
            &admin,
            books,
            &NewIntegrationToken {
                ttl_days: Some(0),
                ..hours("Never")
            }
        ),
        Err(AuthError::Invalid(_))
    ));
}

#[test]
fn use_is_recorded_with_where_it_came_from() {
    let (store, clock) = store();
    let admin = person(&store, Role::Admin);
    let books = company();
    let minted = store
        .create_integration_token(&admin, books, &hours("LibreHours"))
        .unwrap();
    assert_eq!(minted.info.last_used_at, None);

    store
        .validate_integration_token(&minted.token, &client_at("198.51.100.4"))
        .unwrap();
    let first = store.list_integration_tokens(&admin, books).unwrap()[0].clone();
    assert_eq!(first.last_used_ip.as_deref(), Some("198.51.100.4"));
    assert_eq!(first.last_used_at, Some(start_time()));

    // Within the touch interval and from the same place: not rewritten.
    clock.advance(std::time::Duration::from_secs(10));
    store
        .validate_integration_token(&minted.token, &client_at("198.51.100.4"))
        .unwrap();
    assert_eq!(
        store.list_integration_tokens(&admin, books).unwrap()[0].last_used_at,
        Some(start_time())
    );

    // From somewhere new: recorded straight away.
    store
        .validate_integration_token(&minted.token, &client_at("198.51.100.9"))
        .unwrap();
    let moved = store.list_integration_tokens(&admin, books).unwrap()[0].clone();
    assert_eq!(moved.last_used_ip.as_deref(), Some("198.51.100.9"));
}

#[test]
fn names_are_required_and_tidied() {
    let (store, _) = store();
    let admin = person(&store, Role::Admin);
    assert!(matches!(
        store.create_integration_token(&admin, company(), &hours(" \n ")),
        Err(AuthError::Invalid(_))
    ));
    let minted = store
        .create_integration_token(&admin, company(), &hours("  Libre\u{7}Hours  "))
        .unwrap();
    assert_eq!(minted.info.name, "LibreHours");
}

#[test]
fn a_company_holds_only_a_few_live_tokens_per_scope() {
    let (store, _) = store();
    let admin = person(&store, Role::Admin);
    let books = company();
    let mut minted = Vec::new();
    for i in 0..MAX_LIVE_PER_SCOPE {
        minted.push(
            store
                .create_integration_token(&admin, books, &hours(&format!("Token {i}")))
                .unwrap(),
        );
    }
    assert!(matches!(
        store.create_integration_token(&admin, books, &hours("One more")),
        Err(AuthError::Conflict(_))
    ));
    // Another company has its own allowance; revoking one frees a place.
    store
        .create_integration_token(&admin, company(), &hours("Elsewhere"))
        .unwrap();
    store
        .revoke_integration_token(&admin, books, minted[0].info.id)
        .unwrap();
    store
        .create_integration_token(&admin, books, &hours("Replacement"))
        .unwrap();
}

#[test]
fn guessing_tokens_is_rate_limited() {
    let (store, _) = store();
    let mut limited = false;
    for i in 0..100 {
        match store.validate_integration_token(&format!("lbi_guess{i}"), &client()) {
            Err(AuthError::RateLimited { .. }) => {
                limited = true;
                break;
            }
            Err(AuthError::Unauthenticated) => {}
            other => panic!("unexpected {other:?}"),
        }
    }
    assert!(
        limited,
        "a hundred wrong tokens from one address were all answered"
    );
}
