//! Every call of the crate against real gh releases, 2.4.0 to a current one,
//! and a fake GitHub API: each release gives the same answer.
//!
//! The releases and the fake are `@osdlc/typed-gh`'s, in
//! `packages/ts/typed-gh/tests/gh-releases`: `fetch.ts` downloads the
//! releases (each checked against its SHA-256) and `serve.ts` serves the
//! fake. So the test needs Node and that package's dependencies
//! (`pnpm install`), and runs on Linux x64 and arm64. It is skipped unless
//! `TYPED_GH_RELEASES=1`:
//!
//! ```sh
//! TYPED_GH_RELEASES=1 cargo test -p typed-gh --test gh_releases
//! ```
//!
//! With `TYPED_GH_RELEASES_VERBOSE=1` it also prints the first release's
//! answers and each error's message.

use std::ffi::OsString;
use std::fmt::Debug;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use command_seam::{RunOptions, SpawnRunner, run_checked};
use serde_json::Value;
use typed_gh::{
    CommitStatusState, Gh, GhError, GraphqlVariable, NewStatus, PrField, RepoSlug, Target, verbs,
};

/// The host a clone's remote names. `serve.ts` proxies it to the fake.
const CLONE_HOST: &str = "fake-github.test";

fn releases_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ts/typed-gh/tests/gh-releases")
}

fn args(words: &[&str]) -> Vec<OsString> {
    words.iter().map(OsString::from).collect()
}

/// `(version, binary)` of every release, downloaded when not cached.
fn releases() -> Vec<(String, PathBuf)> {
    let dir = releases_dir();
    let node = SpawnRunner::new("node");
    let fetched = run_checked(
        &node,
        &args(&["fetch.ts"]),
        &RunOptions::in_dir(&dir).timeout(Duration::from_secs(900)),
    )
    .unwrap_or_else(|e| panic!("node fetch.ts: {e}"));
    fetched
        .stdout_lossy()
        .lines()
        .map(|line| {
            let (version, path) = line.split_once(' ').expect("`<version> <path>`");
            (version.to_owned(), PathBuf::from(path))
        })
        .collect()
}

/// The fake GitHub API in a process of its own, stopped on drop.
struct Fake {
    child: Child,
    dir: PathBuf,
    /// `127.0.0.1:<port>`.
    host: String,
    cert: PathBuf,
    proxy: String,
}

impl Fake {
    fn start() -> Fake {
        let dir = std::env::temp_dir().join(format!("typed-gh-rs-releases-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("gh-config")).unwrap();
        // A raw spawn: command-seam's Rust runners wait for the process to
        // end, and this one serves until it is stopped.
        let child = Command::new("node")
            .arg(releases_dir().join("serve.ts"))
            .arg(&dir)
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("node runs serve.ts");
        let mut fake = Fake {
            child,
            dir,
            host: String::new(),
            cert: PathBuf::new(),
            proxy: String::new(),
        };
        let ready = fake.dir.join("ready.json");
        let until = Instant::now() + Duration::from_secs(60);
        while !ready.exists() {
            if let Some(status) = fake.child.try_wait().unwrap() {
                panic!("serve.ts exited before it was ready: {status}");
            }
            assert!(Instant::now() < until, "serve.ts was not ready in time");
            std::thread::sleep(Duration::from_millis(50));
        }
        let ready: Value = serde_json::from_slice(&fs::read(ready).unwrap()).unwrap();
        fake.host = ready["host"].as_str().unwrap().to_owned();
        fake.proxy = format!("http://{}", ready["proxy"].as_str().unwrap());
        fake.cert = PathBuf::from(ready["certFile"].as_str().unwrap());
        // Signed in to both hosts, as `gh auth login` leaves it.
        let hosts: String = [fake.host.as_str(), CLONE_HOST]
            .iter()
            .map(|h| {
                format!(
                    "{h}:\n    oauth_token: fake-token\n    user: octo\n    git_protocol: https\n"
                )
            })
            .collect();
        fs::write(fake.dir.join("gh-config/hosts.yml"), hosts).unwrap();
        fake
    }

    /// The environment for gh: the fake as `GH_HOST`, its certificate, the
    /// config signed in to it, the proxy for the clone host, and none of the
    /// caller's gh or GitHub settings.
    fn options(&self, gh_host: &str) -> RunOptions {
        let mut options = RunOptions::default().timeout(Duration::from_secs(60));
        for name in [
            "GH_ENTERPRISE_TOKEN",
            "GITHUB_ENTERPRISE_TOKEN",
            "GH_TOKEN",
            "GITHUB_TOKEN",
            "GH_REPO",
        ] {
            options = options.env_remove(name);
        }
        options
            .env("GH_HOST", gh_host)
            .env("GH_CONFIG_DIR", self.dir.join("gh-config"))
            .env("SSL_CERT_FILE", &self.cert)
            .env("GH_NO_UPDATE_NOTIFIER", "1")
            .env("GH_SPINNER_DISABLED", "1")
            .env("HTTPS_PROXY", &self.proxy)
            .env("https_proxy", &self.proxy)
            .env("NO_PROXY", "127.0.0.1,localhost")
            .env("no_proxy", "127.0.0.1,localhost")
    }

    /// One of the fake's own routes, `/__fake/<what>`: its body.
    fn control(&self, method: &str, what: &str) -> String {
        let curl = SpawnRunner::new("curl");
        let url = format!("https://{}/__fake/{what}", self.host);
        let cert = self.cert.to_string_lossy();
        run_checked(
            &curl,
            &args(&[
                "--fail",
                "--silent",
                "--show-error",
                "--noproxy",
                "*",
                "--cacert",
                &cert,
                "-X",
                method,
                &url,
            ]),
            &RunOptions::default().timeout(Duration::from_secs(30)),
        )
        .unwrap_or_else(|e| panic!("{method} /__fake/{what}: {e}"))
        .stdout_lossy()
        .into_owned()
    }

    /// Put the fake's data back as it started.
    fn reset(&self) {
        self.control("POST", "reset");
    }

    /// The commit statuses set on `owner/name`, as the fake holds them.
    fn statuses(&self, owner: &str, name: &str) -> String {
        let world: Value = serde_json::from_str(&self.control("GET", "world")).unwrap();
        let repo = world["repos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["owner"]["login"] == owner && r["name"] == name)
            .unwrap();
        format!("{:#}", repo["statuses"])
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

/// What a call gave, as text to compare across releases: the value, or the
/// error's kind and HTTP status.
fn shown<T: Debug>(result: Result<T, GhError>) -> String {
    match result {
        Ok(value) => format!("{value:#?}"),
        Err(e) => {
            if std::env::var_os("TYPED_GH_RELEASES_VERBOSE").is_some() {
                eprintln!("{e}");
            }
            format!(
                "error {:?}, status {:?}, too old {}",
                e.kind(),
                e.http_status(),
                e.is_too_old()
            )
        }
    }
}

/// [`shown`] on one line.
fn compact<T: Debug>(result: Result<T, GhError>) -> String {
    match result {
        Ok(value) => format!("{value:?}"),
        error => shown(error),
    }
}

/// `pr_view_with` every merge-state field, for pull requests that differ in
/// each, and `pr_view`, which reads none of them.
fn merge_state(gh: &Gh<'_>) -> String {
    let mut rows: Vec<String> = [7, 9, 10, 12, 13, 18]
        .into_iter()
        .map(|n| {
            compact(gh.pr_view_with(n, &PrField::ALL).map(|pr| {
                (
                    pr.number,
                    pr.mergeable,
                    pr.merge_state_status,
                    pr.review_decision,
                    pr.merged_at,
                )
            }))
        })
        .collect();
    rows.push(compact(gh.pr_view(13).map(|pr| {
        (
            pr.mergeable,
            pr.merge_state_status,
            pr.review_decision,
            pr.merged_at,
        )
    })));
    rows.join("\n")
}

/// The REST requests for the busy pull request's comments and reviews so
/// far, as the fake logged them.
fn rest_pages(fake: &Fake) -> String {
    let log: Value = serde_json::from_str(&fake.control("GET", "log")).unwrap();
    let pages: Vec<&str> = log
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|entry| entry["path"].as_str())
        .filter(|path| path.contains("/issues/14/comments") || path.contains("/pulls/14/reviews"))
        .collect();
    pages.join("\n")
}

/// Every call, read and write, on one release. The fake is reset first.
fn answers(fake: &Fake, binary: &Path, clone: &Path) -> Vec<(&'static str, String)> {
    fake.reset();
    let runner = SpawnRunner::new(binary.as_os_str());
    let repo = RepoSlug::parse("acme/widgets").unwrap();
    let gh = Gh::new(&runner)
        .with_options(fake.options(&fake.host))
        .with_repo(repo.clone())
        .with_hostname(fake.host.clone());
    let mut out: Vec<(&'static str, String)> = vec![
        ("repo_view", shown(gh.repo_view())),
        ("repo_owner", shown(gh.repo_owner())),
        ("current_login", shown(gh.current_login())),
        ("pr_view 7", shown(gh.pr_view(7))),
        ("pr_view 14", shown(gh.pr_view(14))),
        ("pr_view missing", shown(gh.pr_view(999))),
        ("pr_view_with merge state", merge_state(&gh)),
        ("pr_check_rollup 7", shown(gh.pr_check_rollup(7))),
        ("pr_check_rollup 14", shown(gh.pr_check_rollup(14))),
        ("open_prs_for_branch", shown(gh.open_prs_for_branch("feature/x", 5))),
        ("open_prs_for_branch cut", shown(gh.open_prs_for_branch("feature/x", 1))),
        ("open_prs_for_branch none", shown(gh.open_prs_for_branch("no/such", 5))),
        ("pr_commits 7", shown(gh.pr_commits(7))),
        ("pr_reviews 7", shown(gh.pr_reviews(7))),
        ("pr_reviews 14", shown(gh.pr_reviews(14))),
        ("pr_review_threads 7", shown(gh.pr_review_threads(7))),
        ("issue_comments 7", shown(gh.issue_comments(7))),
        ("issue_comments 14", shown(gh.issue_comments(14))),
        ("api", shown(gh.api::<Value>("repos/{owner}/{repo}/pulls/7"))),
        (
            "api_paginate",
            shown(gh.api_paginate::<Value>("repos/{owner}/{repo}/issues/14/comments")),
        ),
        (
            "graphql",
            shown(gh.graphql::<Value>(
                "query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { nameWithOwner } }",
                &[("owner", GraphqlVariable::Owner), ("repo", GraphqlVariable::Repo)],
            )),
        ),
        (
            "graphql_paginate",
            shown(gh.graphql_paginate::<Value>(
                "query($owner: String!, $repo: String!, $endCursor: String) { repository(owner: $owner, name: $repo) { pullRequest(number: 14) { comments(first: 50, after: $endCursor) { nodes { body } pageInfo { hasNextPage endCursor } } } } }",
                &[("owner", GraphqlVariable::Owner), ("repo", GraphqlVariable::Repo)],
            )),
        ),
        ("raw", shown(gh.raw(["api", "repos/acme/widgets/labels"]).map(|b| b.len() > 2))),
    ];

    // The paged REST reads ask for 100 rows a page: the busy pull request's
    // 130 comments and 105 reviews take two pages each. gh asks for 100 itself
    // when `--paginate` is given an endpoint with no `per_page`, so
    // `api_paginate` does too.
    out.push(("REST pages", rest_pages(fake)));

    // The clone's repository and host, read from its remote. Its calls go
    // to `CLONE_HOST`, through the proxy.
    let in_clone = Gh::new(&runner).with_options(fake.options(CLONE_HOST).cwd(clone));
    out.push(("repo_view in a clone", shown(in_clone.repo_view())));

    // Writes, each on a fresh fake, so their ids match across releases.
    let created = gh.issue_comment_create(7, "Looks good.");
    let id = created.as_ref().map(|c| c.id).unwrap_or_default();
    out.push(("issue_comment_create", shown(created)));
    out.push((
        "issue_comment_edit",
        shown(gh.issue_comment_edit(id, "Looks good, merging.")),
    ));
    out.push(("issue_comments after", shown(gh.issue_comments(7))));
    let head = gh.pr_view(7).map(|pr| pr.head_ref_oid).unwrap_or_default();
    let status = NewStatus::new(CommitStatusState::Success, "ci/release", "Built.")
        .with_target_url("https://ci.example/release/1");
    out.push((
        "commit_status_create",
        shown(gh.commit_status_create(&head, &status)),
    ));
    out.push(("statuses after", fake.statuses("acme", "widgets")));
    // The verb form gives the same as the method.
    out.push((
        "verbs::pr_view",
        shown(gh.run(verbs::pr_view(
            &Target::repo(repo).with_hostname(fake.host.clone()),
            7,
        ))),
    ));
    out
}

#[test]
fn every_call_answers_the_same_on_every_gh_release() {
    if std::env::var("TYPED_GH_RELEASES").as_deref() != Ok("1") {
        eprintln!("skipped: set TYPED_GH_RELEASES=1 to run the gh releases");
        return;
    }
    let releases = releases();
    assert!(releases.len() >= 2, "{releases:?}");
    let fake = Fake::start();
    let clone = fake.dir.join("clone");
    let git = SpawnRunner::new("git");
    run_checked(
        &git,
        &[
            OsString::from("init"),
            OsString::from("-q"),
            clone.clone().into(),
        ],
        &RunOptions::in_dir(&fake.dir),
    )
    .unwrap();
    run_checked(
        &git,
        &args(&[
            "remote",
            "add",
            "origin",
            &format!("https://{CLONE_HOST}/acme/widgets.git"),
        ]),
        &RunOptions::in_dir(&clone),
    )
    .unwrap();

    let (first, first_binary) = &releases[0];
    let expected = answers(&fake, first_binary, &clone);
    if std::env::var_os("TYPED_GH_RELEASES_VERBOSE").is_some() {
        for (name, answer) in &expected {
            eprintln!("── {name}\n{answer}");
        }
    }
    // The first release's answers are right, not only the same.
    let get = |name: &str| &expected.iter().find(|(n, _)| *n == name).unwrap().1;
    for (name, answer) in &expected {
        if name.ends_with("missing") {
            assert!(answer.starts_with("error"), "{first} {name}: {answer}");
        } else {
            assert!(!answer.starts_with("error"), "{first} {name}: {answer}");
        }
    }
    assert!(get("pr_view 7").contains("Add retries to fetch"));
    assert!(
        get("pr_view missing").contains("NotFound"),
        "{}",
        get("pr_view missing")
    );
    assert!(get("repo_view in a clone").contains(CLONE_HOST));
    assert!(get("pr_reviews 14").matches("\"Review ").count() == 105);
    assert!(get("issue_comments 14").matches("\"Note ").count() == 130);
    assert!(get("issue_comments after").contains("Looks good, merging."));
    let merge = get("pr_view_with merge state");
    for want in [
        r#"Some("APPROVED")"#,
        r#"Some("REVIEW_REQUIRED")"#,
        r#"Some("CHANGES_REQUESTED")"#,
        r#"Some("CONFLICTING")"#,
        r#"Some("DIRTY")"#,
        r#"Some("BLOCKED")"#,
        r#"Some("UNKNOWN")"#,
        r#"Some("2026-"#,
    ] {
        assert!(merge.contains(want), "{want}: {merge}");
    }
    assert!(merge.ends_with("\n(None, None, None, None)"), "{merge}");
    let pages = get("REST pages");
    assert_eq!(
        pages.lines().count(),
        6,
        "two pages for each of three reads:\n{pages}"
    );
    assert!(pages.lines().all(|p| p.contains("per_page=100")), "{pages}");
    assert!(get("statuses after").contains("ci/release"));

    for (version, binary) in &releases[1..] {
        let got = answers(&fake, binary, &clone);
        assert_eq!(got.len(), expected.len());
        for ((name, want), (_, have)) in expected.iter().zip(&got) {
            assert_eq!(have, want, "gh {version}, {name}: differs from gh {first}");
        }
    }
}
