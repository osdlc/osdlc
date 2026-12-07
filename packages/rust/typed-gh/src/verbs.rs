//! Every call this crate knows, as data: the arguments `gh` runs with and the
//! reading of what it prints. Nothing here starts a process.
//! [`Gh::run`](crate::Gh::run) runs a [`Verb`], and a test fakes a call by its
//! [`command`](Verb::command).
//!
//! A verb given an argument that cannot go to gh is not refused here: running
//! it is a [`Refused`](crate::GhFailureKind::Refused) error, and gh is not
//! started.

use std::ffi::OsString;

use command_seam::shell_join;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::GhError;
use crate::model::{
    CheckRollup, Comment, Commit, DESCRIPTION_LIMIT, NewStatus, Nodes, PrHead, PullRequest,
    RawCheck, RawComment, RawCommit, RawPrHead, RawPullRequest, RawReview, RawThread, RepoOwner,
    Repository, Review, ReviewThread,
};
use crate::pages::read_pages;
use crate::repo::{RepoSlug, Target};

type Parse<T> = Box<dyn Fn(&[u8]) -> Result<T, String> + Send + Sync>;

/// One `gh` call: what to run, and how to read what came back.
#[must_use = "a verb does nothing until it is run"]
pub struct Verb<T> {
    args: Vec<String>,
    input: Option<Vec<u8>>,
    env: Vec<(&'static str, String)>,
    refusal: Option<String>,
    parse: Parse<T>,
}

impl<T> Verb<T> {
    fn new(
        args: Vec<String>,
        parse: impl Fn(&[u8]) -> Result<T, String> + Send + Sync + 'static,
    ) -> Verb<T> {
        Verb {
            args,
            input: None,
            env: Vec::new(),
            refusal: None,
            parse: Box::new(parse),
        }
    }

    /// The arguments after `gh`.
    pub fn args(&self) -> &[String] {
        &self.args
    }

    /// The whole command line, `gh` first: what a runner that is bound to no
    /// binary is given.
    pub fn command(&self) -> Vec<OsString> {
        std::iter::once("gh")
            .chain(self.args.iter().map(String::as_str))
            .map(OsString::from)
            .collect()
    }

    /// The command line as an error shows it, a GraphQL query as `query=...`.
    pub fn command_line(&self) -> String {
        let words: Vec<&str> = std::iter::once("gh")
            .chain(self.args.iter().map(|arg| {
                if arg.starts_with("query=") {
                    "query=..."
                } else {
                    arg
                }
            }))
            .collect();
        shell_join(&words)
    }

    /// What is written to gh's stdin.
    pub fn input(&self) -> Option<&[u8]> {
        self.input.as_deref()
    }

    /// Writes these bytes to gh's stdin.
    pub fn with_input(mut self, input: impl Into<Vec<u8>>) -> Verb<T> {
        self.input = Some(input.into());
        self
    }

    /// Variables the call sets on gh: `GH_HOST` where gh has no flag for the
    /// host.
    pub fn env(&self) -> &[(&'static str, String)] {
        &self.env
    }

    /// Reads the stdout of a run that exited 0.
    ///
    /// # Errors
    /// [`Unreadable`](crate::GhFailureKind::Unreadable) when it is not what
    /// the call prints.
    pub fn parse(&self, stdout: &[u8]) -> Result<T, GhError> {
        (self.parse)(stdout).map_err(|problem| GhError::unreadable(self.command_line(), problem))
    }

    pub(crate) fn refusal(&self) -> Option<&str> {
        self.refusal.as_deref()
    }

    /// This verb, refused for `problem`, unless it is already refused.
    fn refuse_if(mut self, problem: Option<String>) -> Verb<T> {
        self.refusal = self.refusal.or(problem);
        self
    }
}

fn words(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| (*word).to_owned()).collect()
}

fn json<T: DeserializeOwned>(stdout: &[u8]) -> Result<T, String> {
    serde_json::from_slice(stdout).map_err(|error| error.to_string())
}

fn typed<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|error| error.to_string())
}

fn converted<R: Into<T>, T>(rows: Vec<R>) -> Vec<T> {
    rows.into_iter().map(Into::into).collect()
}

// ── any call ────────────────────────────────────────────────────────────────

/// Any `gh` call, its stdout as bytes.
pub fn raw<I, S>(args: I) -> Verb<Vec<u8>>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    Verb::new(args.into_iter().map(Into::into).collect(), |stdout| {
        Ok(stdout.to_vec())
    })
}

/// `gh api [--hostname h]`, then `middle`, then the endpoint and `after`.
fn api_call<T>(
    target: &Target,
    middle: &[&str],
    endpoint: &str,
    after: &[&str],
    parse: impl Fn(&[u8]) -> Result<T, String> + Send + Sync + 'static,
) -> Verb<T> {
    let mut args = words(&["api"]);
    if let Some(host) = &target.hostname {
        args.extend(words(&["--hostname", host]));
    }
    args.extend(words(middle));
    args.push(target.fill(endpoint));
    args.extend(words(after));
    let flag = endpoint
        .starts_with('-')
        .then(|| format!("the endpoint must not start with '-', got '{endpoint}'"));
    Verb::new(args, parse)
        .refuse_if(target.problem())
        .refuse_if(flag)
}

/// `gh api <endpoint>`: a GET against the REST API, its body read as `T`.
/// `{owner}` and `{repo}` are filled from the target's repository, or by gh.
pub fn api<T: DeserializeOwned + 'static>(target: &Target, endpoint: &str) -> Verb<T> {
    api_call(target, &[], endpoint, &[], json)
}

/// `gh api --paginate <endpoint>`: the items of every page of a REST list. A
/// page that is not a list is unreadable.
pub fn api_paginate<T: DeserializeOwned + 'static>(
    target: &Target,
    endpoint: &str,
) -> Verb<Vec<T>> {
    api_call(target, &["--paginate"], endpoint, &[], |stdout| {
        let mut items = Vec::new();
        for page in read_pages(stdout)? {
            items.extend(typed::<Vec<T>>(page)?);
        }
        Ok(items)
    })
}

/// `gh api --method <method> <endpoint> --input -`: a write, its body sent as
/// JSON on stdin and the answer read as `T`.
pub fn api_write<T: DeserializeOwned + 'static>(
    target: &Target,
    method: &str,
    endpoint: &str,
    body: &impl Serialize,
) -> Verb<T> {
    write(target, method, endpoint, body, json)
}

fn write<T>(
    target: &Target,
    method: &str,
    endpoint: &str,
    body: &impl Serialize,
    parse: impl Fn(&[u8]) -> Result<T, String> + Send + Sync + 'static,
) -> Verb<T> {
    let verb = api_call(
        target,
        &["--method", method],
        endpoint,
        &["--input", "-"],
        parse,
    );
    match serde_json::to_vec(body) {
        Ok(input) => verb.with_input(input),
        Err(error) => verb.refuse_if(Some(format!("the body is not JSON: {error}"))),
    }
}

// ── GraphQL ─────────────────────────────────────────────────────────────────

/// A GraphQL variable. gh sends a string with `-f`, as written, and the rest
/// with `-F`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum GraphqlVariable {
    /// A string, sent as written.
    String(String),
    /// A number.
    Int(i64),
    /// A boolean.
    Bool(bool),
    /// `null`.
    Null,
    /// The target repository's owner, or the clone's.
    Owner,
    /// The target repository's name, or the clone's.
    Repo,
}

/// `gh api graphql`: the response's `data`, read as `T`. A response with
/// `errors` or no `data` object fails the call. A document with a mutation or
/// subscription is refused, as is a variable named `query` or `operationName`.
pub fn graphql<T: DeserializeOwned + 'static>(
    target: &Target,
    query: &str,
    variables: &[(&str, GraphqlVariable)],
) -> Verb<T> {
    graphql_call(target, &[], query, variables, |stdout| {
        page_data(json(stdout)?)
    })
}

/// `gh api graphql --paginate`: each page's `data`, read as `T`.
///
/// The query takes `$endCursor: String` and selects
/// `pageInfo { hasNextPage endCursor }` on the one connection it pages
/// through. Otherwise as [`graphql`].
pub fn graphql_paginate<T: DeserializeOwned + 'static>(
    target: &Target,
    query: &str,
    variables: &[(&str, GraphqlVariable)],
) -> Verb<Vec<T>> {
    let unpaged =
        (!query.contains("$endCursor")).then(|| "a paged query takes $endCursor".to_owned());
    graphql_call(target, &["--paginate"], query, variables, |stdout| {
        read_pages(stdout)?.into_iter().map(page_data).collect()
    })
    .refuse_if(unpaged)
}

fn graphql_call<T>(
    target: &Target,
    flags: &[&str],
    query: &str,
    variables: &[(&str, GraphqlVariable)],
    parse: impl Fn(&[u8]) -> Result<T, String> + Send + Sync + 'static,
) -> Verb<T> {
    let mut args = words(&["api", "graphql"]);
    if let Some(host) = &target.hostname {
        args.extend(words(&["--hostname", host]));
    }
    args.extend(words(flags));
    let mut refusal = target.problem();
    if writes_or_streams(query) {
        refusal.get_or_insert("only queries are allowed".to_owned());
    }
    for (name, value) in variables {
        // gh lifts `query` and `operationName` out of the variables into the
        // request itself.
        if !is_graphql_name(name) || matches!(*name, "query" | "operationName") {
            refusal.get_or_insert(format!("bad variable name '{name}'"));
        }
        let repo = target.repo.as_ref();
        let (flag, value) = match value {
            GraphqlVariable::String(text) => ("-f", text.clone()),
            GraphqlVariable::Int(number) => ("-F", number.to_string()),
            GraphqlVariable::Bool(yes) => ("-F", yes.to_string()),
            GraphqlVariable::Null => ("-F", "null".to_owned()),
            // `-F` lets gh fill the placeholder from the clone; `-f` never fills.
            GraphqlVariable::Owner => {
                repo.map_or(("-F", "{owner}".to_owned()), |r| ("-f", r.owner.clone()))
            }
            GraphqlVariable::Repo => {
                repo.map_or(("-F", "{repo}".to_owned()), |r| ("-f", r.name.clone()))
            }
        };
        args.extend([flag.to_owned(), format!("{name}={value}")]);
    }
    args.extend(["-f".to_owned(), format!("query={query}")]);
    Verb::new(args, parse).refuse_if(refusal)
}

fn page_data<T: DeserializeOwned>(mut page: Value) -> Result<T, String> {
    if let Some(errors) = page.get("errors")
        && !errors.is_null()
        && errors.as_array().is_none_or(|list| !list.is_empty())
    {
        return Err(format!("a page has errors: {errors}"));
    }
    match page.get_mut("data").map(Value::take) {
        Some(data @ Value::Object(_)) => typed(data),
        _ => Err("a page has no data".to_owned()),
    }
}

fn is_graphql_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// Whether any operation in a GraphQL document is a `mutation` or a
/// `subscription`: such a word outside every string, comment, `{…}` and `(…)`.
fn writes_or_streams(document: &str) -> bool {
    let mut chars = document.chars().peekable();
    let mut depth = 0_u32;
    let mut word = String::new();
    loop {
        let next = chars.next();
        if let Some(c) = next
            && (c.is_ascii_alphanumeric() || c == '_')
        {
            word.push(c);
            continue;
        }
        if depth == 0 && matches!(word.as_str(), "mutation" | "subscription") {
            return true;
        }
        word.clear();
        match next {
            None => return false,
            Some('{' | '(') => depth += 1,
            Some('}' | ')') => depth = depth.saturating_sub(1),
            Some('#') => while chars.next_if(|c| *c != '\n').is_some() {},
            Some('"') => {
                // A block string `"""…"""`, else a string to the next quote.
                if chars.next_if_eq(&'"').is_some() {
                    if chars.next_if_eq(&'"').is_some() {
                        let mut quotes = 0;
                        for c in chars.by_ref() {
                            quotes = if c == '"' { quotes + 1 } else { 0 };
                            if quotes == 3 {
                                break;
                            }
                        }
                    }
                } else {
                    while let Some(c) = chars.next() {
                        match c {
                            '\\' => _ = chars.next(),
                            '"' | '\n' => break,
                            _ => {}
                        }
                    }
                }
            }
            Some(_) => {}
        }
    }
}

// ── repositories and accounts ───────────────────────────────────────────────

/// `pr` and `repo` commands name a host in `--repo`. With no
/// repository to carry it, `GH_HOST` does.
fn hosted<T>(mut verb: Verb<T>, target: &Target) -> Verb<T> {
    if let (None, Some(host)) = (&target.repo, &target.hostname) {
        verb.env.push(("GH_HOST", host.clone()));
    }
    verb.refuse_if(target.problem())
}

/// `gh repo view`: the target repository, or the clone's.
pub fn repo_view(target: &Target) -> Verb<Repository> {
    let mut args = words(&["repo", "view"]);
    args.extend(target.qualified());
    args.extend(words(&["--json", "nameWithOwner"]));
    let verb = Verb::new(args, |stdout| {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Raw {
            name_with_owner: String,
        }
        let raw: Raw = json(stdout)?;
        RepoSlug::parse(&raw.name_with_owner)
            .map(|name_with_owner| Repository { name_with_owner })
            .ok_or_else(|| format!("expected owner/name, got '{}'", raw.name_with_owner))
    });
    hosted(verb, target)
}

/// `gh api repos/{owner}/{repo}`: who owns the repository.
pub fn repo_owner(target: &Target) -> Verb<RepoOwner> {
    api_call(target, &[], "repos/{owner}/{repo}", &[], |stdout| {
        #[derive(Deserialize)]
        struct Raw {
            owner: Owner,
        }
        #[derive(Deserialize)]
        struct Owner {
            login: String,
            #[serde(rename = "type")]
            kind: String,
        }
        let owner = json::<Raw>(stdout)?.owner;
        if owner.login.is_empty() {
            return Err("the owner has no login".to_owned());
        }
        Ok(RepoOwner {
            login: owner.login,
            is_organization: owner.kind == "Organization",
        })
    })
}

/// `gh api user`: the login of the account gh is signed in as.
pub fn current_login(target: &Target) -> Verb<String> {
    api_call(target, &[], "user", &[], |stdout| {
        #[derive(Deserialize)]
        struct User {
            login: String,
        }
        let login = json::<User>(stdout)?.login;
        if login.is_empty() {
            return Err("the account has no login".to_owned());
        }
        Ok(login)
    })
}

// ── pull requests ───────────────────────────────────────────────────────────

// `gh pr view` reads the same GraphQL object as the queries here. They are sent
// through `gh api` because gh before 2.63.0 has no `--json baseRefOid`, and
// gh 2.4.0 no `headRefOid`.

/// A verb that reads what `inner` prints and makes `T` of it.
fn then<R: 'static, T>(
    inner: Verb<R>,
    make: impl Fn(R) -> Result<T, String> + Send + Sync + 'static,
) -> Verb<T> {
    let parse = inner.parse;
    Verb {
        args: inner.args,
        input: inner.input,
        env: inner.env,
        refusal: inner.refusal,
        parse: Box::new(move |stdout| make(parse(stdout)?)),
    }
}

/// The variables every query about one pull request takes.
fn pr_variables(number: u64) -> [(&'static str, GraphqlVariable); 3] {
    [
        ("owner", GraphqlVariable::Owner),
        ("name", GraphqlVariable::Repo),
        // A number past i64 is no pull request: GitHub refuses it.
        (
            "number",
            GraphqlVariable::Int(i64::try_from(number).unwrap_or(i64::MAX)),
        ),
    ]
}

/// The `data` of a query about one pull request; `T` is what it selects.
#[derive(Deserialize)]
struct PrData<T> {
    repository: PrRepository<T>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrRepository<T> {
    pull_request: T,
}

const PR_VIEW_QUERY: &str = "query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title isDraft url
      author { __typename login }
      labels(first: 100) { nodes { name } }
      baseRefName baseRefOid headRefName headRefOid
    }
  }
}";

/// The pull request, open, closed or merged, over GraphQL.
///
/// As every `gh api` call, it asks gh's default host unless the target or
/// `GH_HOST` names one.
pub fn pr_view(target: &Target, number: u64) -> Verb<PullRequest> {
    let verb = graphql::<PrData<RawPullRequest>>(target, PR_VIEW_QUERY, &pr_variables(number));
    then(verb, |data| Ok(data.repository.pull_request.into()))
}

const CHECK_ROLLUP_QUERY: &str =
    "query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      commits(last: 1) {
        nodes {
          commit {
            oid
            statusCheckRollup {
              contexts(first: 100, after: $endCursor) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  __typename
                  ... on CheckRun { name status conclusion detailsUrl }
                  ... on StatusContext { context state targetUrl }
                }
              }
            }
          }
        }
      }
    }
  }
}";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RollupPr {
    head_ref_oid: String,
    commits: Nodes<RollupNode>,
}

#[derive(Deserialize)]
struct RollupNode {
    commit: RollupCommit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RollupCommit {
    oid: String,
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
struct Rollup {
    contexts: Nodes<RawCheck>,
}

fn check_rollup(pages: Vec<PrData<RollupPr>>) -> Result<CheckRollup, String> {
    let mut head: Option<String> = None;
    let mut checks = Vec::new();
    for page in pages {
        let pr = page.repository.pull_request;
        let head = head.get_or_insert_with(|| pr.head_ref_oid.clone());
        let commits = pr.commits.nodes;
        if pr.head_ref_oid != *head || commits.iter().any(|node| node.commit.oid != *head) {
            return Err("the head commit changed while its checks were read".to_owned());
        }
        checks.extend(
            commits
                .into_iter()
                .filter_map(|node| node.commit.status_check_rollup)
                .flat_map(|rollup| rollup.contexts.nodes)
                .map(Into::into),
        );
    }
    Ok(CheckRollup {
        head_ref_oid: head.ok_or("gh printed no page")?,
        checks,
    })
}

/// The head commit with every one of its check runs and statuses, over
/// GraphQL. The checks are that commit's: a read in which the head moves, or
/// the last commit GitHub lists is not the head, is unreadable.
///
/// As every `gh api` call, it asks gh's default host unless the target or
/// `GH_HOST` names one.
pub fn pr_check_rollup(target: &Target, number: u64) -> Verb<CheckRollup> {
    let variables = pr_variables(number);
    let pages = graphql_paginate::<PrData<RollupPr>>(target, CHECK_ROLLUP_QUERY, &variables);
    then(pages, check_rollup)
}

/// `gh pr list --head <branch>`: the open pull requests whose head branch has
/// this name, at most `limit`, in GitHub's order. A fork's branch of the same
/// name matches too: see [`PrHead::head_is_in`].
pub fn open_prs_for_branch(target: &Target, branch: &str, limit: u32) -> Verb<Vec<PrHead>> {
    let mut args = words(&["pr", "list", "--state", "open"]);
    if let Some(repo) = target.qualified() {
        args.extend(["--repo".to_owned(), repo]);
    }
    args.extend(words(&[
        "--head",
        branch,
        "--json",
        "number,headRepository,headRepositoryOwner",
        "--limit",
        &limit.to_string(),
    ]));
    let verb = Verb::new(args, |stdout| json::<Vec<RawPrHead>>(stdout).map(converted));
    hosted(verb, target)
}

fn rest_list<R, T>(target: &Target, path: String) -> Verb<Vec<T>>
where
    R: DeserializeOwned + Into<T> + 'static,
    T: 'static,
{
    let pages = api_paginate::<R>(target, &format!("repos/{{owner}}/{{repo}}/{path}"));
    then(pages, |rows| Ok(converted(rows)))
}

/// A pull request's commits, oldest first. GitHub lists at most the first
/// [`PR_COMMITS_LIMIT`](crate::PR_COMMITS_LIMIT).
pub fn pr_commits(target: &Target, number: u64) -> Verb<Vec<Commit>> {
    rest_list::<RawCommit, _>(target, format!("pulls/{number}/commits"))
}

/// A pull request's reviews, a pending one of the caller's included.
pub fn pr_reviews(target: &Target, number: u64) -> Verb<Vec<Review>> {
    rest_list::<RawReview, _>(target, format!("pulls/{number}/reviews"))
}

/// The conversation comments of an issue or pull request, oldest first; not
/// review comments, which are in threads.
pub fn issue_comments(target: &Target, number: u64) -> Verb<Vec<Comment>> {
    rest_list::<RawComment, _>(target, format!("issues/{number}/comments"))
}

/// A page of 100 review threads. Threads need GraphQL: REST does not say
/// whether a thread is resolved.
const REVIEW_THREADS_QUERY: &str =
    "query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          path
          line
          originalLine
          comments(first: 100) {
            nodes { author { __typename login } body createdAt }
          }
        }
      }
    }
  }
}";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadsPr {
    review_threads: Nodes<RawThread>,
}

/// Every review thread of a pull request, with at most 100 comments each.
pub fn pr_review_threads(target: &Target, number: u64) -> Verb<Vec<ReviewThread>> {
    let variables = pr_variables(number);
    let pages = graphql_paginate::<PrData<ThreadsPr>>(target, REVIEW_THREADS_QUERY, &variables);
    then(pages, |pages| {
        Ok(pages
            .into_iter()
            .flat_map(|data| data.repository.pull_request.review_threads.nodes)
            .map(Into::into)
            .collect())
    })
}

// ── writes ──────────────────────────────────────────────────────────────────

#[derive(Serialize)]
struct CommentBody<'a> {
    body: &'a str,
}

fn comment(stdout: &[u8]) -> Result<Comment, String> {
    json::<RawComment>(stdout).map(Into::into)
}

/// Posts a conversation comment on an issue or pull request; gives it as
/// GitHub stored it.
pub fn issue_comment_create(target: &Target, number: u64, body: &str) -> Verb<Comment> {
    write(
        target,
        "POST",
        &format!("repos/{{owner}}/{{repo}}/issues/{number}/comments"),
        &CommentBody { body },
        comment,
    )
}

/// Replaces the body of a conversation comment. A `comment_id` that is not all
/// digits is refused.
pub fn issue_comment_edit(target: &Target, comment_id: &str, body: &str) -> Verb<Comment> {
    let digits = !comment_id.is_empty() && comment_id.bytes().all(|b| b.is_ascii_digit());
    write(
        target,
        "PATCH",
        &format!("repos/{{owner}}/{{repo}}/issues/comments/{comment_id}"),
        &CommentBody { body },
        comment,
    )
    .refuse_if((!digits).then(|| format!("the comment id must be digits, got '{comment_id}'")))
}

/// Sets a commit status on `sha`. A `sha` that is not 7 to 64 hex digits is
/// refused.
pub fn commit_status_create(target: &Target, sha: &str, status: &NewStatus) -> Verb<()> {
    #[derive(Serialize)]
    struct Body<'a> {
        state: crate::model::CommitStatusState,
        context: &'a str,
        description: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        target_url: Option<&'a str>,
    }
    let hex = (7..=64).contains(&sha.len()) && sha.bytes().all(|b| b.is_ascii_hexdigit());
    write(
        target,
        "POST",
        &format!("repos/{{owner}}/{{repo}}/statuses/{sha}"),
        &Body {
            state: status.state,
            context: &status.context,
            description: status.description.chars().take(DESCRIPTION_LIMIT).collect(),
            target_url: status.target_url.as_deref(),
        },
        |_| Ok(()),
    )
    .refuse_if((!hex).then(|| format!("the commit must be 7 to 64 hex digits, got '{sha}'")))
}

#[cfg(test)]
mod tests {
    use super::writes_or_streams;

    #[test]
    fn a_mutation_or_subscription_is_seen_wherever_it_stands() {
        for document in [
            "mutation { x }",
            "  # a comment\n  mutation M { x }",
            "subscription { x }",
            "query A { a } mutation B { addStar(input: {}) { id } }",
            "fragment F on User { login } mutation { x }",
            ", mutation { x }",
            r#"query { a(s: "\"") } mutation { x }"#,
        ] {
            assert!(writes_or_streams(document), "{document}");
        }
        for document in [
            "query mutationCount { x }",
            r#"query { search(query: "mutation") { mutation } } # mutation"#,
            r#"""" mutation """ query { a }"#,
            r#""" query { a }"#,
        ] {
            assert!(!writes_or_streams(document), "{document}");
        }
    }
}
