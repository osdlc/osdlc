//! Remotes and transport on real git, in throwaway repositories.
//!
//! The push cases follow the twin's `tests/push.test.ts`: they assert the
//! rejection, which should hold on any git, and not the reason text, which
//! varies by version. `push` against output recorded from real gits is in
//! the conformance suite's `push_report` section (`tests/conformance.rs`).

mod common;

use std::fs;
use std::path::Path;

use typed_git::testing::{
    BareAndWorker, GitFixture, MakeBareAndWorkerOptions, MakeOriginAndCheckoutOptions,
    make_bare_and_worker, make_origin_and_checkout,
};
use typed_git::{
    CloneOptions, FetchManyOptions, FetchOptions, ForceLease, ForceWithLease, Git, GitFailureKind,
    InitOptions, LsRemoteOptions, PullOptions, PushFlag, PushOptions, PushRefResult, PushRejection,
    PushReport, RemoteGetUrlOptions, RemoteSetBranchesOptions, RemoteSetHead, RemoteUrls,
};

/// `git` isolated from the sandbox's `GIT_CONFIG_COUNT` URL rewrites, which
/// would change the URLs these tests read back. Set on the client only, never
/// on the test process.
fn isolated(git: &Git) -> Git {
    git.clone().with_env("GIT_CONFIG_COUNT", "0")
}

fn pair() -> BareAndWorker {
    make_bare_and_worker(&MakeBareAndWorkerOptions::new()).unwrap()
}

/// The worker's client, and its first two commits `a` and `b`.
fn pushed_pair() -> (BareAndWorker, Git, String, String) {
    let p = pair();
    let git = isolated(p.worker.git());
    let a = p.worker.commit("one", &[("f.txt", "1\n")]).unwrap();
    let b = p.worker.commit("two", &[("f.txt", "2\n")]).unwrap();
    (p, git, a, b)
}

fn plain() -> PushOptions {
    PushOptions::new()
}

/// The one ref a single-refspec push reports.
fn only(report: PushReport) -> PushRefResult {
    assert_eq!(report.refs.len(), 1, "{report:?}");
    report.refs.into_iter().next().unwrap()
}

fn push1(git: &Git, spec: &str) -> PushRefResult {
    only(git.push("origin", &[spec], &plain()).unwrap())
}

fn leased(git: &Git, spec: &str, lease: ForceLease) -> PushReport {
    git.push("origin", &[spec], &plain().force_with_lease(lease))
        .unwrap()
}

/// Installs a hook in the store, through its own `core.hooksPath` so a
/// global one cannot hide it.
fn store_hook(p: &BareAndWorker, name: &str, body: &str) {
    let dir = p.parent.join("store-hooks");
    fs::create_dir_all(&dir).unwrap();
    let hook = dir.join(name);
    fs::write(&hook, format!("#!/bin/sh\n{body}\n")).unwrap();
    make_executable(&hook);
    p.bare
        .git()
        .raw_checked([
            "config".as_ref(),
            "core.hooksPath".as_ref(),
            dir.as_os_str(),
        ] as [&std::ffi::OsStr; 3])
        .unwrap();
}

#[cfg(unix)]
fn make_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(not(unix))]
fn make_executable(_: &Path) {}

/// A pre-receive hook that changes the ref itself: the lease check has
/// already passed, so this is another writer winning the race at the
/// remote. It leaves the quarantine first: git refuses ref updates inside
/// it.
fn race_at_remote(p: &BareAndWorker, command: &str) {
    store_hook(
        p,
        "pre-receive",
        &format!(
            "unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\n{command}"
        ),
    );
}

/// When git's stderr has a lock line for `dst`, the rejected ref carries it
/// as `detail`. Returns whether git printed one.
fn detail_when_printed(report: &PushReport, dst: &str) -> bool {
    let r = report.refs.iter().find(|r| r.dst == dst).unwrap();
    assert_eq!(r.flag, PushFlag::Rejected);
    let printed = report.stderr.contains(&format!("cannot lock ref '{dst}'"));
    match &r.detail {
        Some(detail) => {
            assert!(printed);
            assert!(
                detail.starts_with(&format!("cannot lock ref '{dst}': ")),
                "{detail}"
            );
        }
        None => assert!(!printed, "{}", report.stderr),
    }
    printed
}

fn resolve(fixture: &GitFixture, name: &str) -> Option<String> {
    fixture.git().resolve_ref(name).unwrap()
}

fn refnames(git: &Git, prefix: &str) -> Vec<String> {
    let out = git
        .raw_checked(["for-each-ref", "--format=%(refname)", prefix])
        .unwrap();
    out.stdout_lossy().lines().map(str::to_string).collect()
}

// ── push ────────────────────────────────────────────────────────────────────

#[test]
fn accepted_refs_new_up_to_date_fast_forward_forced_deleted() {
    let (p, git, a, b) = pushed_pair();
    let new = push1(&git, &format!("{a}:refs/heads/x"));
    assert_eq!(
        (
            new.flag,
            new.src.as_str(),
            new.dst.as_str(),
            new.summary.as_str()
        ),
        (PushFlag::New, a.as_str(), "refs/heads/x", "[new branch]")
    );
    assert_eq!(new.raw_reason, None);
    assert_eq!(
        push1(&git, &format!("{a}:refs/heads/x")).flag,
        PushFlag::UpToDate
    );
    let ff = push1(&git, &format!("{b}:refs/heads/x"));
    assert_eq!(ff.flag, PushFlag::FastForward);
    assert!(ff.summary.contains(".."), "{}", ff.summary);
    let forced = push1(&git, &format!("+{a}:refs/heads/x"));
    assert_eq!(forced.flag, PushFlag::Forced);
    assert_eq!(forced.raw_reason.as_deref(), Some("forced update"));
    assert_eq!(forced.rejection, None);
    let deleted = push1(&git, ":refs/heads/x");
    assert_eq!(
        (deleted.flag, deleted.src.as_str(), deleted.summary.as_str()),
        (PushFlag::Deleted, "", "[deleted]")
    );
    assert_eq!(resolve(&p.bare, "refs/heads/x"), None);
}

#[test]
fn several_refs_come_back_in_one_report() {
    let (_p, git, a, b) = pushed_pair();
    let report = git
        .push(
            "origin",
            &[format!("{a}:refs/heads/m1"), format!("{b}:refs/heads/m2")],
            &plain(),
        )
        .unwrap();
    let got: Vec<_> = report
        .refs
        .iter()
        .map(|r| (r.dst.as_str(), r.flag))
        .collect();
    assert_eq!(
        got,
        [
            ("refs/heads/m1", PushFlag::New),
            ("refs/heads/m2", PushFlag::New)
        ]
    );
}

#[test]
fn a_non_fast_forward_is_a_value_not_a_failure() {
    let (_p, git, a, b) = pushed_pair();
    push1(&git, &format!("{b}:refs/heads/x"));
    let r = push1(&git, &format!("{a}:refs/heads/x"));
    assert_eq!(r.flag, PushFlag::Rejected);
    assert_eq!(r.summary, "[rejected]");
    assert_eq!(r.rejection, Some(PushRejection::NonFastForward));
    assert_eq!(r.raw_reason.as_deref(), Some("non-fast-forward"));
}

#[test]
fn fetch_first_is_non_fast_forward() {
    let (p, git, a, b) = pushed_pair();
    push1(&git, &format!("{a}:refs/heads/x"));
    let theirs = p
        .bare
        .git()
        .raw_checked([
            "commit-tree",
            &format!("{a}^{{tree}}"),
            "-p",
            &a,
            "-m",
            "theirs",
        ])
        .unwrap()
        .stdout_lossy()
        .trim()
        .to_string();
    p.bare
        .git()
        .raw_checked(["update-ref", "refs/heads/x", &theirs])
        .unwrap();
    let r = push1(&git, &format!("{b}:refs/heads/x"));
    assert_eq!(r.rejection, Some(PushRejection::NonFastForward));
    assert_eq!(r.raw_reason.as_deref(), Some("fetch first"));
}

#[test]
fn leases_stale_create_only_and_up_to_date() {
    let (p, git, a, b) = pushed_pair();
    push1(&git, &format!("{a}:refs/heads/x"));
    // A lease on a sha the remote no longer holds.
    let r = only(leased(
        &git,
        &format!("{b}:refs/heads/x"),
        ForceLease::at("refs/heads/x", &b),
    ));
    assert_eq!(r.rejection, Some(PushRejection::Stale));
    assert_eq!(r.raw_reason.as_deref(), Some("stale info"));
    assert_eq!(resolve(&p.bare, "refs/heads/x"), Some(a.clone()));
    // A create-only lease on a ref that exists.
    let r = only(leased(
        &git,
        &format!("{b}:refs/heads/x"),
        ForceLease::absent("refs/heads/x"),
    ));
    assert_eq!(r.rejection, Some(PushRejection::Stale));
    // ... and on a ref already at that sha: up to date, not a rejection.
    let r = only(leased(
        &git,
        &format!("{a}:refs/heads/x"),
        ForceLease::absent("refs/heads/x"),
    ));
    assert_eq!(r.flag, PushFlag::UpToDate);
}

#[test]
fn moving_a_tag_and_pushing_a_tree() {
    let (_p, git, a, b) = pushed_pair();
    push1(&git, &format!("{a}:refs/tags/t"));
    let r = push1(&git, &format!("{b}:refs/tags/t"));
    assert_eq!(r.rejection, Some(PushRejection::TagExists));
    assert_eq!(r.raw_reason.as_deref(), Some("already exists"));

    push1(&git, &format!("{a}:refs/heads/x"));
    let tree = git.rev_parse([format!("{b}^{{tree}}")]).unwrap().unwrap();
    let r = push1(&git, &format!("{tree}:refs/heads/x"));
    assert_eq!(r.rejection, Some(PushRejection::NonFastForward));
    assert_eq!(r.raw_reason.as_deref(), Some("needs force"));
}

#[test]
fn a_ref_beside_its_child_is_ref_conflict() {
    let (_p, git, a, _) = pushed_pair();
    push1(&git, &format!("{a}:refs/heads/d/child"));
    let report = leased(
        &git,
        &format!("{a}:refs/heads/d"),
        ForceLease::absent("refs/heads/d"),
    );
    assert_eq!(report.refs[0].summary, "[remote rejected]");
    assert_eq!(report.refs[0].rejection, Some(PushRejection::RefConflict));
    detail_when_printed(&report, "refs/heads/d");
}

#[test]
fn hooks_decline_the_push_or_one_ref() {
    let (p, git, a, _) = pushed_pair();
    store_hook(&p, "pre-receive", "echo \"policy says no\" >&2\nexit 1");
    let report = git
        .push("origin", &[format!("{a}:refs/heads/x")], &plain())
        .unwrap();
    assert!(report.stderr.contains("policy says no"));
    let r = only(report);
    assert_eq!(r.rejection, Some(PushRejection::HookDeclined));
    assert_eq!(r.raw_reason.as_deref(), Some("pre-receive hook declined"));

    store_hook(&p, "pre-receive", "exit 0");
    store_hook(&p, "update", "[ \"$1\" = refs/heads/no ] && exit 1\nexit 0");
    let report = git
        .push(
            "origin",
            &[format!("{a}:refs/heads/no"), format!("{a}:refs/heads/yes")],
            &plain(),
        )
        .unwrap();
    let no = report
        .refs
        .iter()
        .find(|r| r.dst == "refs/heads/no")
        .unwrap();
    let yes = report
        .refs
        .iter()
        .find(|r| r.dst == "refs/heads/yes")
        .unwrap();
    assert_eq!(no.rejection, Some(PushRejection::HookDeclined));
    assert_eq!(yes.flag, PushFlag::New);
}

#[test]
fn another_writer_after_the_lease_check_is_lock_failed_or_already_exists() {
    let (p, git, a, b) = pushed_pair();
    push1(&git, &format!("{a}:refs/heads/x"));
    let theirs = p.worker.commit("theirs", &[]).unwrap();
    push1(&git, &format!("{theirs}:refs/scratch/theirs"));
    race_at_remote(&p, &format!("git update-ref refs/heads/x {theirs}"));
    let r = only(leased(
        &git,
        &format!("{b}:refs/heads/x"),
        ForceLease::at("refs/heads/x", &a),
    ));
    assert_eq!(
        (r.flag, r.rejection),
        (PushFlag::Rejected, Some(PushRejection::LockFailed))
    );
    assert_eq!(resolve(&p.bare, "refs/heads/x"), Some(theirs.clone()));

    // Deleted after the check.
    p.bare
        .git()
        .raw_checked(["update-ref", "refs/heads/x", &a])
        .unwrap();
    race_at_remote(&p, "git update-ref -d refs/heads/x");
    let r = only(leased(
        &git,
        &format!("{b}:refs/heads/x"),
        ForceLease::at("refs/heads/x", &a),
    ));
    assert_eq!(r.rejection, Some(PushRejection::LockFailed));

    // Created after a create-only check.
    race_at_remote(&p, &format!("git update-ref refs/heads/new {a}"));
    let r = only(leased(
        &git,
        &format!("{b}:refs/heads/new"),
        ForceLease::absent("refs/heads/new"),
    ));
    assert_eq!(r.rejection, Some(PushRejection::AlreadyExists));
}

#[test]
fn a_stale_lock_at_the_remote_is_not_read_as_a_race_when_the_remote_says_so() {
    let (p, git, a, b) = pushed_pair();
    push1(&git, &format!("{a}:refs/heads/x"));
    fs::write(p.bare.dir().join("refs/heads/x.lock"), "").unwrap();
    let report = git
        .push("origin", &[format!("{b}:refs/heads/x")], &plain())
        .unwrap();
    let printed = detail_when_printed(&report, "refs/heads/x");
    let want = if printed {
        PushRejection::Other
    } else {
        PushRejection::AlreadyExists
    };
    assert_eq!(report.refs[0].rejection, Some(want));
}

#[test]
fn atomic_the_failed_ref_keeps_its_reason_the_rest_say_why_not() {
    let (p, git, a, b) = pushed_pair();
    push1(&git, &format!("{a}:refs/heads/x"));
    let report = git
        .push(
            "origin",
            &[format!("{b}:refs/heads/x"), format!("{b}:refs/heads/y")],
            &plain()
                .atomic(true)
                .force_with_lease(ForceLease::at("refs/heads/x", &b)),
        )
        .unwrap();
    let got: Vec<_> = report
        .refs
        .iter()
        .map(|r| (r.dst.as_str(), r.rejection, r.raw_reason.as_deref()))
        .collect();
    assert_eq!(
        got,
        [
            (
                "refs/heads/x",
                Some(PushRejection::Stale),
                Some("stale info")
            ),
            (
                "refs/heads/y",
                Some(PushRejection::AtomicFailed),
                Some("atomic push failed")
            ),
        ]
    );
    assert_eq!(resolve(&p.bare, "refs/heads/y"), None);
}

#[test]
fn a_failure_that_reaches_no_ref_is_the_classified_failure() {
    let (p, git, a, _) = pushed_pair();
    let missing = p.parent.join("nope.git");
    let err = git
        .push(
            &missing.to_string_lossy(),
            &[format!("{a}:refs/heads/x")],
            &plain(),
        )
        .unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::NoRemote);
    let err = git
        .push("origin", &["no-such-ref:refs/heads/x"], &plain())
        .unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Exit);

    // A local pre-push hook decline prints no ref line.
    let dir = p.parent.join("worker-hooks");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("pre-push"),
        "#!/bin/sh\necho blocked >&2\nexit 1\n",
    )
    .unwrap();
    make_executable(&dir.join("pre-push"));
    git.raw_checked([
        "config".as_ref(),
        "core.hooksPath".as_ref(),
        dir.as_os_str(),
    ] as [&std::ffi::OsStr; 3])
        .unwrap();
    let err = git
        .push("origin", &[format!("{a}:refs/heads/x")], &plain())
        .unwrap_err();
    assert!(err.detail().unwrap_or("").contains("blocked"), "{err:?}");
}

#[test]
fn push_with_delete_honours_a_pinned_lease() {
    let p = pair();
    let git = isolated(p.worker.git());
    let head = p.worker.commit("first", &[("a.md", "one\n")]).unwrap();
    git.push("origin", &["main"], &plain()).unwrap();
    git.push("origin", &["HEAD:refs/heads/gone"], &plain())
        .unwrap();
    assert_eq!(resolve(&p.bare, "refs/heads/gone"), Some(head.clone()));

    let wrong = ForceLease::at("refs/heads/gone", "0".repeat(40));
    let r = only(
        git.push(
            "origin",
            &["gone"],
            &plain().delete(true).force_with_lease(wrong),
        )
        .unwrap(),
    );
    assert_eq!(r.rejection, Some(PushRejection::Stale));
    assert_eq!(resolve(&p.bare, "refs/heads/gone"), Some(head.clone()));

    let r = only(
        git.push(
            "origin",
            &["gone"],
            &plain()
                .delete(true)
                .force_with_lease(ForceLease::at("refs/heads/gone", &head)),
        )
        .unwrap(),
    );
    assert_eq!(
        (r.flag, r.dst.as_str()),
        (PushFlag::Deleted, "refs/heads/gone")
    );
    assert_eq!(resolve(&p.bare, "refs/heads/gone"), None);
    assert_eq!(resolve(&p.bare, "refs/heads/main"), Some(head));
    // The unsafe bare lease is accepted by git too.
    git.push("origin", &["HEAD:refs/heads/again"], &plain())
        .unwrap();
    let r = only(
        git.push(
            "origin",
            &["again"],
            &plain()
                .delete(true)
                .force_with_lease(ForceWithLease::Unpinned),
        )
        .unwrap(),
    );
    assert_eq!(r.flag, PushFlag::Deleted);
}

// ── the README's rejection reference ───────────────────────────────────────

#[test]
fn the_readmes_rejection_reference_has_one_entry_per_rejection() {
    // A checkout under `core.autocrlf=true` (Git for Windows' default) has
    // CRLF line ends, which would hide every blank line between entries.
    let readme = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/README.md"))
        .unwrap()
        .replace("\r\n", "\n");
    let from = readme.find("### Rejection reference").unwrap();
    let rest = &readme[from..];
    let section = &rest[..rest[1..].find("\n## ").map_or(rest.len(), |i| i + 1)];
    let mut links = Vec::new();
    for block in section.split("\n\n").filter(|b| b.starts_with("**`")) {
        let kind = &block[3..block[3..].find('`').unwrap() + 3];
        let link = block.trim_end().rsplit_once("](").unwrap().1;
        links.push((kind.to_string(), link.trim_end_matches(')').to_string()));
    }
    let want: Vec<_> = PushRejection::ALL
        .iter()
        .map(|k| (k.as_str().to_string(), k.info().docs.to_string()))
        .collect();
    assert_eq!(links, want);
}

// ── fetch ───────────────────────────────────────────────────────────────────

#[test]
fn an_empty_refmap_writes_only_the_refspecs_given() {
    let p = pair();
    let git = isolated(p.worker.git());
    p.worker.commit("first", &[("a.md", "one\n")]).unwrap();
    git.push("origin", &["main"], &plain()).unwrap();
    git.raw_checked(["branch", "topic"]).unwrap();
    git.push("origin", &["topic"], &plain()).unwrap();
    let remote_topic = git.resolve_ref("topic").unwrap();
    git.raw_checked(["checkout", "-q", "topic"]).unwrap();
    let mine = p.worker.commit("not pushed", &[("b.md", "two\n")]).unwrap();
    git.raw_checked(["checkout", "-q", "--detach"]).unwrap();
    git.raw_checked([
        "config",
        "--add",
        "remote.origin.fetch",
        "+refs/heads/topic:refs/heads/topic",
    ])
    .unwrap();
    let spec = "+refs/heads/*:refs/remotes/origin/*";

    git.fetch("origin", &FetchOptions::new().refspec(spec).refmap(""))
        .unwrap();
    assert_eq!(git.resolve_ref("refs/heads/topic").unwrap(), Some(mine));
    assert_eq!(
        git.resolve_ref("refs/remotes/origin/topic").unwrap(),
        remote_topic
    );
    // Without it, git applies the configured line too, and forces the
    // branch back.
    git.fetch("origin", &FetchOptions::new().refspec(spec))
        .unwrap();
    assert_eq!(git.resolve_ref("refs/heads/topic").unwrap(), remote_topic);
}

#[test]
fn prune_false_beats_fetch_prune_in_the_config() {
    let p = pair();
    let git = isolated(p.worker.git());
    p.worker.commit("first", &[("a.md", "one\n")]).unwrap();
    git.push("origin", &["main"], &plain()).unwrap();
    git.fetch("origin", &FetchOptions::new()).unwrap();
    let kept = "refs/remotes/origin/pr/1";
    git.raw_checked(["update-ref", kept, "HEAD"]).unwrap();
    git.raw_checked(["config", "fetch.prune", "true"]).unwrap();
    git.fetch("origin", &FetchOptions::new().prune(false))
        .unwrap();
    assert!(git.resolve_ref(kept).unwrap().is_some());
    // Unset, the config decides.
    git.fetch("origin", &FetchOptions::new()).unwrap();
    assert_eq!(git.resolve_ref(kept).unwrap(), None);
}

#[test]
fn fetch_many_fetches_every_remote_and_fails_naming_the_bad_one() {
    let p = pair();
    let git = isolated(p.worker.git());
    p.worker.commit("first", &[("a.md", "one\n")]).unwrap();
    git.push("origin", &["main"], &plain()).unwrap();
    git.remote_add("second", &p.bare.dir().to_string_lossy())
        .unwrap();
    git.fetch_many(
        &["origin", "second"],
        &FetchManyOptions::new()
            .quiet(true)
            .jobs(2)
            .no_write_fetch_head(true),
    )
    .unwrap();
    assert!(
        git.resolve_ref("refs/remotes/second/main")
            .unwrap()
            .is_some()
    );
    assert!(!p.worker.dir().join(".git/FETCH_HEAD").exists());
    let gone = p.parent.join("gone.git");
    git.remote_add("gone", &gone.to_string_lossy()).unwrap();
    let err = git
        .fetch_many(&["origin", "gone"], &FetchManyOptions::new().quiet(true))
        .unwrap_err();
    assert!(err.detail().unwrap_or("").contains("gone"), "{err:?}");
}

#[cfg(unix)]
#[test]
fn a_hung_fetch_is_stopped_by_the_timeout_with_its_whole_process_group() {
    use command_seam::ProcessGroups;
    use std::path::PathBuf;
    use std::time::Duration;

    let p = pair();
    let git = isolated(p.worker.git());
    p.worker.commit("first", &[("a.md", "one\n")]).unwrap();
    git.push("origin", &["main"], &plain()).unwrap();
    // An upload-pack that never answers, and that says which process it is.
    // git passes it the repository path, which the script ignores.
    let pid_file = p.parent.join("upload-pack.pid");
    let script = p.parent.join("hang.sh");
    fs::write(
        &script,
        format!(
            "#!/bin/sh\necho $$ > '{}'\nexec sleep 30\n",
            pid_file.display()
        ),
    )
    .unwrap();
    make_executable(&script);
    git.raw_checked([
        "config".as_ref(),
        "remote.origin.uploadpack".as_ref(),
        script.as_os_str(),
    ] as [&std::ffi::OsStr; 3])
        .unwrap();
    let groups = ProcessGroups::new();
    let started = std::time::Instant::now();
    let err = git
        .with_timeout(Duration::from_millis(1500))
        .with_process_group(&groups)
        .fetch("origin", &FetchOptions::new())
        .unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Timeout, "{err:?}");
    assert!(started.elapsed() < Duration::from_secs(20));
    let pid = fs::read_to_string(&pid_file).unwrap().trim().to_string();
    // The transport git started went with it, not only git itself.
    let proc_dir = PathBuf::from(format!("/proc/{pid}"));
    if Path::new("/proc/self").exists() {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while proc_dir.exists()
            && !fs::read_to_string(proc_dir.join("stat")).is_ok_and(|s| s.contains(") Z "))
            && std::time::Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(50));
        }
        let alive = proc_dir.exists()
            && !fs::read_to_string(proc_dir.join("stat")).is_ok_and(|s| s.contains(") Z "));
        assert!(!alive, "the upload-pack ({pid}) outlived the timeout");
    }
}

// ── remote URLs and setup ───────────────────────────────────────────────────

#[test]
fn remote_urls_push_urls_and_the_remote_head() {
    let pair =
        make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new().initial_branch("trunk"))
            .unwrap();
    let git = isolated(pair.checkout.git());
    let origin = pair.origin.dir().to_string_lossy().into_owned();
    git.raw_checked([
        "remote",
        "set-url",
        "--add",
        "origin",
        "https://mirror/x.git",
    ])
    .unwrap();
    git.raw_checked(["remote", "set-url", "--push", "origin", "ssh://push/x.git"])
        .unwrap();
    let plain_url = RemoteGetUrlOptions::new();
    let push = RemoteGetUrlOptions::new().push(true);
    assert_eq!(
        git.remote_get_urls("origin", &plain_url).unwrap(),
        [origin.clone(), "https://mirror/x.git".to_string()]
    );
    assert_eq!(
        git.remote_get_url("origin", &plain_url).unwrap(),
        Some(origin.clone())
    );
    assert_eq!(
        git.remote_get_url("origin", &push).unwrap().as_deref(),
        Some("ssh://push/x.git")
    );
    assert_eq!(
        git.remote_get_urls("origin", &push).unwrap(),
        ["ssh://push/x.git"]
    );
    assert!(git.remote_get_urls("nope", &plain_url).unwrap().is_empty());
    assert_eq!(git.remote_get_url("nope", &plain_url).unwrap(), None);
    assert_eq!(git.remotes().unwrap(), ["origin"]);

    assert_eq!(
        git.remote_head(&origin).unwrap().as_deref(),
        Some("refs/heads/trunk")
    );
    assert!(git.remote_head("/no/such/remote").is_err());

    git.remote_add("gh", "git@github.com:Acme/Widgets.git")
        .unwrap();
    let c = git.remote_owner_repo(Some("gh")).unwrap().unwrap();
    assert_eq!((c.owner.as_str(), c.repo.as_str()), ("Acme", "Widgets"));
    // `origin` is a local path, which names no project.
    assert_eq!(git.remote_owner_repo(None).unwrap(), None);
    assert_eq!(git.remote_owner_repo(Some("nope")).unwrap(), None);
    // A duplicate name exits 3, a failure.
    assert!(git.remote_add("gh", "x").is_err());

    // Outside a repository the reads fail rather than answer.
    let outside = tempfile::tempdir().unwrap();
    let err = Git::new(outside.path()).remotes().unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::NotARepo);
}

#[test]
fn ls_remote_lists_and_filters_refs() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let origin_git = pair.origin.git();
    origin_git.raw_checked(["tag", "v1"]).unwrap();
    origin_git.raw_checked(["branch", "other"]).unwrap();
    let head = pair.origin.git().resolve_ref("HEAD").unwrap().unwrap();
    let git = isolated(pair.checkout.git());
    let all = git.ls_remote("origin", &LsRemoteOptions::new()).unwrap();
    let names: Vec<_> = all.iter().map(|r| r.refname.as_str()).collect();
    assert_eq!(
        names,
        [
            "HEAD",
            "refs/heads/main",
            "refs/heads/other",
            "refs/tags/v1"
        ]
    );
    assert!(all.iter().all(|r| r.sha == head));
    let heads = git
        .ls_remote("origin", &LsRemoteOptions::new().heads(true))
        .unwrap();
    assert_eq!(heads.len(), 2);
    let tags = git
        .ls_remote("origin", &LsRemoteOptions::new().tags(true))
        .unwrap();
    assert_eq!(tags[0].refname, "refs/tags/v1");
    let one = git
        .ls_remote("origin", &LsRemoteOptions::new().pattern("other"))
        .unwrap();
    assert_eq!(one[0].refname, "refs/heads/other");
    assert!(
        git.ls_remote("origin", &LsRemoteOptions::new().pattern("nothing"))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn remote_set_head_sets_deletes_and_auto_detects() {
    let p = pair();
    let git = isolated(p.worker.git());
    p.worker.commit("first", &[("a.md", "one\n")]).unwrap();
    git.push("origin", &["main"], &plain()).unwrap();
    git.fetch("origin", &FetchOptions::new()).unwrap();
    let r = "refs/remotes/origin/HEAD";
    // git 2.48+ sets origin/HEAD on fetch, older git does not, so start from
    // no ref either way.
    git.remote_set_head("origin", &RemoteSetHead::Delete)
        .unwrap();
    assert_eq!(git.symbolic_ref(r).unwrap(), None);
    git.remote_set_head("origin", &RemoteSetHead::Branch("main".into()))
        .unwrap();
    assert_eq!(
        git.symbolic_ref(r).unwrap().as_deref(),
        Some("refs/remotes/origin/main")
    );
    git.remote_set_head("origin", &RemoteSetHead::Delete)
        .unwrap();
    git.remote_set_head("origin", &RemoteSetHead::Delete)
        .unwrap();
    git.remote_set_head("origin", &RemoteSetHead::Auto).unwrap();
    assert_eq!(
        git.symbolic_ref(r).unwrap().as_deref(),
        Some("refs/remotes/origin/main")
    );
    assert!(
        git.remote_set_head("origin", &RemoteSetHead::Branch("nosuch".into()))
            .is_err()
    );
}

#[test]
fn remote_set_branches_replaces_then_adds() {
    let p = pair();
    let git = isolated(p.worker.git());
    let key = "remote.origin.fetch";
    assert_eq!(
        git.config_get_all(key, None).unwrap(),
        ["+refs/heads/*:refs/remotes/origin/*"]
    );
    git.remote_set_branches("origin", &["main"], &RemoteSetBranchesOptions::new())
        .unwrap();
    git.remote_set_branches(
        "origin",
        &["dev"],
        &RemoteSetBranchesOptions::new().add_branches(true),
    )
    .unwrap();
    assert_eq!(
        git.config_get_all(key, None).unwrap(),
        [
            "+refs/heads/main:refs/remotes/origin/main",
            "+refs/heads/dev:refs/remotes/origin/dev"
        ]
    );
    let err = git
        .remote_set_branches("nosuch", &["main"], &RemoteSetBranchesOptions::new())
        .unwrap_err();
    assert_eq!(err.exit_code(), Some(2));
}

// ── init and clone ──────────────────────────────────────────────────────────

#[test]
fn init_makes_a_repository_on_the_branch_asked_for() {
    let dir = tempfile::tempdir().unwrap();
    let git = Git::new(dir.path());
    git.init(
        &InitOptions::new()
            .quiet(true)
            .initial_branch("trunk")
            .path("w"),
    )
    .unwrap();
    assert_eq!(
        git.at(dir.path().join("w"))
            .current_branch()
            .unwrap()
            .as_deref(),
        Some("trunk")
    );
    git.init(&InitOptions::new().quiet(true).bare(true).path("s.git"))
        .unwrap();
    let bare = git.at(dir.path().join("s.git"));
    assert_eq!(
        bare.rev_parse(["--is-bare-repository"]).unwrap().as_deref(),
        Some("true")
    );
    let here = tempfile::tempdir().unwrap();
    Git::new(here.path())
        .init(&InitOptions::new().quiet(true))
        .unwrap();
    assert!(here.path().join(".git").is_dir());
}

#[test]
fn clone_mirror_single_branch_no_tags_and_fetch_depth() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let origin = pair.origin.dir().to_string_lossy().into_owned();
    pair.origin.git().raw_checked(["tag", "v1"]).unwrap();
    pair.origin.git().raw_checked(["branch", "other"]).unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let top = isolated(&Git::new(scratch.path()));

    top.clone_repo(
        &origin,
        &CloneOptions::new().dest("m.git").mirror(true).quiet(true),
    )
    .unwrap();
    let mirror = top.at(scratch.path().join("m.git"));
    assert_eq!(
        mirror
            .rev_parse(["--is-bare-repository"])
            .unwrap()
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        refnames(&mirror, "refs/heads"),
        ["refs/heads/main", "refs/heads/other"]
    );
    assert_eq!(refnames(&mirror, "refs/tags"), ["refs/tags/v1"]);

    top.clone_repo(
        &origin,
        &CloneOptions::new()
            .dest("one")
            .single_branch(true)
            .no_tags(true)
            .quiet(true),
    )
    .unwrap();
    let one = top.at(scratch.path().join("one"));
    let remote_refs = refnames(&one, "refs/remotes");
    assert!(remote_refs.contains(&"refs/remotes/origin/main".to_string()));
    assert!(!remote_refs.contains(&"refs/remotes/origin/other".to_string()));
    assert!(refnames(&one, "refs/tags").is_empty());
    one.fetch("origin", &FetchOptions::new().depth(1).quiet(true))
        .unwrap();

    // `no_tags` on a fetch into a clone that does follow tags.
    top.clone_repo(&origin, &CloneOptions::new().dest("two").quiet(true))
        .unwrap();
    top.clone_repo(&origin, &CloneOptions::new().dest("three").quiet(true))
        .unwrap();
    pair.origin.git().raw_checked(["tag", "v2"]).unwrap();
    let two = top.at(scratch.path().join("two"));
    let three = top.at(scratch.path().join("three"));
    two.fetch("origin", &FetchOptions::new().no_tags(true).quiet(true))
        .unwrap();
    assert!(!refnames(&two, "refs/tags").contains(&"refs/tags/v2".to_string()));
    three
        .fetch("origin", &FetchOptions::new().quiet(true))
        .unwrap();
    assert!(refnames(&three, "refs/tags").contains(&"refs/tags/v2".to_string()));

    // A shallow clone at a tag; a sha is no `--branch` argument.
    top.clone_repo(
        &origin,
        &CloneOptions::new()
            .dest("shallow")
            .depth(1)
            .branch("v1")
            .quiet(true),
    )
    .unwrap();
    let sha = pair.origin.git().resolve_ref("HEAD").unwrap().unwrap();
    let err = top
        .clone_repo(
            &origin,
            &CloneOptions::new().dest("bysha").branch(&sha).quiet(true),
        )
        .unwrap_err();
    assert_eq!(err.exit_code(), Some(128));
}

// ── names that look like paths ──────────────────────────────────────────────

/// A branch and a tag named like directories that exist in the work tree:
/// none of the transport verbs takes a revision, so none is ambiguous, and
/// the cache checkout's own `checkout` ends its revision with `--`.
#[test]
fn refs_named_like_directories_are_never_read_as_paths() {
    let pair = make_origin_and_checkout(
        &MakeOriginAndCheckoutOptions::new().files([("next/a.md", "a\n"), ("docs/b.md", "b\n")]),
    )
    .unwrap();
    let origin_git = pair.origin.git();
    origin_git.raw_checked(["branch", "next"]).unwrap();
    origin_git.raw_checked(["tag", "docs"]).unwrap();
    let sha = origin_git.resolve_ref("HEAD").unwrap().unwrap();
    let origin = pair.origin.dir().to_string_lossy().into_owned();

    let git = isolated(pair.checkout.git());
    git.fetch("origin", &FetchOptions::new().refspec("next"))
        .unwrap();
    git.fetch(
        "origin",
        &FetchOptions::new().refspec("next:refs/remotes/origin/next"),
    )
    .unwrap();
    let rows = git
        .ls_remote("origin", &LsRemoteOptions::new().pattern("next"))
        .unwrap();
    assert_eq!(rows[0].refname, "refs/heads/next");
    git.raw_checked(["branch", "next", "origin/next"]).unwrap();
    let r = push1(&git, "next:refs/heads/next2");
    assert_eq!(r.flag, PushFlag::New);
    git.remote_set_head("origin", &RemoteSetHead::Branch("next".into()))
        .unwrap();

    let scratch = tempfile::tempdir().unwrap();
    let top = isolated(&Git::new(scratch.path()));
    // The tag, shallow; then the sha, through the full clone and
    // `checkout <sha> --`, in a work tree that has a `docs/` directory.
    top.clone_at_ref(&origin, "at-tag", Some("docs")).unwrap();
    top.clone_at_ref(&origin, "at-sha", Some(&sha)).unwrap();
    assert_eq!(
        top.at(scratch.path().join("at-sha"))
            .resolve_ref("HEAD")
            .unwrap(),
        Some(sha.clone())
    );
    let full = top.at(scratch.path().join("full"));
    top.clone_repo(&origin, &CloneOptions::new().dest("full").quiet(true))
        .unwrap();
    full.refresh_to_ref(Some("docs")).unwrap();
    assert_eq!(full.resolve_ref("HEAD").unwrap(), Some(sha));
}

// ── the cache checkout and the upstream push ─────────────────────────────────

#[test]
fn a_tag_clones_shallow_and_a_sha_falls_back_to_a_full_clone() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    pair.origin.git().raw_checked(["tag", "v1"]).unwrap();
    let url = format!("file://{}", pair.origin.dir().display());
    let scratch = tempfile::tempdir().unwrap();
    let top = isolated(&Git::new(scratch.path()));

    top.clone_at_ref(&url, "tagged", Some("v1")).unwrap();
    let tagged = top.at(scratch.path().join("tagged"));
    assert!(scratch.path().join("tagged/README.md").exists());
    assert_eq!(
        tagged
            .rev_parse(["--is-shallow-repository"])
            .unwrap()
            .as_deref(),
        Some("true")
    );
    let sha = tagged.resolve_ref("HEAD").unwrap().unwrap();
    top.clone_at_ref(&url, scratch.path().join("pinned"), Some(&sha))
        .unwrap();
    assert_eq!(
        top.at(scratch.path().join("pinned"))
            .resolve_ref("HEAD")
            .unwrap(),
        Some(sha)
    );
    // A URL that is no repository fails with git's own words, and leaves
    // nothing behind.
    let err = top
        .clone_at_ref(&format!("{url}-absent"), "nope", Some("main"))
        .unwrap_err();
    assert_eq!(err.exit_code(), Some(128));
    assert!(!scratch.path().join("nope").exists());
    assert_eq!(
        top.clone_at_ref("--upload-pack=touch x", "dest", None)
            .unwrap_err()
            .kind(),
        GitFailureKind::Refused
    );
    assert!(!scratch.path().join("dest").exists());
}

#[test]
fn a_second_cached_checkout_refreshes_rather_than_cloning() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let url = format!("file://{}", pair.origin.dir().display());
    let scratch = tempfile::tempdir().unwrap();
    // The cache is a clone of the test's own, so Git for Windows' system
    // `core.autocrlf = true` would check `README.md` out with CRLF.
    let top = isolated(&Git::new(scratch.path()).with_config("core.autocrlf", "false"));
    let first = top.cached_checkout(&url, "cache", Some("main")).unwrap();
    assert!(first.cloned);
    let second = top.cached_checkout(&url, "cache", Some("main")).unwrap();
    assert!(!second.cloned, "the second call must not clone again");
    assert_eq!(first.sha, second.sha);

    // A new origin commit arrives on the next call; a local edit is
    // discarded.
    let next = pair
        .origin
        .commit("next", &[("README.md", "two\n")])
        .unwrap();
    fs::write(scratch.path().join("cache/README.md"), "local\n").unwrap();
    let third = top.cached_checkout(&url, "cache", None).unwrap();
    assert_eq!(third.sha, next);
    assert_eq!(
        fs::read_to_string(scratch.path().join("cache/README.md")).unwrap(),
        "two\n"
    );
}

#[test]
fn push_upstream_pushes_head_to_the_tracked_branch() {
    let p = pair();
    let git = isolated(p.worker.git());
    p.worker.commit("first", &[("a.md", "one\n")]).unwrap();
    assert_eq!(git.upstream_of_head().unwrap(), None);
    assert_eq!(git.push_upstream(&PushOptions::new()).unwrap(), None);
    git.raw_checked(["push", "-q", "-u", "origin", "main"])
        .unwrap();
    let up = git.upstream_of_head().unwrap().unwrap();
    assert_eq!(
        (up.remote.as_str(), up.merge.as_str()),
        ("origin", "refs/heads/main")
    );
    let edit = p.worker.commit("edit", &[("a.md", "edited\n")]).unwrap();
    let report = git.push_upstream(&PushOptions::new()).unwrap().unwrap();
    assert_eq!(report.refs[0].flag, PushFlag::FastForward);
    assert_eq!(resolve(&p.bare, "refs/heads/main"), Some(edit));

    // A rejected push is a value, as from `push`.
    let theirs = p
        .bare
        .git()
        .raw_checked(["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "theirs"])
        .unwrap()
        .stdout_lossy()
        .trim()
        .to_string();
    p.bare
        .git()
        .raw_checked(["update-ref", "refs/heads/main", &theirs])
        .unwrap();
    p.worker.commit("mine", &[("a.md", "mine\n")]).unwrap();
    let report = git.push_upstream(&PushOptions::new()).unwrap().unwrap();
    assert_eq!(report.refs[0].flag, PushFlag::Rejected);
    assert_eq!(
        report.refs[0].rejection,
        Some(PushRejection::NonFastForward)
    );

    // Detached, there is no upstream.
    git.raw_checked(["checkout", "-q", "--detach"]).unwrap();
    assert_eq!(git.upstream_of_head().unwrap(), None);
}

// ── pull, remote URLs and a clone with no checkout ──────────────────────────

#[test]
fn pull_fast_forwards_refuses_a_divergence_with_ff_only_then_rebases() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let git = isolated(pair.checkout.git());
    let theirs = pair
        .origin
        .commit("theirs", &[("theirs.md", "t\n")])
        .unwrap();
    git.pull(&PullOptions::new().ff_only(true).quiet(true))
        .unwrap();
    assert_eq!(git.resolve_ref("HEAD").unwrap(), Some(theirs.clone()));

    let next = pair
        .origin
        .commit("next", &[("theirs.md", "t2\n")])
        .unwrap();
    pair.checkout.commit("mine", &[("mine.md", "m\n")]).unwrap();
    let err = git
        .pull(
            &PullOptions::new()
                .ff_only(true)
                .remote("origin")
                .refspec("main"),
        )
        .unwrap_err();
    assert_eq!(err.kind(), GitFailureKind::Exit, "{err:?}");
    git.pull(&PullOptions::new().rebase(true).quiet(true))
        .unwrap();
    assert_eq!(git.resolve_ref("HEAD~1").unwrap(), Some(next));
    assert!(pair.checkout.dir().join("mine.md").exists());
}

#[test]
fn remotes_with_urls_reads_push_urls_apart_from_fetch_urls() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let git = isolated(pair.checkout.git());
    let origin = git
        .remote_get_url("origin", &RemoteGetUrlOptions::new())
        .unwrap()
        .unwrap();
    git.remote_add("up", "https://example.invalid/up.git")
        .unwrap();
    git.raw_checked(["config", "remote.up.pushurl", "ssh://push.invalid/up.git"])
        .unwrap();
    git.raw_checked([
        "config",
        "--add",
        "remote.up.pushurl",
        "ssh://two.invalid/up.git",
    ])
    .unwrap();
    let remotes = git.remotes_with_urls().unwrap();
    let names: Vec<&str> = remotes.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, ["origin", "up"]);
    let (o, up): (&RemoteUrls, &RemoteUrls) = (&remotes[0], &remotes[1]);
    assert_eq!(o.fetch_urls, std::slice::from_ref(&origin));
    assert_eq!(o.push_urls, [origin]);
    assert_eq!(up.fetch_urls, ["https://example.invalid/up.git"]);
    assert_eq!(
        up.push_urls,
        ["ssh://push.invalid/up.git", "ssh://two.invalid/up.git"]
    );

    // git fetches from the first of two URLs and prints only it as fetch;
    // a remote with no `url` is listed with no fetch URL, and one with only
    // a `pushurl` pushes there.
    git.raw_checked([
        "config",
        "--add",
        "remote.up.url",
        "https://example.invalid/two.git",
    ])
    .unwrap();
    git.raw_checked([
        "config",
        "remote.nourl.fetch",
        "+refs/heads/*:refs/remotes/nourl/*",
    ])
    .unwrap();
    git.raw_checked(["config", "remote.ponly.pushurl", "/x/push"])
        .unwrap();
    let remotes = git.remotes_with_urls().unwrap();
    let names: Vec<&str> = remotes.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, ["nourl", "origin", "ponly", "up"]);
    assert!(remotes[0].fetch_urls.is_empty() && remotes[0].push_urls.is_empty());
    assert!(remotes[2].fetch_urls.is_empty());
    assert_eq!(remotes[2].push_urls, ["/x/push"]);
    assert_eq!(remotes[3].fetch_urls, ["https://example.invalid/up.git"]);

    let scratch = tempfile::tempdir().unwrap();
    let bare = Git::new(scratch.path());
    bare.init(&InitOptions::new().quiet(true)).unwrap();
    assert_eq!(bare.remotes_with_urls().unwrap(), []);
}

#[test]
fn clone_with_no_checkout_leaves_the_work_tree_empty() {
    let pair = make_origin_and_checkout(&MakeOriginAndCheckoutOptions::new()).unwrap();
    let origin = pair.origin.dir().to_string_lossy().into_owned();
    let scratch = tempfile::tempdir().unwrap();
    let top = isolated(&Git::new(scratch.path()));
    top.clone_repo(
        &origin,
        &CloneOptions::new()
            .dest("bare-tree")
            .no_checkout(true)
            .quiet(true),
    )
    .unwrap();
    let dir = scratch.path().join("bare-tree");
    assert!(dir.join(".git").exists());
    assert!(!dir.join("README.md").exists());
    assert_eq!(
        top.at(&dir).resolve_ref("HEAD").unwrap(),
        pair.origin.git().resolve_ref("HEAD").unwrap()
    );
}

#[test]
fn a_git_dir_in_the_client_env_does_not_pick_the_repository_either() {
    use typed_git::testing::{MakeGitFixtureOptions, make_git_fixture};

    let bound = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    bound.commit("bound", &[("b.md", "b\n")]).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let empty = common::real(tmp.path());
    // GIT_DIR alone makes git take the folder it runs in as the work tree,
    // so a client that kept it would find the bound history there.
    let git = Git::new(&empty).with_env("GIT_DIR", bound.dir().join(".git"));
    assert!(!git.worktree_is_healthy(&empty).unwrap());
    // The client itself still runs with its env.
    assert_eq!(git.top_level().unwrap(), Some(empty));
}

#[test]
fn the_composed_helpers_on_a_bound_client_act_on_the_folder_they_are_given() {
    use typed_git::WorktreeAddOptions;
    use typed_git::testing::{MakeGitFixtureOptions, make_git_fixture};

    let bound = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    let origin = make_git_fixture(&MakeGitFixtureOptions::new()).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    // Not `canonicalize` alone: git cannot make a worktree at Windows'
    // `\\?\` form of a path.
    let scratch = common::real(tmp.path());
    bound.commit("bound", &[("b.md", "b\n")]).unwrap();
    let bound_head = bound.git().resolve_ref("HEAD").unwrap();
    let first = origin.commit("one", &[("a.md", "one\n")]).unwrap();
    origin.commit("two", &[("a.md", "two\n")]).unwrap();
    let other = scratch.join("other");
    origin
        .git()
        .worktree_add(&other, &WorktreeAddOptions::new().detach(true))
        .unwrap();

    let git = Git::new(&scratch)
        .with_git_dir(bound.dir().join(".git"))
        .with_work_tree(bound.dir());
    assert!(git.worktree_is_healthy(&other).unwrap());
    let url = origin.dir().to_str().unwrap();
    git.clone_at_ref(url, "clone", Some(&first)).unwrap();
    assert_eq!(
        Git::new(scratch.join("clone")).resolve_ref("HEAD").unwrap(),
        Some(first)
    );
    let cached = git.cached_checkout(url, "cache", None).unwrap();
    assert!(cached.cloned);
    let again = git.cached_checkout(url, "cache", None).unwrap();
    assert_eq!((again.sha, again.cloned), (cached.sha, false));
    // The bound repository is untouched, and the binding still holds.
    assert_eq!(bound.git().resolve_ref("HEAD").unwrap(), bound_head);
    assert_eq!(git.resolve_ref("HEAD").unwrap(), bound_head);
}
