//! Three-way merge for two edits to one Markdown note.
//!
//! [`merge_notes`] takes the version both edits started from and the two
//! edited notes. It gives one merged note with a list of what came from which
//! side, or a [`Conflict`] that holds all three versions and says where they
//! clash. It never picks a winner and never mixes two edits to the same words.
//!
//! ```
//! use note_merge::{FieldRules, Outcome, Side, merge_notes};
//!
//! let base = "---\nstatus: draft\n---\n- [ ] Call the plumber\n- [ ] Buy paint\n";
//! let ours = "---\nstatus: done\n---\n- [x] Call the plumber\n- [ ] Buy paint\n";
//! let theirs = "---\nstatus: draft\n---\n- [ ] Call the plumber today\n- [ ] Buy paint\n";
//!
//! let Outcome::Merged(merged) = merge_notes(Some(base), ours, theirs, &FieldRules::default())
//! else {
//!     panic!("these edits do not overlap");
//! };
//! assert_eq!(
//!     merged.text,
//!     "---\nstatus: done\n---\n- [x] Call the plumber today\n- [ ] Buy paint\n"
//! );
//! assert_eq!(merged.changes.len(), 3);
//! assert_eq!(merged.changes[0].side, Side::Ours);
//! ```
//!
//! # How a note is merged
//!
//! 1. The note is split into front matter and body.
//! 2. Front matter merges by key, each field by its [`FieldRule`]. The text is
//!    then merged by lines, or the changed fields are written into one side,
//!    and the result must have exactly the merged fields and every comment.
//! 3. The body merges by lines, and by words where lines clash. Two edits in
//!    one line need an unchanged word or mark between them. Fenced code merges
//!    by lines only.
//! 4. The merged body is checked for text that is there twice, a code fence
//!    left open, and conflict markers.
//!
//! Anything that fails is a [`Clash`].
//!
//! # What it guarantees
//!
//! - The same three texts always give the same bytes, and swapping the two
//!   sides gives the same bytes too. Two devices that merge the same pair
//!   agree.
//! - Text that nobody edited keeps its bytes, line endings and byte-order mark
//!   included.
//!
//! The crate does no I/O and knows no other notes. A check that needs the whole
//! vault, such as for links that lead nowhere, is for the caller to run on
//! [`Merged::text`].

mod align;
mod checks;
mod edits;
mod fields;
mod frontmatter;
mod note;
mod text;
mod tokens;

pub use fields::{FieldMerge, FieldRule, FieldRules, merge_fields};
pub use note::merge_notes;

/// Whose edit something is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Side {
    /// The version given as `ours`.
    Ours,
    /// The version given as `theirs`.
    Theirs,
    /// Both versions, with the same edit or with edits that were joined, such
    /// as two added tags.
    Both,
}

impl Side {
    /// The other side. [`Side::Both`] stays.
    pub(crate) fn swapped(self) -> Self {
        match self {
            Side::Ours => Side::Theirs,
            Side::Theirs => Side::Ours,
            Side::Both => Side::Both,
        }
    }
}

/// The result of [`merge_notes`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[must_use]
pub enum Outcome {
    /// One note holds every edit.
    Merged(Merged),
    /// The two versions cannot both hold. Nothing was decided.
    Conflict(Conflict),
}

/// A merged note.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Merged {
    /// The text of the note.
    pub text: String,
    /// Where the text comes from.
    pub source: Source,
    /// What each side changed, for a line such as "merged with changes from
    /// the laptop" and for a history. Filled only for [`Source::Merge`].
    /// Front matter comes first, then the body from top to bottom.
    pub changes: Vec<Change>,
}

/// Where the text of a [`Merged`] note comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Source {
    /// Both versions are the same text.
    Same,
    /// Only ours was edited. The text is ours.
    Ours,
    /// Only theirs was edited. The text is theirs.
    Theirs,
    /// Both were edited, and the text joins them.
    Merge,
}

/// One edit in a merged note.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Change {
    /// Whose edit it is.
    pub side: Side,
    /// What part of the note it is in.
    pub place: Place,
    /// The line in the merged note, from 1. It is 1 for a field or a comment
    /// that is gone, and for a change to the front matter as a whole.
    pub line: usize,
    /// The text in the base. Empty when text was added.
    pub before: String,
    /// The text now. Empty when text was removed.
    pub after: String,
}

/// A part of a note.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Place {
    /// One field of the front matter, by its key.
    Field(String),
    /// The front matter as a whole, or its comments.
    FrontMatter,
    /// The text below the front matter.
    Body,
    /// The note as a whole.
    Note,
}

/// Two versions that cannot be joined, kept whole.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Conflict {
    /// The version both started from, when there is one.
    pub base: Option<String>,
    /// Our version, as given.
    pub ours: String,
    /// Their version, as given.
    pub theirs: String,
    /// Where and why they clash. Never empty. Edits elsewhere in the note that
    /// would merge are not listed.
    pub clashes: Vec<Clash>,
}

/// One place where two versions clash.
///
/// The excerpts have `\n` line endings when all three notes use `\r\n`
/// throughout, or when only the style of line ending changed.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Clash {
    /// Why it is a clash.
    pub reason: Reason,
    /// What part of the note it is in.
    pub place: Place,
    /// What the base has there. `None` when it has nothing to show, such as a
    /// field that is not in it.
    pub base: Option<Excerpt>,
    /// What our version has there.
    pub ours: Option<Excerpt>,
    /// What their version has there.
    pub theirs: Option<Excerpt>,
}

/// Some text of a note and where it is.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Excerpt {
    /// The line it starts at in its own version of the note, from 1.
    pub line: usize,
    /// The text. Empty where the other versions have text and this one has
    /// none.
    pub text: String,
}

/// Why two versions clash.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Reason {
    /// There is no shared base and the texts differ.
    NoBase,
    /// Both changed the same words, lines or field.
    BothChanged,
    /// Both added text at the same place. Both texts can be right, but not
    /// which comes first.
    BothAdded,
    /// One removed what the other changed.
    RemovedAndChanged,
    /// The front matter of a version is not a YAML mapping with unique keys.
    UnreadableFrontMatter,
    /// The fields merge, but no text holds them with every comment kept.
    FrontMatterText,
    /// The merged text has a line twice that each version has once. Both
    /// probably added or moved the same text to two places.
    RepeatedText,
    /// The merged text leaves a code fence open that is closed in both
    /// versions.
    OpenCodeFence,
    /// A version still has the markers of an earlier conflict.
    ConflictMarkers,
    /// The merged front matter and body do not read back as one note.
    NoteShape,
}

impl std::fmt::Display for Reason {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Reason::NoBase => "the two notes have no shared earlier version",
            Reason::BothChanged => "both changed this",
            Reason::BothAdded => "both added text here",
            Reason::RemovedAndChanged => "one removed what the other changed",
            Reason::UnreadableFrontMatter => "the front matter cannot be read",
            Reason::FrontMatterText => "a comment in the front matter has no clear place",
            Reason::RepeatedText => "the merged note would have this text twice",
            Reason::OpenCodeFence => "the merged note would leave a code fence open",
            Reason::ConflictMarkers => "the note has markers of an earlier conflict",
            Reason::NoteShape => "the merged front matter and body do not fit together",
        })
    }
}

/// Runs the README's code blocks as doc-tests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;
