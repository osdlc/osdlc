//! The client over a fake gh: the command lines it runs, what it makes of the
//! pages gh prints, and its errors.

use std::time::{Duration, Instant};

use command_seam::testing::{FakeRunner, fake_never_exited, key_of};
use command_seam::{CommandResult, EnvMode, RunOptions, SpawnProblem, StopReason};
use serde_json::{Value, json};
use typed_gh::{
    Actor, Check, CommitStatusState, Gh, GhError, GhFailureKind, GraphqlVariable, NewStatus,
    RepoSlug, Target, Verb, verbs,
};

fn repo() -> RepoSlug {
    RepoSlug::parse("o/r").unwrap()
}

fn ok(stdout: impl Into<Vec<u8>>) -> CommandResult {
    CommandResult::exited(0).stdout(stdout)
}

/// A fake that answers `verb`'s command line with `result`.
fn answering<T>(verb: &Verb<T>, result: CommandResult) -> FakeRunner {
    FakeRunner::new().answer(&key_of(&verb.command()), result)
}

fn every_call(result: CommandResult) -> FakeRunner {
    FakeRunner::from_fn(move |_, _| Some(result.clone()))
}

/// What gh prints for these responses with `--paginate`: one after another.
fn printed(pages: &[Value]) -> String {
    pages.iter().map(Value::to_string).collect()
}

fn lines(runner: &FakeRunner) -> Vec<String> {
    runner.calls().iter().map(|c| key_of(&c.args)).collect()
}

fn failure(result: CommandResult) -> GhError {
    let runner = every_call(result);
    Gh::new(&runner).with_repo(repo()).pr_view(7).unwrap_err()
}

fn comment(id: u64, user: Value, body: &str) -> Value {
    json!({ "id": id, "user": user, "body": body, "created_at": "t1",
        "updated_at": "t2", "html_url": "u" })
}

#[test]
fn a_paged_rest_read_joins_the_pages_of_either_gh() {
    let target = Target::repo(repo());
    let verb = verbs::issue_comments(&target, 7);
    assert_eq!(
        verb.command_line(),
        "gh api --paginate repos/o/r/issues/7/comments"
    );
    let rows = [
        comment(1, json!({ "login": "a" }), "x][y"),
        comment(2, json!({ "login": "dependabot[bot]" }), "}{"),
        comment(3, Value::Null, "\"]\\"),
    ];
    let older = printed(&[json!([rows[0], rows[1]]), json!([]), json!([rows[2]])]);
    let newer = json!(rows).to_string();
    // Newer gh, its first page empty.
    let spliced = format!("[,{}", &newer[1..]);
    for stdout in [older, newer, spliced] {
        let runner = answering(&verb, ok(stdout.as_str()));
        let comments = Gh::new(&runner)
            .with_repo(repo())
            .issue_comments(7)
            .unwrap();
        let bodies: Vec<&str> = comments.iter().map(|c| c.body.as_str()).collect();
        assert_eq!(bodies, ["x][y", "}{", "\"]\\"], "{stdout}");
        let bot = comments[1].author.as_ref().unwrap();
        assert_eq!((bot.login.as_str(), bot.is_bot), ("dependabot", true));
        assert_eq!(bot.rest_login(), "dependabot[bot]");
        assert_eq!(
            comments[0].author.as_ref().map(Actor::rest_login),
            Some("a".to_owned())
        );
        assert_eq!(comments[2].author, None);
    }
}

#[test]
fn a_paged_rest_read_of_what_is_not_pages_of_lists_is_unreadable() {
    for stdout in ["", "[1][", r#"[1]{"message":"x"}"#, r#"{"items":[]}"#] {
        let runner = every_call(ok(stdout));
        let error = Gh::new(&runner)
            .api_paginate::<Value>("repos/o/r/x")
            .unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Unreadable, "{stdout:?}");
        assert_eq!(error.exit_code(), Some(0));
    }
}

fn threads_page(id: &str, body: &str, next: bool) -> Value {
    json!({ "data": { "repository": { "pullRequest": { "reviewThreads": {
        "pageInfo": { "hasNextPage": next, "endCursor": "c" },
        "nodes": [{ "id": id, "isResolved": false, "path": "a.rs", "line": null,
            "originalLine": 3, "comments": { "nodes": [
                { "author": { "__typename": "Bot", "login": "review" }, "body": body,
                  "createdAt": "t" },
                { "author": null, "body": "", "createdAt": "t" }] } }] } } } } })
}

#[test]
fn review_threads_are_read_from_every_graphql_page() {
    let pages = printed(&[
        threads_page("T1", "a }{ b", true),
        threads_page("T2", "][", false),
    ]);
    let runner = every_call(ok(pages));
    let threads = Gh::new(&runner)
        .with_repo(repo())
        .pr_review_threads(7)
        .unwrap();
    assert_eq!(threads.len(), 2);
    assert_eq!(
        (threads[0].id.as_str(), threads[1].id.as_str()),
        ("T1", "T2")
    );
    assert_eq!(threads[0].comments[0].body, "a }{ b");
    assert_eq!(threads[1].comments[0].body, "][");
    let author = threads[0].comments[0].author.as_ref().unwrap();
    assert_eq!(author.rest_login(), "review[bot]");
    assert_eq!(threads[0].comments[1].author, None);
    assert_eq!((threads[0].line, threads[0].original_line), (None, Some(3)));

    let line = &lines(&runner)[0];
    assert!(
        line.starts_with("gh api graphql --paginate -f owner=o -f name=r -F number=7 -f "),
        "{line}"
    );
    assert!(!line.contains("--slurp"), "{line}");
}

#[test]
fn a_graphql_page_with_errors_or_no_data_fails_the_call() {
    let query = "query($endCursor: String) { a }";
    for second in [
        json!({ "data": {}, "errors": [{ "message": "gone" }] }),
        json!({ "data": null }),
        json!({ "message": "x" }),
    ] {
        let runner = every_call(ok(printed(&[json!({ "data": {} }), second.clone()])));
        let error = Gh::new(&runner)
            .graphql_paginate::<Value>(query, &[])
            .unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Unreadable, "{second}");
        assert!(error.command().ends_with("-f query=..."), "{error}");
    }
    // As gh ends such a run itself: exit 1, the pages printed.
    let runner = every_call(
        CommandResult::exited(1)
            .stdout(printed(&[json!({ "data": {} })]))
            .stderr("gh: API rate limit exceeded for user ID 1.\n"),
    );
    let error = Gh::new(&runner)
        .graphql_paginate::<Value>(query, &[])
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::RateLimited);
}

#[test]
fn graphql_variables_follow_the_target() {
    let variables = [
        ("owner", GraphqlVariable::Owner),
        ("name", GraphqlVariable::Repo),
        ("s", GraphqlVariable::String("{owner}".to_owned())),
        ("n", GraphqlVariable::Null),
        ("b", GraphqlVariable::Bool(true)),
    ];
    let verb: Verb<Vec<Value>> = verbs::graphql_paginate(
        &Target::default(),
        "query($endCursor: String) { a }",
        &variables,
    );
    assert_eq!(
        verb.args()[3..13],
        [
            "-F",
            "owner={owner}",
            "-F",
            "name={repo}",
            "-f",
            "s={owner}",
            "-F",
            "n=null",
            "-F",
            "b=true"
        ]
    );
}

#[test]
fn what_cannot_go_to_gh_is_refused_before_it_starts() {
    let runner = FakeRunner::new();
    let gh = Gh::new(&runner).with_repo(repo());
    let status = NewStatus {
        state: CommitStatusState::Success,
        context: "c".to_owned(),
        description: "d".to_owned(),
        target_url: None,
    };
    let query = "query($endCursor: String) { a }";
    let errors = [
        gh.issue_comment_edit("12a", "x").map(drop),
        gh.issue_comment_edit("1/reactions", "x").map(drop),
        gh.commit_status_create("abc/../x", &status),
        gh.api::<Value>("--method=DELETE").map(drop),
        gh.graphql_paginate::<Value>("mutation { x }", &[])
            .map(drop),
        gh.graphql_paginate::<Value>("query { a }", &[]).map(drop),
        gh.graphql_paginate::<Value>(query, &[("query", GraphqlVariable::Null)])
            .map(drop),
        gh.clone()
            .with_hostname("https://x")
            .current_login()
            .map(drop),
        gh.clone()
            .with_deadline(Instant::now())
            .pr_view(7)
            .map(drop),
    ];
    for result in errors {
        let error = result.unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Refused, "{error}");
        assert!(error.detail().starts_with("not run: "), "{error}");
    }
    assert!(runner.calls().is_empty(), "{:?}", lines(&runner));
}

#[test]
fn every_call_starts_from_the_options_with_colour_and_prompts_off() {
    let vars = [
        ("GH_TOKEN", "t"),
        ("CLICOLOR_FORCE", "1"),
        ("GH_FORCE_TTY", "9"),
        ("NO_COLOR", "0"),
    ];
    let runner = every_call(ok(r#"{"login":"a"}"#));
    let options = RunOptions::in_dir("/work")
        .env_replace(vars)
        .timeout(Duration::from_secs(60));
    let gh = Gh::new(&runner).with_options(options);
    assert_eq!(gh.current_login().unwrap(), "a");
    gh.clone()
        .with_deadline(Instant::now() + Duration::from_secs(5))
        .current_login()
        .unwrap();

    let calls = runner.calls();
    assert_eq!(key_of(&calls[0].args), "gh api user");
    assert_eq!(calls[0].opts.cwd.as_deref(), Some("/work".as_ref()));
    assert_eq!(calls[0].opts.timeout, Some(Duration::from_secs(60)));
    assert!(calls[1].opts.timeout <= Some(Duration::from_secs(5)));
    let EnvMode::Replace(env) = &calls[0].opts.env else {
        panic!("not replaced: {:?}", calls[0].opts.env);
    };
    let env: Vec<(&str, &str)> = env
        .iter()
        .map(|(k, v)| (k.to_str().unwrap(), v.to_str().unwrap()))
        .collect();
    assert_eq!(
        env,
        [
            ("GH_PROMPT_DISABLED", "1"),
            ("GH_TOKEN", "t"),
            ("NO_COLOR", "1")
        ]
    );
}

#[test]
fn a_runner_bound_to_gh_is_given_the_arguments_alone() {
    let runner = FakeRunner::new()
        .bound_to("gh")
        .answer("api user", ok(r#"{"login":"a"}"#));
    assert_eq!(Gh::new(&runner).current_login().unwrap(), "a");
}

#[test]
fn a_host_goes_in_the_flag_gh_has_for_it() {
    let host = |target: Target| Target {
        hostname: Some("ghe.acme.com".to_owned()),
        ..target
    };
    let with_repo = host(Target::repo(repo()));
    assert_eq!(
        verbs::current_login(&with_repo).command_line(),
        "gh api --hostname ghe.acme.com user"
    );
    let view = verbs::pr_view(&with_repo, 7);
    assert_eq!(
        view.args()[..4],
        ["api", "graphql", "--hostname", "ghe.acme.com"]
    );
    let open = verbs::open_prs_for_branch(&with_repo, "b", 1);
    assert_eq!(open.args()[4..6], ["--repo", "ghe.acme.com/o/r"]);
    assert!(open.env().is_empty());
    assert_eq!(
        verbs::repo_view(&host(Target::default())).env(),
        [("GH_HOST", "ghe.acme.com".to_owned())]
    );
}

fn pr_data(pull_request: Value) -> Value {
    json!({ "data": { "repository": { "pullRequest": pull_request } } })
}

fn pr_node(author: Value, draft: bool) -> Value {
    json!({ "number": 7, "title": "t", "author": author, "isDraft": draft,
        "labels": { "nodes": [{ "name": "b" }] }, "baseRefName": "main", "baseRefOid": "1",
        "headRefName": "h", "headRefOid": "2", "url": "u" })
}

#[test]
fn a_pull_request_is_read_without_gh_pr_view() {
    let bot = json!({ "__typename": "Bot", "login": "dependabot" });
    let runner = every_call(ok(pr_data(pr_node(bot, true)).to_string()));
    let pr = Gh::new(&runner).with_repo(repo()).pr_view(7).unwrap();
    let author = pr.author.unwrap();
    assert_eq!((author.login.as_str(), author.is_bot), ("dependabot", true));
    assert_eq!((pr.is_draft, pr.labels[0].name.as_str()), (true, "b"));
    assert_eq!(
        (pr.base_ref_oid.as_str(), pr.head_ref_oid.as_str()),
        ("1", "2")
    );
    let line = &lines(&runner)[0];
    assert!(
        line.starts_with("gh api graphql -f owner=o -f name=r -F number=7 -f "),
        "{line}"
    );

    // The author's account is gone.
    let runner = every_call(ok(pr_data(pr_node(Value::Null, false)).to_string()));
    assert_eq!(Gh::new(&runner).pr_view(7).unwrap().author, None);

    // No such pull request, as gh ends it; and a null with no error.
    let missing = pr_data(Value::Null).to_string();
    let error = failure(
        CommandResult::exited(1)
            .stdout(missing.as_str())
            .stderr("gh: Could not resolve to a PullRequest with the number of 7.\n"),
    );
    assert_eq!(error.kind(), GhFailureKind::NotFound);
    assert_eq!(failure(ok(missing)).kind(), GhFailureKind::Unreadable);
}

fn rollup_page(head: &str, commit: &str, rollup: Value) -> Value {
    pr_data(json!({ "headRefOid": head, "commits": { "nodes": [
        { "commit": { "oid": commit, "statusCheckRollup": rollup } }] } }))
}

fn contexts(nodes: Value) -> Value {
    json!({ "contexts": { "pageInfo": { "hasNextPage": false, "endCursor": "c" },
        "nodes": nodes } })
}

#[test]
fn checks_are_read_from_every_page_of_one_head() {
    let run = json!([{ "__typename": "CheckRun", "name": "c][", "status": "COMPLETED",
        "conclusion": "", "detailsUrl": "" }]);
    let status = json!([{ "__typename": "StatusContext", "context": "s}{",
        "state": "SUCCESS", "targetUrl": "u" }]);
    let runner = every_call(ok(printed(&[
        rollup_page("2", "2", contexts(run.clone())),
        rollup_page("2", "2", contexts(status)),
    ])));
    let read = Gh::new(&runner).pr_check_rollup(7).unwrap();
    assert_eq!(read.head_ref_oid, "2");
    assert_eq!(
        read.checks,
        [
            Check::Run {
                name: "c][".to_owned(),
                status: "COMPLETED".to_owned(),
                conclusion: None,
                url: None
            },
            Check::Status {
                context: "s}{".to_owned(),
                state: "SUCCESS".to_owned(),
                url: Some("u".to_owned())
            }
        ]
    );
    assert!(lines(&runner)[0].starts_with("gh api graphql --paginate "));

    // A commit with no checks.
    let runner = every_call(ok(rollup_page("2", "2", Value::Null).to_string()));
    let read = Gh::new(&runner).pr_check_rollup(7).unwrap();
    assert!(read.checks.is_empty());

    let moved = [
        vec![rollup_page("2", "3", contexts(run.clone()))],
        vec![
            rollup_page("2", "2", contexts(run.clone())),
            rollup_page("3", "3", contexts(run)),
        ],
    ];
    for pages in moved {
        let runner = every_call(ok(printed(&pages)));
        let error = Gh::new(&runner).pr_check_rollup(7).unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Unreadable);
        assert!(error.detail().contains("head commit changed"), "{error}");
    }
}

#[test]
fn the_other_reads_map_what_github_sends() {
    let target = Target::repo(repo());
    let commits = printed(&[
        json!([{ "sha": "a", "author": { "login": "o" }, "parents": [],
            "commit": { "message": "m", "author": { "name": "N" },
                "committer": { "date": "d" } } }]),
        json!([{ "sha": "b", "author": null, "parents": [{ "sha": "a" }],
            "commit": { "message": "]{", "author": { "name": "N" },
                "committer": { "date": "d" } } }]),
    ]);
    let commits = verbs::pr_commits(&target, 7)
        .parse(commits.as_bytes())
        .unwrap();
    assert_eq!((commits.len(), commits[1].parents[0].as_str()), (2, "a"));
    assert_eq!(commits[1].author, None);

    let reviews = json!([{ "user": { "login": "o" }, "author_association": "OWNER",
        "state": "APPROVED", "commit_id": null, "submitted_at": "t", "body": "" }]);
    let reviews = verbs::pr_reviews(&target, 7)
        .parse(reviews.to_string().as_bytes())
        .unwrap();
    assert_eq!(reviews[0].state, "APPROVED");

    let open = json!([
        { "number": 1, "headRepository": { "name": "R" }, "headRepositoryOwner": { "login": "O" } },
        { "number": 2, "headRepository": { "name": "r" }, "headRepositoryOwner": { "login": "f" } },
        { "number": 3, "headRepository": null, "headRepositoryOwner": null }]);
    let verb = verbs::open_prs_for_branch(&target, "feature/x", 30);
    assert_eq!(
        verb.command_line(),
        "gh pr list --state open --repo o/r --head feature/x --json \
         number,headRepository,headRepositoryOwner --limit 30"
    );
    let open = verb.parse(open.to_string().as_bytes()).unwrap();
    let ours: Vec<u64> = open
        .iter()
        .filter(|pr| pr.head_is_in(&repo()))
        .map(|pr| pr.number)
        .collect();
    assert_eq!(ours, [1]);

    let owner = verbs::repo_owner(&target)
        .parse(br#"{"owner":{"login":"acme","type":"Organization"}}"#)
        .unwrap();
    assert!(owner.is_organization);
    let view = verbs::repo_view(&Target::default())
        .parse(br#"{"nameWithOwner":"o/r"}"#)
        .unwrap();
    assert_eq!(view.name_with_owner, repo());
}

#[test]
fn writes_send_json_on_stdin() {
    let sha = "6b13a62d1e0f9c8b7a6d5e4f3c2b1a0e9d8c7b6a";
    let runner = every_call(ok(comment(9, Value::Null, "b").to_string()));
    let gh = Gh::new(&runner).with_repo(repo());
    assert_eq!(gh.issue_comment_create(7, "a \"q\"\nbody").unwrap().id, 9);
    gh.issue_comment_edit("9", "new").unwrap();
    let status = NewStatus {
        state: CommitStatusState::Failure,
        context: "c".to_owned(),
        description: "é".repeat(200),
        target_url: None,
    };
    gh.commit_status_create(sha, &status).unwrap();

    assert_eq!(
        lines(&runner),
        [
            "gh api --method POST repos/o/r/issues/7/comments --input -".to_owned(),
            "gh api --method PATCH repos/o/r/issues/comments/9 --input -".to_owned(),
            format!("gh api --method POST repos/o/r/statuses/{sha} --input -"),
        ]
    );
    let sent: Vec<Value> = runner
        .calls()
        .iter()
        .map(|c| serde_json::from_slice(c.opts.input.as_deref().unwrap()).unwrap())
        .collect();
    assert_eq!(sent[0], json!({ "body": "a \"q\"\nbody" }));
    assert_eq!(
        sent[2],
        json!({ "state": "failure", "context": "c", "description": "é".repeat(140) })
    );
}

#[test]
fn failures_are_classified() {
    use GhFailureKind as Kind;
    let exited = |code: i32, stderr: &str| CommandResult::exited(code).stderr(stderr);
    let cases = [
        (exited(4, ""), Kind::NotAuthenticated, None),
        (
            exited(
                1,
                "HTTP 401: Bad credentials (https://api.github.com/graphql)",
            ),
            Kind::NotAuthenticated,
            Some(401),
        ),
        (
            exited(1, "gh: Must have admin rights to Repository. (HTTP 403)"),
            Kind::NotAuthenticated,
            Some(403),
        ),
        (
            exited(
                1,
                "gh: You have exceeded a secondary rate limit. (HTTP 403)",
            ),
            Kind::RateLimited,
            Some(403),
        ),
        (
            exited(1, "gh: Not Found (HTTP 404)"),
            Kind::NotFound,
            Some(404),
        ),
        (
            exited(1, "error connecting to api.github.com"),
            Kind::Network,
            None,
        ),
        (
            exited(1, "gh: Server Error (HTTP 500)"),
            Kind::Exit,
            Some(500),
        ),
        // What stdout holds is what people wrote, not why gh failed.
        (
            exited(1, "boom").stdout("rate limit exceeded (HTTP 404)"),
            Kind::Exit,
            None,
        ),
        (
            CommandResult::stopped(StopReason::Spawn(SpawnProblem::NotFound)),
            Kind::NotInstalled,
            None,
        ),
        (fake_never_exited(StopReason::Abort), Kind::Aborted, None),
    ];
    for (result, kind, status) in cases {
        let error = failure(result);
        assert_eq!(error.kind(), kind, "{error}");
        assert_eq!(error.http_status(), status, "{error}");
        assert!(!error.is_too_old());
    }
    assert_eq!(Kind::NotAuthenticated.as_str(), "not-authenticated");
}

#[test]
fn a_gh_too_old_for_the_call_is_said_to_be() {
    // gh's first lines, recorded from 2.4.0 and 2.46.0.
    for stderr in [
        "Unknown JSON field: \"baseRefOid\"\nAvailable fields:\n  additions\n",
        "unknown flag: --slurp\n\nUsage:  gh api <endpoint> [flags]\n",
        "unknown command \"search\" for \"gh\"\n",
    ] {
        let error = failure(CommandResult::exited(1).stderr(stderr));
        assert!(error.is_too_old(), "{error}");
        assert_eq!(error.kind(), GhFailureKind::Exit);
        assert!(error.to_string().contains("it may be too old"), "{error}");
        assert!(error.hint().unwrap().contains("gh --version"));
        assert!(error.detail().starts_with(stderr.lines().next().unwrap()));
    }
}

#[test]
fn a_stopped_or_cut_run_says_why() {
    let runner = every_call(fake_never_exited(StopReason::Timeout).stderr("Fetching...\n"));
    let options = RunOptions::default().timeout(Duration::from_secs(60));
    let error = Gh::new(&runner)
        .with_options(options)
        .current_login()
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Timeout);
    assert_eq!(error.detail(), "timed out after 60 s\nFetching...");

    let signalled = failure(CommandResult::stopped(StopReason::Signal).stop_details(Some(2), None));
    assert_eq!(signalled.detail(), "stopped by SIGINT");
    let aborted = failure(fake_never_exited(StopReason::Abort));
    assert!(
        aborted
            .detail()
            .starts_with("stopped: the run was interrupted"),
        "{aborted}"
    );

    let mut cut = ok("[1]");
    cut.output_incomplete = true;
    let runner = every_call(cut);
    let error = Gh::new(&runner)
        .api_paginate::<Value>("repos/o/r/x")
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::OutputIncomplete);
    assert_eq!(error.detail(), "its output was cut short");
}
