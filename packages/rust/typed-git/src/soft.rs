//! [`SoftResult`]: the TypeScript twin's `git.soft.*`, as a method on a
//! verb's result.

use crate::failure::{GitFailure, GitFailureKind};

mod sealed {
    pub trait Sealed {}
    impl<T> Sealed for Option<T> {}
    impl<T> Sealed for Vec<T> {}
    impl Sealed for bool {}
}

/// A verb result type with an absence value: `None` for an `Option`, an
/// empty `Vec`, `false` for a `bool`. Sealed: these three are the absence
/// values the TypeScript twin's `soft` falls back to, and a verb returning
/// anything else (a struct, a set, free text) has no soft form.
pub trait Absence: sealed::Sealed {
    /// The absence value.
    fn absence() -> Self;
}

impl<T> Absence for Option<T> {
    fn absence() -> Self {
        None
    }
}

impl<T> Absence for Vec<T> {
    fn absence() -> Self {
        Vec::new()
    }
}

impl Absence for bool {
    fn absence() -> Self {
        false
    }
}

/// The TypeScript twin's `git.soft.*`: a git failure read as the verb's
/// absence value, for a caller to whom "could not ask" and "nothing there"
/// are the same answer.
///
/// ```
/// use typed_git::{Git, SoftResult};
///
/// let dir = tempfile::tempdir().unwrap();
/// // Not a repository: `current_branch` fails, and `soft` reads that as `None`.
/// let branch = Git::new(dir.path()).current_branch().soft()?;
/// assert_eq!(branch, None);
/// # Ok::<(), typed_git::GitFailure>(())
/// ```
///
/// Only a failure git (or the version check) reported is folded. A
/// [`Refused`](GitFailureKind::Refused) call, which the twin throws as a
/// `TypeError` that `soft` lets through, stays an `Err`, so `?` still stops
/// on an argument that should never have been passed. Where every failure
/// may fold, `.unwrap_or_default()` is the shorter form.
///
/// Take care with booleans: `false` is also the answer for "could not ask",
/// so a broken repository reads as "no such branch". Do not base a
/// destructive action on a `false` from `soft`. Mutations have no soft form,
/// though one that returns a `bool` type-checks here; do not call it on them.
pub trait SoftResult<T> {
    /// The value, or the absence value when git failed.
    ///
    /// # Errors
    /// A [`Refused`](GitFailureKind::Refused) call.
    fn soft(self) -> Result<T, GitFailure>;
}

impl<T: Absence> SoftResult<T> for Result<T, GitFailure> {
    fn soft(self) -> Result<T, GitFailure> {
        match self {
            Err(failure) if failure.kind() != GitFailureKind::Refused => Ok(T::absence()),
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_git_failure_folds_and_a_refusal_does_not() {
        let refused = || GitFailure::refused("typed-git: x: y".into());
        let failed: Result<Option<String>, GitFailure> = Err(refused());
        assert!(failed.soft().is_err());
        let unsupported = crate::features::unsupported_git_failure(
            None,
            crate::GIT_FLOOR,
            &"2.0.0".parse().unwrap(),
            Vec::new(),
        );
        let failed: Result<Vec<String>, GitFailure> = Err(unsupported);
        assert_eq!(failed.soft().unwrap(), Vec::<String>::new());
        let ok: Result<bool, GitFailure> = Ok(true);
        assert!(ok.soft().unwrap());
    }
}
