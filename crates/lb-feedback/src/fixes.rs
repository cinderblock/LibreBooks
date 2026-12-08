//! "Was it fixed?": fix tags, and reading them out of release notes.
//!
//! A piece of feedback's id is random (UUID v4), so nothing about the feedback
//! can be learnt from it. Its **fix tag** is shorter still and one-way: the
//! first 16 hex digits of SHA-256 of `librebooks-feedback:<id>`. A commit that
//! fixes it says so with a `Fixes-Feedback: <tag>` trailer; the release
//! workflow gathers those into one line of the release notes:
//!
//! ```text
//! Fixed feedback: 3f9a1c2b7d4e8a01 9b20c4d1e5f6a7b8
//! ```
//!
//! Every server already reads the list of releases (for updates), and checks
//! its own feedback's tags against those lines. Nothing about anyone's
//! feedback leaves the server to ask. Publishing the tags tells the world only
//! how many pieces of feedback a release fixed.

use std::collections::BTreeMap;

use sha2::{Digest as _, Sha256};
use uuid::Uuid;

/// The release-notes line that lists fix tags.
pub const NOTES_PREFIX: &str = "Fixed feedback:";
/// The commit trailer that names one.
pub const TRAILER: &str = "Fixes-Feedback";
/// Hex digits in a fix tag (64 bits: no two pieces of feedback will share one).
pub const TAG_LEN: usize = 16;

/// The public name of the feedback whose id (on the server it was first sent
/// to) is `id`.
pub fn fix_tag(id: Uuid) -> String {
    let digest = Sha256::digest(format!("librebooks-feedback:{}", id.hyphenated()).as_bytes());
    let mut tag = hex::encode(digest);
    tag.truncate(TAG_LEN);
    tag
}

/// Whether `s` looks like a fix tag.
pub fn is_tag(s: &str) -> bool {
    s.len() == TAG_LEN && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The fix tags in a release's notes.
pub fn tags_in_notes(notes: &str) -> Vec<String> {
    notes
        .lines()
        .filter_map(|line| {
            let line = line.trim().trim_start_matches(['-', '*']).trim();
            let rest = line.get(..NOTES_PREFIX.len())?;
            rest.eq_ignore_ascii_case(NOTES_PREFIX)
                .then(|| &line[NOTES_PREFIX.len()..])
        })
        .flat_map(|rest| {
            rest.split(|c: char| c.is_whitespace() || c == ',' || c == '`')
                .map(str::to_ascii_lowercase)
                .filter(|t| is_tag(t))
                .collect::<Vec<_>>()
        })
        .collect()
}

/// For each tag in `releases` (oldest first, as `(release tag, notes)`), the
/// first release that fixed it.
pub fn first_fixes<'a>(
    releases: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (release, notes) in releases {
        for tag in tags_in_notes(notes) {
            out.entry(tag).or_insert_with(|| release.to_owned());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_are_short_lowercase_hex_and_stable() {
        let id = Uuid::parse_str("8e3b2f0a-6c1d-4e5f-9a7b-0c1d2e3f4a5b").unwrap();
        let tag = fix_tag(id);
        assert!(is_tag(&tag), "{tag}");
        assert_eq!(tag, fix_tag(id));
        assert_ne!(tag, fix_tag(Uuid::new_v4()));
    }

    #[test]
    fn notes_lines_are_found_however_they_are_written() {
        let notes = "## What's new\n- Reports print faster\n\n\
                     - Fixed feedback: 0123456789abcdef, `fedcba9876543210`\n\
                     fixed FEEDBACK: AAAABBBBCCCCDDDD nonsense 123\n\
                     Fixed feedback is great: 1111222233334444\n";
        assert_eq!(
            tags_in_notes(notes),
            ["0123456789abcdef", "fedcba9876543210", "aaaabbbbccccdddd"]
        );
    }

    #[test]
    fn the_first_release_to_fix_a_tag_wins() {
        let fixes = first_fixes([
            ("v0.1.0", "Fixed feedback: 0123456789abcdef"),
            (
                "v0.1.1",
                "Fixed feedback: 0123456789abcdef 1111222233334444",
            ),
        ]);
        assert_eq!(fixes["0123456789abcdef"], "v0.1.0");
        assert_eq!(fixes["1111222233334444"], "v0.1.1");
    }
}
