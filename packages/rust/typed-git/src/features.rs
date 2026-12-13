//! The git feature table: the one place that says which git release each
//! version-dependent feature needs, and which of them have a fallback.
//!
//! A verb that uses one of these features names it with
//! [`GitVerb::needs`](crate::verb::GitVerb::needs). Before such a verb runs,
//! the client finds the git version (probed once per runner and `PATH`, see
//! [`crate::version`]) and calls [`versioned_verb`], which picks the verb's own
//! form, its fallback form, or the
//! [`UnsupportedGit`](crate::GitFailureKind::UnsupportedGit) failure. No other
//! module compares versions.
//!
//! Every feature at or below [`GIT_FLOOR`] is used without a check. Below the
//! floor itself, every version-gated verb fails as `unsupported-git` with the
//! feature `typed-git`, and no fallback is tried.

use std::ffi::OsString;
use std::fmt;

use crate::failure::GitFailure;
use crate::verb::GitVerb;
use crate::version::{GitRelease, GitVersion};

/// The oldest git this crate supports: 2.34, the git of Ubuntu 22.04 LTS.
/// Every flag the crate passes unconditionally is at least this old.
pub const GIT_FLOOR: GitRelease = GitRelease::new(2, 34, 0);

/// A git feature newer than [`GIT_FLOOR`] that a verb uses.
///
/// - `merge-tree --write-tree`: git 2.38 ("git merge-tree" learned a new mode
///   that computes the merge tree, RelNotes/2.38.0). `--name-only` and `-z`
///   arrived with it.
/// - `merge-tree --merge-base`: git 2.40 ("merge-tree" learns a new
///   `--merge-base` option, RelNotes/2.40.0).
/// - `worktree list -z`: git 2.36 (NUL-terminated `--porcelain` output,
///   because paths and lock reasons with unsafe bytes were not C-quoted
///   correctly, RelNotes/2.36.0).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum GitFeature {
    /// `merge-tree --write-tree`, git 2.38.
    MergeTreeWriteTree,
    /// `merge-tree --merge-base`, git 2.40.
    MergeTreeMergeBase,
    /// `worktree list -z`, git 2.36. It has a fallback.
    WorktreeListZ,
}

impl GitFeature {
    /// Every feature in the table.
    pub const ALL: [GitFeature; 3] = [
        Self::MergeTreeWriteTree,
        Self::MergeTreeMergeBase,
        Self::WorktreeListZ,
    ];

    /// The feature's name, as messages and the README write it:
    /// `merge-tree --write-tree`.
    pub const fn name(self) -> &'static str {
        match self {
            Self::MergeTreeWriteTree => "merge-tree --write-tree",
            Self::MergeTreeMergeBase => "merge-tree --merge-base",
            Self::WorktreeListZ => "worktree list -z",
        }
    }

    /// The first git release with the feature.
    pub const fn minimum(self) -> GitRelease {
        match self {
            Self::MergeTreeWriteTree => GitRelease::new(2, 38, 0),
            Self::MergeTreeMergeBase => GitRelease::new(2, 40, 0),
            Self::WorktreeListZ => GitRelease::new(2, 36, 0),
        }
    }

    /// The client methods that use it.
    pub const fn used_by(self) -> &'static [&'static str] {
        match self {
            Self::MergeTreeWriteTree => &["merge_tree"],
            Self::MergeTreeMergeBase => &["merge_tree (with a merge base)"],
            Self::WorktreeListZ => &["worktrees"],
        }
    }

    /// What runs instead on an older git, for a feature whose older form
    /// gives the same answer. A feature without one fails as
    /// `unsupported-git`.
    pub const fn fallback(self) -> Option<&'static str> {
        match self {
            Self::WorktreeListZ => Some(
                "newline-split `worktree list --porcelain`: a path with a newline breaks it, and \
                 a lock reason comes back C-quoted",
            ),
            Self::MergeTreeWriteTree | Self::MergeTreeMergeBase => None,
        }
    }
}

impl fmt::Display for GitFeature {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

/// Whether a git at `have` has `feature`.
pub fn git_supports(feature: GitFeature, have: GitRelease) -> bool {
    have >= feature.minimum()
}

/// What an `unsupported-git` failure carries: the feature, the git it needs,
/// and the git found.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct UnsupportedGit {
    /// The feature, or `None` when the git is older than [`GIT_FLOOR`]
    /// itself (the TypeScript twin's feature `typed-git`).
    pub feature: Option<GitFeature>,
    /// The first git release that has it.
    pub needs: GitRelease,
    /// The git that was found.
    pub have: GitVersion,
}

impl UnsupportedGit {
    /// The feature's name, or `typed-git` below the floor.
    pub fn feature_name(&self) -> &'static str {
        self.feature.map_or("typed-git", GitFeature::name)
    }
}

/// `2.38`: a feature minimum as the README and the messages write it.
fn minimum_text(v: GitRelease) -> String {
    if v.patch == 0 {
        format!("{}.{}", v.major, v.minor)
    } else {
        v.to_string()
    }
}

/// The classified failure for a git too old for `feature` (`None`: the floor).
pub(crate) fn unsupported_git_failure(
    feature: Option<GitFeature>,
    needs: GitRelease,
    have: &GitVersion,
    argv: Vec<OsString>,
) -> GitFailure {
    let unsupported = UnsupportedGit {
        feature,
        needs,
        have: have.clone(),
    };
    let want = minimum_text(needs);
    GitFailure::unsupported_git(
        format!(
            "{} needs git {want} or later; found {}.",
            unsupported.feature_name(),
            have.release
        ),
        format!("Upgrade git to {want} or later from https://git-scm.com."),
        format!("git version {}", have.text),
        argv,
        unsupported,
    )
}

/// The form of `verb` that the git at `have` can run: the verb itself when it
/// needs nothing or `have` has its feature, its fallback when the feature has
/// one in the table and the verb gives one, otherwise the `unsupported-git`
/// failure. Below [`GIT_FLOOR`] a gated verb always fails.
///
/// `prefix` is the client's repository flags and `-c` settings, so the
/// failure names the argv that would have run.
pub(crate) fn versioned_verb<T>(
    verb: GitVerb<T>,
    have: &GitVersion,
    prefix: &[OsString],
) -> Result<GitVerb<T>, GitFailure> {
    let Some(feature) = verb.needs else {
        return Ok(verb);
    };
    let argv = || prefix.iter().chain(&verb.argv).cloned().collect();
    if have.release < GIT_FLOOR {
        return Err(unsupported_git_failure(None, GIT_FLOOR, have, argv()));
    }
    if git_supports(feature, have.release) {
        return Ok(verb);
    }
    if feature.fallback().is_some() {
        let report = argv();
        if let Some(fallback) = verb.fallback {
            return versioned_verb(*fallback, have, prefix);
        }
        return Err(unsupported_git_failure(
            Some(feature),
            feature.minimum(),
            have,
            report,
        ));
    }
    Err(unsupported_git_failure(
        Some(feature),
        feature.minimum(),
        have,
        argv(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GitFailureKind;

    fn have(text: &str) -> GitVersion {
        text.parse().unwrap()
    }

    fn gated(feature: GitFeature, with_fallback: bool) -> GitVerb<&'static str> {
        let verb = GitVerb::new(["new-form"], &[], |_| Ok("new"));
        if with_fallback {
            verb.needs(
                feature,
                Some(GitVerb::new(["old-form"], &[], |_| Ok("old"))),
            )
        } else {
            verb.needs(feature, None)
        }
    }

    fn form<T>(r: Result<GitVerb<T>, GitFailure>) -> Result<String, GitFailure> {
        r.map(|v| v.argv[0].to_string_lossy().into_owned())
    }

    #[test]
    fn a_new_enough_git_runs_the_verb_itself() {
        let r = versioned_verb(gated(GitFeature::WorktreeListZ, true), &have("2.36.0"), &[]);
        assert_eq!(form(r).unwrap(), "new-form");
    }

    #[test]
    fn an_older_git_runs_the_fallback_when_the_table_has_one() {
        let r = versioned_verb(gated(GitFeature::WorktreeListZ, true), &have("2.35.9"), &[]);
        assert_eq!(form(r).unwrap(), "old-form");
    }

    #[test]
    fn a_feature_without_a_fallback_fails_as_unsupported_git() {
        let prefix = [OsString::from("--git-dir=/s")];
        let err = form(versioned_verb(
            gated(GitFeature::MergeTreeWriteTree, true),
            &have("2.37.1"),
            &prefix,
        ))
        .unwrap_err();
        assert_eq!(err.kind(), GitFailureKind::UnsupportedGit);
        assert_eq!(
            err.message(),
            "merge-tree --write-tree needs git 2.38 or later; found 2.37.1."
        );
        assert_eq!(
            err.hint(),
            Some("Upgrade git to 2.38 or later from https://git-scm.com.")
        );
        assert_eq!(err.detail(), Some("git version 2.37.1"));
        assert_eq!(err.argv(), &["--git-dir=/s", "new-form"]);
        assert_eq!(err.exit_code(), None);
        let unsupported = err.unsupported().unwrap();
        assert_eq!(unsupported.feature, Some(GitFeature::MergeTreeWriteTree));
        assert_eq!(unsupported.needs, GitRelease::new(2, 38, 0));
        assert!(err.result().is_none());
    }

    #[test]
    fn below_the_floor_every_gated_verb_fails_with_no_fallback() {
        let err = form(versioned_verb(
            gated(GitFeature::WorktreeListZ, true),
            &have("2.33.0"),
            &[],
        ))
        .unwrap_err();
        assert_eq!(err.unsupported().unwrap().feature_name(), "typed-git");
        assert_eq!(
            err.message(),
            "typed-git needs git 2.34 or later; found 2.33.0."
        );
    }

    #[test]
    fn a_verb_that_needs_nothing_never_compares() {
        let verb = GitVerb::new(["status"], &[], |_| Ok(()));
        assert!(versioned_verb(verb, &have("1.0.0"), &[]).is_ok());
    }

    #[test]
    fn the_table_is_whole() {
        for feature in GitFeature::ALL {
            assert!(feature.minimum() > GIT_FLOOR, "{feature}");
            assert!(!feature.used_by().is_empty());
        }
        assert_eq!(GitFeature::WorktreeListZ.to_string(), "worktree list -z");
    }
}
