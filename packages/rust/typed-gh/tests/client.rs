//! The client over a fake gh: the command lines it runs, what it makes of the
//! pages gh prints, and its errors.

use std::time::{Duration, Instant};

use command_seam::testing::{FakeRunner, fake_never_exited, key_of};
use command_seam::{CommandResult, EnvMode, RunOptions, SpawnProblem, StopReason};
use serde_json::{Value, json};
use typed_gh::{
    Actor, Check, CommitStatusState, Gh, GhError, GhFailureKind, GraphqlVariable, NewStatus,
    PR_COMMITS_LIMIT, PrField, RepoSlug, Target, Verb, verbs,
};

fn repo() -> RepoSlug {
    RepoSlug::parse("o/r").unwrap()
}

fn ok(stdout: impl Into<Vec<u8>>) -> CommandResult {
    CommandResult::exited(0).stdout(stdout)
}

/// A fake that answers `verb`'s command line with `result`.
fn answering<T>(verb: &Verb<T>, result: CommandResult) -> FakeRunner {
    FakeRunner::new().answer(&key_of(&verb.command().unwrap()), result)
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
        "gh api --paginate 'repos/o/r/issues/7/comments?per_page=100'"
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
        assert_eq!((bot.login.as_str(), bot.is_bot), ("dependabot[bot]", true));
        assert_eq!(bot.name(), "dependabot");
        assert_eq!(comments[0].author.as_ref().map(Actor::name), Some("a"));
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
            "originalLine": 3, "comments": { "totalCount": 2, "nodes": [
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
    assert_eq!(author.login, "review[bot]");
    assert!(!threads[0].comments_truncated);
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
    let query = PAGED;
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

const PAGED: &str =
    "query($endCursor: String) { a(after: $endCursor) { pageInfo { hasNextPage endCursor } } }";

#[test]
fn graphql_variables_follow_the_target() {
    let variables = [
        ("owner", GraphqlVariable::Owner),
        ("name", GraphqlVariable::Repo),
        ("s", GraphqlVariable::String("{owner}".to_owned())),
        ("n", GraphqlVariable::Null),
        ("b", GraphqlVariable::Bool(true)),
    ];
    let verb: Verb<Vec<Value>> = verbs::graphql_paginate(&Target::repo(repo()), PAGED, &variables);
    assert_eq!(
        verb.args().unwrap()[3..13],
        [
            "-f",
            "owner=o",
            "-f",
            "name=r",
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
    let status = NewStatus::new(CommitStatusState::Success, "c", "d");
    let sha = "a".repeat(40);
    let errors = [
        gh.commit_status_create("abc/../x", &status),
        // GitHub's statuses want the whole sha.
        gh.commit_status_create("abcdef0", &status),
        gh.commit_status_create(&"a".repeat(41), &status),
        gh.commit_status_create(&sha, &NewStatus::new(CommitStatusState::Success, "", "d")),
        gh.api::<Value>("--method=DELETE").map(drop),
        gh.graphql_paginate::<Value>("mutation { x }", &[])
            .map(drop),
        gh.graphql_paginate::<Value>("query { a }", &[]).map(drop),
        // The variable, but nothing gh could page by.
        gh.graphql_paginate::<Value>("query($endCursor: String) { a }", &[])
            .map(drop),
        gh.graphql_paginate::<Value>(PAGED, &[("query", GraphqlVariable::Null)])
            .map(drop),
        gh.clone()
            .with_hostname("https://x")
            .current_login()
            .map(drop),
        gh.open_prs_for_branch("topic", 0).map(drop),
    ];
    for result in errors {
        let error = result.unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Refused, "{error}");
        assert!(error.detail().starts_with("not run: "), "{error}");
    }
    assert!(runner.calls().is_empty(), "{:?}", lines(&runner));
}

#[test]
fn an_endpoint_holding_a_placeholder_gh_fills_from_the_clone_is_refused() {
    let runner = FakeRunner::new();
    let gh = Gh::new(&runner).with_repo(repo());
    let named = Gh::new(&runner).with_repo(RepoSlug::parse("o/owner").unwrap());
    let errors = [
        (
            "{branch}",
            gh.api::<Value>("repos/{owner}/{repo}/branches/{branch}")
                .map(drop),
        ),
        (
            ":owner",
            gh.api_paginate::<Value>("repos/:owner/:repo/branches")
                .map(drop),
        ),
        (
            ":branch",
            gh.api_write::<Value>("PUT", "repos/o/r/x/:branch", &json!({}))
                .map(drop),
        ),
        // The filled name would read as a placeholder.
        (
            ":owner",
            named
                .api::<Value>("repos/o/r/compare/main...x:{repo}")
                .map(drop),
        ),
    ];
    for (placeholder, result) in errors {
        let error = result.unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Refused, "{error}");
        assert!(
            error.detail().contains(&format!("'{placeholder}'")),
            "{error}"
        );
    }
    assert!(runner.calls().is_empty(), "{:?}", lines(&runner));
    let verb = verbs::api::<Value>(&Target::repo(repo()), "repos/{owner}/{repo}/branches/main");
    assert_eq!(verb.command_line(), "gh api repos/o/r/branches/main");
}

#[test]
fn a_connection_left_with_a_next_page_is_named() {
    let nested = json!({ "data": { "repository": { "pullRequests": {
        "pageInfo": { "hasNextPage": false, "endCursor": "c" },
        "nodes": [
            { "comments": { "pageInfo": { "hasNextPage": false } } },
            { "comments": { "pageInfo": { "hasNextPage": true } } }] } } } });
    let runner = every_call(ok(printed(&[nested])));
    let error = Gh::new(&runner)
        .graphql_paginate::<Value>(PAGED, &[])
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Unreadable);
    assert!(
        error.detail().contains(
            "the nested connection repository.pullRequests.nodes[1].comments has another page, \
             and gh pages only the outer one"
        ),
        "{error}"
    );

    let outer = json!({ "data": { "a": { "pageInfo": { "hasNextPage": true } } } });
    let runner = every_call(ok(printed(&[outer])));
    let error = Gh::new(&runner)
        .graphql_paginate::<Value>(PAGED, &[])
        .unwrap_err();
    assert!(
        error
            .detail()
            .contains("gh did not read the next page of a"),
        "{error}"
    );
}

#[test]
fn a_branch_that_is_no_branch_name_lists_nothing() {
    let runner = every_call(ok("[]"));
    let gh = Gh::new(&runner).with_repo(repo());
    // gh takes an empty `--head` for no filter: every open pull request.
    for bad in [
        "", "@", "-x", "/a", "a/", "a.", "a b", "a\nb", "a..b", "a:b", "o:topic", "a*", "a[1]",
        "a\\b", "a@{1}", "a//b", ".a", "a/.b", "a.lock",
    ] {
        let error = gh.open_prs_for_branch(bad, 5).unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Refused, "{bad:?}");
    }
    assert!(runner.calls().is_empty(), "{:?}", lines(&runner));
    for good in ["main", "feature/x-1", "a.b", "a@b"] {
        assert!(gh.open_prs_for_branch(good, 5).is_ok(), "{good}");
    }
}

#[test]
fn a_call_about_a_repository_is_refused_without_one() {
    let runner = FakeRunner::new();
    // gh would fill the repository from the clone and ask its default host.
    let gh = Gh::new(&runner).with_hostname("ghe.acme.com");
    let status = NewStatus::new(CommitStatusState::Success, "c", "d");
    let errors = [
        gh.repo_owner().map(drop),
        gh.pr_view(7).map(drop),
        gh.pr_check_rollup(7).map(drop),
        gh.open_prs_for_branch("topic", 5).map(drop),
        gh.pr_commits(7).map(drop),
        gh.pr_reviews(7).map(drop),
        gh.pr_review_threads(7).map(drop),
        gh.issue_comments(7).map(drop),
        gh.issue_comment_create(7, "b").map(drop),
        gh.issue_comment_edit(9, "b").map(drop),
        gh.commit_status_create(&"a".repeat(40), &status),
        gh.api::<Value>("repos/{owner}/{repo}").map(drop),
        gh.graphql::<Value>("query { a }", &[("o", GraphqlVariable::Owner)])
            .map(drop),
    ];
    for result in errors {
        let error = result.unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Refused, "{error}");
        assert_eq!(error.detail(), "not run: no repository is named");
    }
    assert!(runner.calls().is_empty(), "{:?}", lines(&runner));
}

#[test]
fn a_refused_verb_has_no_command_to_run() {
    let verb: Verb<Value> = verbs::api(&Target::default(), "--method=DELETE");
    assert_eq!(verb.command().unwrap_err().kind(), GhFailureKind::Refused);
    assert_eq!(verb.args().unwrap_err().kind(), GhFailureKind::Refused);
    assert!(format!("{verb:?}").contains("refusal"));
}

#[test]
fn a_passed_deadline_is_a_timeout_and_starts_nothing() {
    let runner = FakeRunner::new();
    let gh = Gh::new(&runner)
        .with_repo(repo())
        .with_deadline(Instant::now());
    let error = gh.pr_view(7).unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Timeout);
    assert_eq!(
        error.detail(),
        "not run: the time for its calls has run out"
    );
    assert!(runner.calls().is_empty());
}

#[test]
fn every_call_starts_from_the_options_with_colour_and_prompts_off() {
    let vars = [
        ("GH_TOKEN", "t"),
        ("CLICOLOR_FORCE", "1"),
        ("GH_FORCE_TTY", "9"),
        ("NO_COLOR", "0"),
        ("GH_DEBUG", "api"),
        ("DEBUG", "1"),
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
    assert!(
        calls[1]
            .opts
            .timeout
            .is_some_and(|t| t <= Duration::from_secs(5))
    );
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
fn a_host_goes_where_gh_takes_it() {
    let host = |target: Target| target.with_hostname("ghe.acme.com");
    let with_repo = host(Target::repo(repo()));
    // `gh api` is sent to `GH_HOST`: its `--hostname` refuses a port.
    let login = verbs::current_login(&with_repo);
    assert_eq!(login.command_line(), "GH_HOST=ghe.acme.com gh api user");
    assert_eq!(login.env(), [("GH_HOST", "ghe.acme.com".to_owned())]);
    let view = verbs::pr_view(&with_repo, 7);
    assert_eq!(view.args().unwrap()[..3], ["api", "graphql", "-f"]);
    assert_eq!(view.env(), [("GH_HOST", "ghe.acme.com".to_owned())]);
    let ported = verbs::issue_comments(&Target::repo(repo()).with_hostname("ghe.acme.com:8443"), 7);
    assert_eq!(
        ported.command_line(),
        "GH_HOST=ghe.acme.com:8443 gh api --paginate 'repos/o/r/issues/7/comments?per_page=100'"
    );
    // `pr` and `repo` commands name it with the repository.
    let open = verbs::open_prs_for_branch(&with_repo, "b", 1);
    assert_eq!(open.args().unwrap()[4..6], ["--repo", "ghe.acme.com/o/r"]);
    assert!(open.env().is_empty());
    assert_eq!(
        verbs::repo_view(&with_repo).args().unwrap()[2],
        "ghe.acme.com/o/r"
    );
}

#[test]
fn an_empty_host_is_none() {
    let empty = Target::repo(repo()).with_hostname("");
    assert!(verbs::current_login(&empty).env().is_empty());
    let view = verbs::repo_view(&empty);
    assert_eq!(view.args().unwrap()[2], "o/r");
    assert!(view.env().is_empty());
    let clone = verbs::repo_view(&Target::default().with_hostname(""));
    assert!(clone.args().is_ok());
    assert!(clone.env().is_empty());
}

#[test]
fn a_verbs_environment_reaches_gh() {
    let runner = every_call(ok(
        r#"{"nameWithOwner":"o/r","url":"https://ghe.acme.com/o/r"}"#,
    ));
    let repository = Gh::new(&runner)
        .with_hostname("ghe.acme.com")
        .repo_view()
        .unwrap();
    assert_eq!(repository.name_with_owner, repo());
    assert_eq!(repository.hostname, "ghe.acme.com");
    let opts = &runner.calls()[0].opts;
    assert!(
        format!("{:?}", opts.env).contains("GH_HOST"),
        "{:?}",
        opts.env
    );
}

fn pr_data(pull_request: Value) -> Value {
    json!({ "data": { "repository": { "pullRequest": pull_request } } })
}

fn pr_node(author: Value, draft: bool) -> Value {
    json!({ "number": 7, "title": "t", "author": author, "state": "MERGED", "isDraft": draft,
        "isCrossRepository": true, "headRepository": { "name": "r" },
        "headRepositoryOwner": { "login": "fork" },
        "labels": { "totalCount": 1, "nodes": [{ "name": "b" }] }, "baseRefName": "main",
        "baseRefOid": "1", "headRefName": "h", "headRefOid": "2", "url": "u" })
}

fn read_pr(node: Value) -> Result<typed_gh::PullRequest, GhError> {
    let runner = every_call(ok(pr_data(node).to_string()));
    Gh::new(&runner).with_repo(repo()).pr_view(7)
}

#[test]
fn a_pull_request_is_read_without_gh_pr_view() {
    let bot = json!({ "__typename": "Bot", "login": "dependabot" });
    let runner = every_call(ok(pr_data(pr_node(bot, true)).to_string()));
    let pr = Gh::new(&runner).with_repo(repo()).pr_view(7).unwrap();
    let author = pr.author.unwrap();
    assert_eq!(
        (author.login.as_str(), author.is_bot),
        ("dependabot[bot]", true)
    );
    assert_eq!((pr.is_draft, pr.labels[0].name.as_str()), (true, "b"));
    assert_eq!(
        (pr.base_ref_oid.as_str(), pr.head_ref_oid.as_str()),
        ("1", "2")
    );
    assert_eq!(
        (pr.state.as_str(), pr.is_cross_repository),
        ("MERGED", true)
    );
    assert_eq!(pr.head_repository.as_deref(), Some("r"));
    assert_eq!(pr.head_repository_owner.as_deref(), Some("fork"));
    let line = &lines(&runner)[0];
    assert!(
        line.starts_with("gh api graphql -f owner=o -f name=r -F number=7 -f "),
        "{line}"
    );
    for selected in [
        "state",
        "isCrossRepository",
        "headRepositoryOwner",
        "totalCount",
    ] {
        assert!(line.contains(selected), "{selected}");
    }

    // The author's account is gone, and so is the fork.
    let mut node = pr_node(Value::Null, false);
    node["headRepository"] = Value::Null;
    node["headRepositoryOwner"] = Value::Null;
    let pr = read_pr(node).unwrap();
    assert_eq!((pr.author, pr.head_repository), (None, None));
    assert_eq!(pr.head_repository_owner, None);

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

#[test]
fn the_merge_state_is_read_only_when_asked_for() {
    let mut node = pr_node(Value::Null, false);
    node["mergeable"] = json!("CONFLICTING");
    node["mergeStateStatus"] = json!("DIRTY");
    node["reviewDecision"] = json!("CHANGES_REQUESTED");
    node["mergedAt"] = json!("2024-01-17T10:00:00Z");
    node["closedAt"] = json!("2024-01-17T10:00:01Z");
    let runner = every_call(ok(pr_data(node.clone()).to_string()));
    let gh = Gh::new(&runner).with_repo(repo());
    let pr = gh.pr_view_with(7, PrField::ALL).unwrap();
    assert_eq!(pr.mergeable.as_deref(), Some("CONFLICTING"));
    assert_eq!(pr.merge_state_status.as_deref(), Some("DIRTY"));
    assert_eq!(pr.review_decision.as_deref(), Some("CHANGES_REQUESTED"));
    assert_eq!(pr.merged_at.as_deref(), Some("2024-01-17T10:00:00Z"));
    assert_eq!(pr.closed_at.as_deref(), Some("2024-01-17T10:00:01Z"));
    let query = |verb: Verb<typed_gh::PullRequest>| verb.args().unwrap().last().unwrap().clone();
    let all = query(verbs::pr_view_with(&Target::repo(repo()), 7, PrField::ALL));
    for &field in PrField::ALL {
        assert!(all.contains(field.name()), "{all}");
    }

    // Only what was asked for is selected, each once, whatever the order.
    let target = Target::repo(repo());
    let two = query(verbs::pr_view_with(
        &target,
        7,
        &[PrField::MergedAt, PrField::Mergeable, PrField::MergedAt],
    ));
    assert_eq!(two.matches("mergedAt").count(), 1, "{two}");
    assert!(
        two.contains("mergeable") && !two.contains("mergeStateStatus"),
        "{two}"
    );
    assert!(!two.contains("reviewDecision"), "{two}");

    // `pr_view` asks for none of them, and reads none GitHub sends anyway.
    let plain = query(verbs::pr_view(&target, 7));
    for &field in PrField::ALL {
        assert!(!plain.contains(field.name()), "{plain}");
    }
    let pr = read_pr(pr_node(Value::Null, false)).unwrap();
    assert_eq!((pr.mergeable, pr.merge_state_status), (None, None));
    assert_eq!((pr.review_decision, pr.merged_at), (None, None));
    assert_eq!(pr.closed_at, None);

    // GitHub's null, for no decision and not merged, is `None` too.
    node["reviewDecision"] = Value::Null;
    node["mergedAt"] = Value::Null;
    node["closedAt"] = Value::Null;
    let runner = every_call(ok(pr_data(node).to_string()));
    let pr = Gh::new(&runner)
        .with_repo(repo())
        .pr_view_with(7, PrField::ALL)
        .unwrap();
    assert_eq!((pr.review_decision, pr.merged_at), (None, None));
    assert_eq!(pr.closed_at, None);
}

#[test]
fn labels_that_were_not_all_read_fail_the_read() {
    let mut node = pr_node(Value::Null, false);
    node["labels"]["totalCount"] = json!(101);
    let error = read_pr(node).unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Unreadable);
    assert!(error.detail().contains("101 labels"), "{error}");
}

#[test]
fn a_thread_with_more_comments_than_were_read_says_so() {
    let mut page = threads_page("T", "b", false);
    let thread = "/data/repository/pullRequest/reviewThreads/nodes/0/comments/totalCount";
    *page.pointer_mut(thread).unwrap() = json!(101);
    let runner = every_call(ok(page.to_string()));
    let threads = Gh::new(&runner)
        .with_repo(repo())
        .pr_review_threads(7)
        .unwrap();
    assert!(threads[0].comments_truncated);
    assert!(lines(&runner)[0].contains("totalCount"));
}

#[test]
fn a_paged_read_that_stops_short_fails() {
    let runner = every_call(ok(threads_page("T", "b", true).to_string()));
    let error = Gh::new(&runner)
        .with_repo(repo())
        .pr_review_threads(7)
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Unreadable);
    assert!(
        error
            .detail()
            .contains("gh did not read the next page of repository.pullRequest.reviewThreads"),
        "{error}"
    );
}

#[test]
fn an_unpaged_query_fails_on_errors_and_takes_an_empty_list_of_them() {
    let read = |response: Value| {
        let runner = every_call(ok(response.to_string()));
        Gh::new(&runner).graphql::<Value>("query { a }", &[])
    };
    let error = read(json!({ "data": {}, "errors": [{ "message": "gone" }] })).unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Unreadable);
    assert!(read(json!({ "data": {}, "errors": [] })).is_ok());
    assert!(read(json!({ "data": {}, "errors": null })).is_ok());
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
    let read = Gh::new(&runner)
        .with_repo(repo())
        .pr_check_rollup(7)
        .unwrap();
    assert_eq!(read.head_ref_oid, "2");
    assert!(
        matches!(&read.checks[0], Check::Run { name, conclusion: None, url: None, .. }
            if name == "c]["),
        "{:?}",
        read.checks
    );
    assert!(
        matches!(&read.checks[1], Check::Status { context, url: Some(_), .. }
            if context == "s}{"),
        "{:?}",
        read.checks
    );
    assert_eq!(read.checks.len(), 2);
    assert!(lines(&runner)[0].starts_with("gh api graphql --paginate "));

    // A commit with no checks.
    let runner = every_call(ok(rollup_page("2", "2", Value::Null).to_string()));
    let read = Gh::new(&runner)
        .with_repo(repo())
        .pr_check_rollup(7)
        .unwrap();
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
        let error = Gh::new(&runner)
            .with_repo(repo())
            .pr_check_rollup(7)
            .unwrap_err();
        assert_eq!(error.kind(), GhFailureKind::Unreadable);
        assert!(error.detail().contains("head commit changed"), "{error}");
    }

    // A page that names no commit says nothing about the head's checks.
    let empty = pr_data(json!({ "headRefOid": "2", "commits": { "nodes": [] } }));
    let runner = every_call(ok(empty.to_string()));
    let error = Gh::new(&runner)
        .with_repo(repo())
        .pr_check_rollup(7)
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Unreadable);
}

fn commit(sha: &str, message: &str) -> Value {
    json!({ "sha": sha, "author": null, "parents": [{ "sha": "p" }],
        "commit": { "message": message, "author": { "name": "N" },
            "committer": { "date": "d" } } })
}

#[test]
fn commits_and_reviews_are_read_from_every_page() {
    let runner = every_call(ok(printed(&[
        json!([commit("a", "m")]),
        json!([commit("b", "]{")]),
    ])));
    let commits = Gh::new(&runner).with_repo(repo()).pr_commits(7).unwrap();
    assert_eq!((commits.items.len(), commits.truncated), (2, false));
    assert_eq!(commits.items[1].parents[0], "p");
    assert_eq!(commits.items[1].author, None);
    assert_eq!(
        lines(&runner),
        ["gh api --paginate 'repos/o/r/pulls/7/commits?per_page=100'"]
    );

    let reviews = json!([{ "user": { "login": "o", "type": "User" },
        "author_association": "OWNER", "state": "APPROVED", "commit_id": null,
        "submitted_at": "t", "body": "" }]);
    let runner = every_call(ok(reviews.to_string()));
    let reviews = Gh::new(&runner).with_repo(repo()).pr_reviews(7).unwrap();
    assert_eq!(reviews[0].state, "APPROVED");
    assert_eq!(
        lines(&runner),
        ["gh api --paginate 'repos/o/r/pulls/7/reviews?per_page=100'"]
    );
}

#[test]
fn commits_at_githubs_cap_are_said_to_be_cut() {
    let page = |count: usize| json!(vec![commit("a", "m"); count]);
    for (count, truncated) in [(PR_COMMITS_LIMIT - 1, false), (PR_COMMITS_LIMIT, true)] {
        let runner = every_call(ok(page(count).to_string()));
        let commits = Gh::new(&runner).with_repo(repo()).pr_commits(7).unwrap();
        assert_eq!((commits.items.len(), commits.truncated), (count, truncated));
    }
}

#[test]
fn a_bot_and_a_user_of_one_name_never_share_a_login() {
    let users = [
        json!({ "login": "acme", "type": "User" }),
        json!({ "login": "acme[bot]", "type": "Bot" }),
        // Copilot's reviewer: a bot with no suffix.
        json!({ "login": "Copilot", "type": "Bot" }),
        json!({ "login": "ghost", "type": "User" }),
    ];
    let rows: Vec<Value> = users
        .into_iter()
        .map(|user| comment(1, user, "b"))
        .collect();
    let runner = every_call(ok(json!(rows).to_string()));
    let comments = Gh::new(&runner)
        .with_repo(repo())
        .issue_comments(7)
        .unwrap();
    let read: Vec<(String, bool)> = comments
        .into_iter()
        .map(|c| c.author.unwrap())
        .map(|a| (a.login, a.is_bot))
        .collect();
    let want = [
        ("acme", false),
        ("acme[bot]", true),
        ("Copilot[bot]", true),
        ("ghost", false),
    ];
    assert_eq!(read, want.map(|(login, bot)| (login.to_owned(), bot)));
}

#[test]
fn open_pull_requests_past_the_limit_are_said_to_be_cut() {
    let open = |number: u64, name: &str, owner: &str| {
        json!({ "number": number, "headRepository": { "name": name },
            "headRepositoryOwner": { "login": owner } })
    };
    let listed = json!([open(1, "R", "O"), open(2, "r", "f"),
        { "number": 3, "headRepository": null, "headRepositoryOwner": null }]);
    let runner = every_call(ok(listed.to_string()));
    let gh = Gh::new(&runner).with_repo(repo());
    let all = gh.open_prs_for_branch("feature/x", 3).unwrap();
    assert_eq!((all.items.len(), all.truncated), (3, false));
    let ours: Vec<u64> = all
        .items
        .iter()
        .filter(|pr| pr.head_is_in(&repo()))
        .map(|pr| pr.number)
        .collect();
    assert_eq!(ours, [1]);
    let cut = gh.open_prs_for_branch("feature/x", 2).unwrap();
    assert_eq!((cut.items.len(), cut.truncated), (2, true));
    assert_eq!(
        lines(&runner)[1],
        "gh pr list --state open --repo o/r --head feature/x --json \
         number,headRepository,headRepositoryOwner --limit 3"
    );
}

#[test]
fn the_repository_and_the_account_are_read() {
    let runner = every_call(ok(r#"{"owner":{"login":"acme","type":"Organization"}}"#));
    let owner = Gh::new(&runner).with_repo(repo()).repo_owner().unwrap();
    assert!(owner.is_organization);
    assert_eq!(lines(&runner), ["gh api repos/o/r"]);

    let target = Target::repo(repo());
    let empty = br#"{"owner":{"login":"","type":"User"}}"#;
    assert!(verbs::repo_owner(&target).parse(empty).is_err());
    assert!(
        verbs::current_login(&target)
            .parse(br#"{"login":""}"#)
            .is_err()
    );
    let no_host = br#"{"nameWithOwner":"o/r","url":""}"#;
    assert!(verbs::repo_view(&target).parse(no_host).is_err());
    let error = verbs::pr_view(&target, 7)
        .parse(br#"{"data":{"repository":{"pullRequest":{"number":"seven"}}}}"#)
        .unwrap_err();
    assert!(error.detail().contains("invalid type"), "{error}");
}

#[test]
fn writes_send_json_on_stdin() {
    let sha = "6b13a62d1e0f9c8b7a6d5e4f3c2b1a0e9d8c7b6a";
    let runner = every_call(ok(comment(9, Value::Null, "b").to_string()));
    let gh = Gh::new(&runner).with_repo(repo());
    let id = gh.issue_comment_create(7, "a \"q\"\nbody").unwrap().id;
    assert_eq!(id, 9);
    gh.issue_comment_edit(id, "new").unwrap();
    let status = NewStatus::new(CommitStatusState::Failure, "c", "é".repeat(200));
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
fn a_write_that_answers_nothing_succeeded() {
    for answer in ["", "\n"] {
        let runner = every_call(ok(answer));
        let gh = Gh::new(&runner).with_repo(repo());
        gh.api_write::<()>("DELETE", "repos/{owner}/{repo}/x", &json!({}))
            .unwrap();
        let value: Value = gh
            .api_write("DELETE", "repos/{owner}/{repo}/x", &json!({}))
            .unwrap();
        assert_eq!(value, Value::Null);
    }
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
        // Not GitHub's answer: a program gh could not run.
        (
            exited(1, "exec: \"git\": executable file not found in $PATH"),
            Kind::Exit,
            None,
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

    // A permission refusal is not answered with "sign in".
    let refused = failure(exited(1, "gh: Resource not accessible (HTTP 403)"));
    assert!(refused.hint().unwrap().contains("permission"), "{refused}");
    let signed_out = failure(exited(4, ""));
    assert!(signed_out.hint().unwrap().contains("gh auth login"));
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

    // The client's deadline came first: the caller's time ran out, not the
    // call's, so it does not say "timed out after 0 s".
    let error = Gh::new(&runner)
        .with_options(RunOptions::default().timeout(Duration::from_secs(60)))
        .with_deadline(Instant::now() + Duration::from_secs(30))
        .current_login()
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::Timeout);
    assert_eq!(
        error.detail(),
        "timed out: the time for its calls ran out (the client's deadline)\nFetching..."
    );
    // With no timeout of its own, too; and a call timeout that is not a
    // whole number of seconds is given exactly.
    let error = Gh::new(&runner)
        .with_deadline(Instant::now() + Duration::from_secs(30))
        .current_login()
        .unwrap_err();
    assert!(error.detail().contains("the client's deadline"), "{error}");
    let error = Gh::new(&runner)
        .with_options(RunOptions::default().timeout(Duration::from_millis(500)))
        .with_deadline(Instant::now() + Duration::from_secs(30))
        .current_login()
        .unwrap_err();
    assert_eq!(error.detail(), "timed out after 500ms\nFetching...");
    let error = Gh::new(&runner)
        .with_options(RunOptions::default().timeout(Duration::new(1, 400_000)))
        .current_login()
        .unwrap_err();
    assert_eq!(error.detail(), "timed out after 1.0004s\nFetching...");

    let signalled = failure(CommandResult::stopped(StopReason::Signal).stop_details(Some(2), None));
    assert_eq!(signalled.detail(), "stopped by SIGINT");
    let aborted = failure(fake_never_exited(StopReason::Abort));
    assert!(
        aborted
            .detail()
            .starts_with("stopped: the run was interrupted"),
        "{aborted}"
    );

    // gh's stderr does not take the place of the reason.
    let over = failure(fake_never_exited(StopReason::Output).stderr("Fetching...\n"));
    assert_eq!(over.kind(), GhFailureKind::OutputCap);
    assert_eq!(over.detail(), "fake: output\nFetching...");
    let bare = failure(CommandResult::stopped(StopReason::Output).stderr("Fetching...\n"));
    assert_eq!(
        bare.detail(),
        "gh wrote more output than allowed\nFetching..."
    );
    let spawn = StopReason::Spawn(SpawnProblem::Other);
    let lost = failure(fake_never_exited(spawn).stderr("Fetching...\n"));
    assert_eq!(lost.kind(), GhFailureKind::Spawn);
    assert_eq!(lost.detail(), "fake: spawn\nFetching...");
    // A runner that gives no reason: what gh said is all there is.
    let silent = failure(CommandResult::stopped(spawn).stderr("Fetching...\n"));
    assert_eq!(silent.detail(), "Fetching...");

    let mut cut = ok("[1]");
    cut.output_incomplete = true;
    let runner = every_call(cut);
    let error = Gh::new(&runner)
        .api_paginate::<Value>("repos/o/r/x")
        .unwrap_err();
    assert_eq!(error.kind(), GhFailureKind::OutputIncomplete);
    assert_eq!(error.detail(), "its output was cut short");
}
