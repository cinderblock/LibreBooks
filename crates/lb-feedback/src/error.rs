/// Why feedback could not be kept, listed or sent. The messages are for people.
#[derive(Debug, thiserror::Error)]
pub enum FeedbackError {
    #[error("the feedback database: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error(
        "the feedback database is from a newer LibreBooks (schema {found}; this one knows {known})"
    )]
    TooNew { found: i64, known: i64 },
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Conflict(String),
    #[error("the feedback database is damaged: {0}")]
    Corrupt(String),
}

pub type Result<T, E = FeedbackError> = std::result::Result<T, E>;
