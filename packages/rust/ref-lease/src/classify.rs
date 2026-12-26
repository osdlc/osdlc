//! How the protocol reads git's answers. Pure functions.

/// What a compare-and-swap push did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushOutcome {
    /// The authority holds the new value.
    Ok,
    /// Another writer got there first.
    CasFailed,
    /// git failed for a reason a retry cannot fix.
    GitFailed,
}

/// What a failed fetch means.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FetchFailure {
    /// The authority has no such ref.
    RefNotFound,
    /// Another process got to a local ref or object first: it holds the ref's
    /// lock, it moved or deleted the ref during the fetch, or it has the
    /// object's file open. It clears in milliseconds: retry.
    LockContention,
    /// git failed for any other reason.
    GitFailed,
}

/// The status character `git push --porcelain` prints for a ref, with the
/// rejection reason when the ref was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PushFlag<'a> {
    /// `*`, `+`, ` `, `-`, `=` or `!`.
    pub flag: char,
    /// The reason kind read from git's reason text. Only set when `flag` is
    /// `!`: `stale`, `already-exists`, `lock-failed`, `non-fast-forward`, or
    /// any other string for a rejection that is not a lost race.
    pub rejection: Option<&'a str>,
}

/// The rejections that mean another writer got there first. Every other
/// rejection (a hook, a ref path clash, anything unrecognised) is a git
/// failure: retrying cannot help.
const LOST_RACE: [&str; 4] = ["stale", "already-exists", "lock-failed", "non-fast-forward"];

/// Classify the result git printed for the pushed ref.
///
/// `=` (up to date) needs care: git reports it when the authority already holds
/// the sha being pushed, before it checks the lease. That is a success only for
/// a write whose expected sha is the sha it pushes (`keeps_sha`). For any other
/// write the ref was not where the caller expected, so it lost.
#[must_use]
pub fn push_outcome(result: PushFlag<'_>, keeps_sha: bool) -> PushOutcome {
    match result.flag {
        '!' if LOST_RACE.contains(&result.rejection.unwrap_or("")) => PushOutcome::CasFailed,
        '!' => PushOutcome::GitFailed,
        '=' if keeps_sha => PushOutcome::Ok,
        '=' => PushOutcome::CasFailed,
        _ => PushOutcome::Ok,
    }
}

/// Markers of a fetch that asked for a ref the authority does not have.
const NOT_FOUND_MARKERS: [&str; 5] = [
    "couldn't find remote ref",
    "couldn't find remote",
    "did not match any refs",
    "fatal: couldn't find",
    "no such ref",
];

/// git's messages when another process in the same ref store got to a local
/// ref first: it holds the ref's lock file, or it moved or deleted the ref
/// between this fetch reading it and writing it. All of them clear on a retry.
/// The first two, and the one [`ref_deleted`] looks for, are `cannot lock ref`
/// failures, the only form before git 2.51. Since then git also writes
/// `fetching ref <ref> failed: <reason>`, where `reference already exists` can
/// mean a held lock file. Other failures to update a local ref, such as a
/// directory/file ref clash, are permanent.
const LOCAL_LOCK_MARKERS: [&str; 5] = [
    ".lock': file exists",
    "but expected",
    "failed: incorrect old value provided",
    "failed: reference does not exist",
    "failed: reference already exists",
];

fn has(text: &str, markers: &[&str]) -> bool {
    let low = text.to_lowercase();
    markers.iter().any(|m| low.contains(m))
}

/// Whether git found a local ref gone when it came to lock it:
/// `cannot lock ref '<ref>': unable to resolve reference '<ref>'`. With a reason
/// after the last quote (`: reference broken`), the ref cannot be read, which a
/// retry does not fix.
fn ref_deleted(text: &str) -> bool {
    text.lines().any(|line| {
        line.contains("unable to resolve reference '")
            && line.trim_end_matches('\r').ends_with('\'')
    })
}

/// Whether git could not move a new object into the object store:
/// `unable to write file <path>: Permission denied`. On Windows that is another
/// process that has the same object's file open, such as a second fetch of the
/// same commit. A folder this user cannot write fails earlier, with
/// `insufficient permission for adding an object`.
fn object_busy(text: &str) -> bool {
    text.lines().any(|line| {
        let Some(path) = line
            .trim_end_matches('\r')
            .strip_suffix(": Permission denied")
        else {
            return false;
        };
        let mut parts = path.rsplitn(3, '/').skip(1);
        let dir = parts.next().unwrap_or("");
        let store = parts.next().unwrap_or("");
        let loose = dir.len() == 2 && dir.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        line.contains("unable to write file ")
            && (loose || dir == "pack")
            && store.ends_with("objects")
    })
}

/// Classify the stderr of a failed fetch, run in the C locale.
#[must_use]
pub fn fetch_failure(stderr: &str) -> FetchFailure {
    if has(stderr, &NOT_FOUND_MARKERS) {
        FetchFailure::RefNotFound
    } else if has(stderr, &LOCAL_LOCK_MARKERS) || ref_deleted(stderr) || object_busy(stderr) {
        FetchFailure::LockContention
    } else {
        FetchFailure::GitFailed
    }
}
