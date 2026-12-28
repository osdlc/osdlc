//! Every call this crate knows, as data: the arguments `gh` runs with and the
//! reading of what it prints. Nothing here starts a process.
//! [`Gh::run`](crate::Gh::run) runs a [`Verb`], and a test fakes a call by its
//! [`command`](Verb::command).
//!
//! A verb given an argument that cannot go to gh is refused: it has no command
//! line to run, and running it is a [`Refused`](crate::GhFailureKind::Refused)
//! error that starts nothing.

use std::ffi::OsString;

use command_seam::shell_join;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::GhError;
use crate::model::{
    CheckRollup, Comment, Commit, DESCRIPTION_LIMIT, Listing, NewStatus, Nodes, PR_COMMITS_LIMIT,
    PrField, PrHead, PullRequest, RawCheck, RawComment, RawCommit, RawPrHead, RawPullRequest,
    RawReview, RawThread, RepoOwner, Repository, Review, ReviewThread,
};
use crate::pages::read_pages;
use crate::repo::{RepoSlug, Target, gh_placeholder};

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

impl<T> std::fmt::Debug for Verb<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Verb")
            .field("command", &self.command_line())
            .field("refusal", &self.refusal)
            .finish_non_exhaustive()
    }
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
    ///
    /// # Errors
    /// [`Refused`](crate::GhFailureKind::Refused) when the verb must not be
    /// run.
    pub fn args(&self) -> Result<&[String], GhError> {
        match &self.refusal {
            Some(problem) => Err(GhError::refused(self.command_line(), problem)),
            None => Ok(&self.args),
        }
    }

    /// The whole command line, `gh` first: what a runner that is bound to no
    /// binary is given.
    ///
    /// # Errors
    /// As [`args`](Verb::args).
    pub fn command(&self) -> Result<Vec<OsString>, GhError> {
        Ok(std::iter::once("gh")
            .chain(self.args()?.iter().map(String::as_str))
            .map(OsString::from)
            .collect())
    }

    /// The command line as an error shows it: the variables the call sets
    /// first, as a shell writes them, then `gh` and its arguments, a GraphQL
    /// query as `query=...`.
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
        let set = self
            .env
            .iter()
            .map(|(name, value)| format!("{name}={} ", shell_join(&[value.as_str()])));
        set.chain(std::iter::once(shell_join(&words))).collect()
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

    /// Variables the call sets on gh: `GH_HOST`, which names the host for
    /// `gh api` and for a command given no `--repo`.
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

/// [`json`], with an empty body, as a 204 gives, read as `null`.
fn json_or_null<T: DeserializeOwned>(stdout: &[u8]) -> Result<T, String> {
    match stdout.trim_ascii() {
        b"" => typed(Value::Null),
        answer => json(answer),
    }
}

fn typed<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|error| error.to_string())
}

fn converted<R: Into<T>, T>(rows: Vec<R>) -> Vec<T> {
    rows.into_iter().map(Into::into).collect()
}

// ── any call ────────────────────────────────────────────────────────────────

/// Any `gh` call, its stdout as bytes. It takes no target: it adds no `--repo`
/// and no host, and nothing is refused.
pub fn raw<I, S>(args: I) -> Verb<Vec<u8>>
where
    I: IntoIterator<Item = S>,
    S: Into<String>,
{
    Verb::new(args.into_iter().map(Into::into).collect(), |stdout| {
        Ok(stdout.to_vec())
    })
}

/// `gh api`, then `middle`, then the endpoint and `after`, sent to the
/// target's host (see [`on_host`]).
fn api_call<T>(
    target: &Target,
    middle: &[&str],
    endpoint: &str,
    after: &[&str],
    parse: impl Fn(&[u8]) -> Result<T, String> + Send + Sync + 'static,
) -> Verb<T> {
    let mut args = words(&["api"]);
    args.extend(words(middle));
    let filled = target.fill(endpoint);
    let from_clone = gh_placeholder(&filled).map(|left| {
        format!("gh would fill '{left}' from the clone; write its value into the endpoint")
    });
    args.push(filled);
    args.extend(words(after));
    let flag = endpoint
        .starts_with('-')
        .then(|| format!("the endpoint must not start with '-', got '{endpoint}'"));
    let unnamed = endpoint.contains("{owner}") || endpoint.contains("{repo}");
    on_host(Verb::new(args, parse), target)
        .refuse_if(target.problem())
        .refuse_if(flag)
        .refuse_if(if unnamed { no_repository(target) } else { None })
        .refuse_if(from_clone)
}

/// `gh api` sends the call to the target's host, named in `GH_HOST`. Not
/// `--hostname`, which refuses a host with a port in every gh release, where
/// `GH_HOST` takes one.
fn on_host<T>(mut verb: Verb<T>, target: &Target) -> Verb<T> {
    if let Some(host) = target.host() {
        verb.env.push(("GH_HOST", host.to_owned()));
    }
    verb
}

/// Why a call about a repository cannot be made without one named: gh would
/// take the repository from the clone, whatever host is named.
fn no_repository(target: &Target) -> Option<String> {
    target
        .repo
        .is_none()
        .then(|| "no repository is named".to_owned())
}

/// `gh api <endpoint>`: a GET against the REST API, its body read as `T`.
/// `{owner}` and `{repo}` are filled from the target's repository, and refused
/// when it has none. Any other placeholder gh fills from the clone, `{branch}`
/// or gh's older `:owner`, `:repo` and `:branch`, is refused: write its value
/// into the endpoint. A list endpoint gives its first page only. An empty
/// answer is read as JSON `null`, as for [`api_write`].
pub fn api<T: DeserializeOwned + 'static>(target: &Target, endpoint: &str) -> Verb<T> {
    api_call(target, &[], endpoint, &[], json_or_null)
}

/// `gh api --paginate <endpoint>`: the items of every page of a REST list. A
/// page that is not a list is unreadable. The endpoint is filled as for
/// [`api`].
///
/// An endpoint with no `per_page` is read 100 rows a page, the most GitHub
/// gives: gh adds `per_page=100` to the first request, in every release
/// tested, and follows GitHub's links for the rest.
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
/// JSON on stdin and the answer read as `T`. An empty answer, as a 204 gives,
/// is read as JSON `null`. The endpoint is filled as for [`api`].
///
/// An [`Unreadable`](crate::GhFailureKind::Unreadable) error, or a stopped run,
/// after a write does not mean nothing was written: look before trying again.
pub fn api_write<T: DeserializeOwned + 'static>(
    target: &Target,
    method: &str,
    endpoint: &str,
    body: &impl Serialize,
) -> Verb<T> {
    write(target, method, endpoint, body, json_or_null)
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
    /// The target repository's owner. Refused when the target has none.
    Owner,
    /// The target repository's name. Refused when the target has none.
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
/// through; without them it is refused. gh pages that connection alone, so a
/// nested one, inside a list, must fit in one page. A last page that says any
/// connection has a next one fails the call, naming it. Otherwise as
/// [`graphql`].
///
/// gh pages by the first `pageInfo` in each answer, and an answer lists its
/// fields in the order the query selects them. So select the paged
/// connection's `pageInfo` before any other `pageInfo` in the query, nested
/// in its `nodes` or not: `reviewThreads(first: 100, after: $endCursor) {
/// pageInfo { hasNextPage endCursor } nodes { comments(first: 10) { pageInfo
/// { hasNextPage } } } }`. With `nodes` first, gh can take a nested
/// connection's cursor for the paged one's, and the pages it reads are wrong
/// with no error. This is not checked: telling which connection a `pageInfo`
/// belongs to needs the whole GraphQL document parsed, fragments included.
pub fn graphql_paginate<T: DeserializeOwned + 'static>(
    target: &Target,
    query: &str,
    variables: &[(&str, GraphqlVariable)],
) -> Verb<Vec<T>> {
    // The variable's own name would pass for the field.
    let rest = query.replace("$endCursor", "");
    let unpaged = [
        ("$endCursor", query),
        ("pageInfo", rest.as_str()),
        ("hasNextPage", rest.as_str()),
        ("endCursor", rest.as_str()),
    ]
    .iter()
    .find(|(needed, text)| !text.contains(needed))
    .map(|(needed, _)| format!("a paged query has {needed}"));
    graphql_call(target, &["--paginate"], query, variables, |stdout| {
        let pages = read_pages(stdout)?;
        if let Some(problem) = pages.last().and_then(unread_page) {
            return Err(problem);
        }
        pages.into_iter().map(page_data).collect()
    })
    .refuse_if(unpaged)
}

/// Why the last page is not the end, if a connection in it has a next page.
/// gh pages one connection, by the one `$endCursor`. A connection inside a
/// list has a cursor per item, so it is named as nested.
fn unread_page(page: &Value) -> Option<String> {
    let mut unread = Vec::new();
    more_pages(page.get("data").unwrap_or(page), "", false, &mut unread);
    // An outer connection first.
    let (path, nested) = unread.into_iter().min_by_key(|(_, nested)| *nested)?;
    Some(if nested {
        format!(
            "the nested connection {path} has another page, and gh pages only the \
             outer one: read it with a query of its own"
        )
    } else {
        format!("gh did not read the next page of {path}")
    })
}

/// Each connection in `value` whose `pageInfo` says there is more to read:
/// its path, such as `repository.pullRequests.nodes[3].comments`, and whether
/// it is inside a list.
fn more_pages(value: &Value, path: &str, nested: bool, out: &mut Vec<(String, bool)>) {
    match value {
        Value::Object(fields) => {
            for (name, field) in fields {
                if name == "pageInfo" && field.get("hasNextPage") == Some(&Value::Bool(true)) {
                    let at = if path.is_empty() { "the root" } else { path };
                    out.push((at.to_owned(), nested));
                }
                let inner = if path.is_empty() {
                    name.clone()
                } else {
                    format!("{path}.{name}")
                };
                more_pages(field, &inner, nested, out);
            }
        }
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                more_pages(item, &format!("{path}[{index}]"), true, out);
            }
        }
        _ => {}
    }
}

fn graphql_call<T>(
    target: &Target,
    flags: &[&str],
    query: &str,
    variables: &[(&str, GraphqlVariable)],
    parse: impl Fn(&[u8]) -> Result<T, String> + Send + Sync + 'static,
) -> Verb<T> {
    let mut args = words(&["api", "graphql"]);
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
        if matches!(value, GraphqlVariable::Owner | GraphqlVariable::Repo) {
            refusal = refusal.or_else(|| no_repository(target));
        }
        let (flag, value) = match value {
            GraphqlVariable::String(text) => ("-f", text.clone()),
            GraphqlVariable::Int(number) => ("-F", number.to_string()),
            GraphqlVariable::Bool(yes) => ("-F", yes.to_string()),
            GraphqlVariable::Null => ("-F", "null".to_owned()),
            // Empty only for a refused verb, which is never run.
            GraphqlVariable::Owner => ("-f", repo.map_or("", |r| r.owner()).to_owned()),
            GraphqlVariable::Repo => ("-f", repo.map_or("", |r| r.name()).to_owned()),
        };
        args.extend([flag.to_owned(), format!("{name}={value}")]);
    }
    args.extend(["-f".to_owned(), format!("query={query}")]);
    on_host(Verb::new(args, parse), target).refuse_if(refusal)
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
/// `subscription`: such a word outside every string, comment, `{…}` and `(…)`,
/// so also an operation, fragment or directive of that name. In a document
/// with a string left open, which GitHub refuses, either word anywhere counts.
fn writes_or_streams(document: &str) -> bool {
    let line_end = |c: char| matches!(c, '\n' | '\r');
    let mut chars = document.chars().peekable();
    let mut depth = 0_u32;
    let mut word = String::new();
    loop {
        let next = chars.next();
        if let Some(c) = next
            && (c.is_ascii_alphabetic() || c == '_' || (c.is_ascii_digit() && !word.is_empty()))
        {
            word.push(c);
            continue;
        }
        if depth == 0 && matches!(word.as_str(), "mutation" | "subscription") {
            return true;
        }
        word.clear();
        let closed = match next {
            None => return false,
            Some('{' | '(') => {
                depth += 1;
                true
            }
            Some('}' | ')') => {
                depth = depth.saturating_sub(1);
                true
            }
            Some('#') => {
                while chars.next_if(|c| !line_end(*c)).is_some() {}
                true
            }
            // A block string `"""…"""`, else a string on one line.
            Some('"') if chars.next_if_eq(&'"').is_some() => {
                chars.next_if_eq(&'"').is_none() || skip_block_string(&mut chars)
            }
            Some('"') => loop {
                match chars.next() {
                    Some('"') => break true,
                    Some('\\') if chars.next_if(|c| !line_end(*c)).is_some() => {}
                    Some(c) if c != '\\' && !line_end(c) => {}
                    _ => break false,
                }
            },
            Some(_) => true,
        };
        if !closed {
            return ["mutation", "subscription"]
                .iter()
                .any(|word| document.contains(word));
        }
    }
}

/// Reads past the `"""` that ends a block string, or to the end of the
/// document: `false`. `\"""` is three quotes in the text, not the end.
fn skip_block_string(chars: &mut impl Iterator<Item = char>) -> bool {
    let (mut quotes, mut escaped) = (0, false);
    for c in chars {
        if c != '"' {
            (quotes, escaped) = (0, c == '\\');
            continue;
        }
        quotes += 1;
        if quotes == 3 {
            if !escaped {
                return true;
            }
            (quotes, escaped) = (0, false);
        }
    }
    false
}

// ── repositories and accounts ───────────────────────────────────────────────

/// `pr` and `repo` commands name a host in `--repo`. With no
/// repository to carry it, `GH_HOST` does.
fn hosted<T>(mut verb: Verb<T>, target: &Target) -> Verb<T> {
    if let (None, Some(host)) = (&target.repo, target.host()) {
        verb.env.push(("GH_HOST", host.to_owned()));
    }
    verb.refuse_if(target.problem())
}

/// `gh repo view`: the target repository, or the clone's, with its host.
///
/// To read the clone's repository, name both on the client:
/// `with_repo(r.name_with_owner).with_hostname(r.hostname)`.
pub fn repo_view(target: &Target) -> Verb<Repository> {
    let mut args = words(&["repo", "view"]);
    args.extend(target.qualified());
    args.extend(words(&["--json", "nameWithOwner,url"]));
    let verb = Verb::new(args, |stdout| {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Raw {
            name_with_owner: String,
            url: String,
        }
        let raw: Raw = json(stdout)?;
        let name_with_owner = RepoSlug::parse(&raw.name_with_owner)
            .ok_or_else(|| format!("expected owner/name, got '{}'", raw.name_with_owner))?;
        let hostname = raw
            .url
            .split_once("://")
            .and_then(|(_, rest)| rest.split('/').next())
            .filter(|host| !host.is_empty())
            .ok_or_else(|| format!("expected the repository's URL, got '{}'", raw.url))?
            .to_owned();
        Ok(Repository {
            name_with_owner,
            hostname,
        })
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

/// The fields every pull request read selects.
const PR_VIEW_FIELDS: &str = "number title state isDraft url
      author { __typename login }
      labels(first: 100) { totalCount nodes { name } }
      isCrossRepository headRepository { name } headRepositoryOwner { login }
      baseRefName baseRefOid headRefName headRefOid";

/// The query of a pull request read, with `extra` selected too.
fn pr_view_query(extra: &[PrField]) -> String {
    let mut fields = PR_VIEW_FIELDS.to_owned();
    for field in PrField::ALL.iter().filter(|field| extra.contains(field)) {
        fields.push(' ');
        fields.push_str(field.name());
    }
    format!(
        "query($owner: String!, $name: String!, $number: Int!) {{
  repository(owner: $owner, name: $name) {{
    pullRequest(number: $number) {{
      {fields}
    }}
  }}
}}"
    )
}

/// The pull request, open, closed or merged, over GraphQL. One with more
/// labels than the 100 read is unreadable. The fields of [`PrField`] are
/// `None`: [`pr_view_with`] reads them.
///
/// It asks gh's default host unless the target or `GH_HOST` names one.
pub fn pr_view(target: &Target, number: u64) -> Verb<PullRequest> {
    pr_view_with(target, number, &[])
}

/// [`pr_view`], with the `fields` asked for read too, in the same one query.
/// A field not in `fields` is `None`.
///
/// ```
/// use typed_gh::{PrField, RepoSlug, Target, verbs};
///
/// let target = Target::repo(RepoSlug::parse("o/r").unwrap());
/// let verb = verbs::pr_view_with(&target, 7, PrField::ALL);
/// assert!(verb.args()?.iter().any(|arg| arg.contains("mergeStateStatus")));
/// # Ok::<(), typed_gh::GhError>(())
/// ```
pub fn pr_view_with(target: &Target, number: u64, fields: &[PrField]) -> Verb<PullRequest> {
    let query = pr_view_query(fields);
    let verb = graphql::<PrData<RawPullRequest>>(target, &query, &pr_variables(number));
    then(verb, |data| data.repository.pull_request.try_into())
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
        if commits.len() != 1 {
            return Err("a page does not have the head commit".to_owned());
        }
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
/// A check that has not reported, or a workflow waiting for approval, is not
/// listed: no failing check does not mean every required check passed.
pub fn pr_check_rollup(target: &Target, number: u64) -> Verb<CheckRollup> {
    let variables = pr_variables(number);
    let pages = graphql_paginate::<PrData<RollupPr>>(target, CHECK_ROLLUP_QUERY, &variables);
    then(pages, check_rollup)
}

/// True for a branch name git would accept that cannot read as a flag: the
/// TypeScript twin's rule.
fn is_branch_name(name: &str) -> bool {
    !(name.is_empty() || name == "@")
        && !name.starts_with(['-', '/'])
        && !name.ends_with(['/', '.'])
        && !name
            .chars()
            .any(|c| c <= ' ' || c == '\x7f' || "~^:?*[\\".contains(c))
        && !["..", "@{", "//"].iter().any(|part| name.contains(part))
        && name
            .split('/')
            .all(|part| !part.starts_with('.') && !part.ends_with(".lock"))
}

/// `gh pr list --head <branch>`: the open pull requests whose head branch has
/// this name, at most `limit`, in GitHub's order. A fork's branch of the same
/// name matches too, and counts towards `limit`: see [`PrHead::head_is_in`].
///
/// `truncated` says there are more than `limit`. A `branch` that is not a
/// branch name, an empty one included, is refused: gh would list every open
/// pull request. So is a `limit` of 0.
pub fn open_prs_for_branch(target: &Target, branch: &str, limit: u32) -> Verb<Listing<PrHead>> {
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
        // One more than asked for tells whether the list was cut.
        &(u64::from(limit) + 1).to_string(),
    ]));
    let most = usize::try_from(limit).unwrap_or(usize::MAX);
    let verb = Verb::new(args, move |stdout| {
        let mut items: Vec<PrHead> = converted(json::<Vec<RawPrHead>>(stdout)?);
        let truncated = items.len() > most;
        items.truncate(most);
        Ok(Listing::new(items, truncated))
    });
    hosted(verb, target)
        .refuse_if(no_repository(target))
        .refuse_if((!is_branch_name(branch)).then(|| format!("not a branch name: '{branch}'")))
        .refuse_if((limit == 0).then(|| "the limit must be at least 1".to_owned()))
}

/// Every page of a REST list under the target repository, 100 rows a page,
/// the most GitHub gives. gh's `--paginate` would add `per_page=100` itself;
/// naming it keeps the page size in the command line, not in gh.
fn rest_list<R, T>(target: &Target, path: String) -> Verb<Vec<T>>
where
    R: DeserializeOwned + Into<T> + 'static,
    T: 'static,
{
    let endpoint = format!("repos/{{owner}}/{{repo}}/{path}?per_page=100");
    let pages = api_paginate::<R>(target, &endpoint);
    then(pages, |rows| Ok(converted(rows)))
}

/// A pull request's commits, oldest first. GitHub lists at most the first
/// [`PR_COMMITS_LIMIT`], and `truncated` is set when
/// that many came: the head commit may then be missing. To know the list ends
/// at the head, compare its last sha with the head's.
pub fn pr_commits(target: &Target, number: u64) -> Verb<Listing<Commit>> {
    let commits = rest_list::<RawCommit, Commit>(target, format!("pulls/{number}/commits"));
    then(commits, |items| {
        let truncated = items.len() >= PR_COMMITS_LIMIT;
        Ok(Listing::new(items, truncated))
    })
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
            totalCount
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

/// Every review thread of a pull request, with at most 100 comments each; see
/// [`ReviewThread::comments_truncated`].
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
/// GitHub stored it. An error after gh ran does not mean nothing was written:
/// the comment may have been posted, so look before posting it again.
pub fn issue_comment_create(target: &Target, number: u64, body: &str) -> Verb<Comment> {
    write(
        target,
        "POST",
        &format!("repos/{{owner}}/{{repo}}/issues/{number}/comments"),
        &CommentBody { body },
        comment,
    )
}

/// Replaces the body of a conversation comment, by [`Comment::id`]. As with
/// every write, an error after gh ran does not mean nothing was written.
pub fn issue_comment_edit(target: &Target, comment_id: u64, body: &str) -> Verb<Comment> {
    write(
        target,
        "PATCH",
        &format!("repos/{{owner}}/{{repo}}/issues/comments/{comment_id}"),
        &CommentBody { body },
        comment,
    )
}

/// Sets a commit status on `sha`. A `sha` that is not a whole one, 40 or 64
/// hex digits, is refused, as is an empty context.
pub fn commit_status_create(target: &Target, sha: &str, status: &NewStatus) -> Verb<()> {
    #[derive(Serialize)]
    struct Body<'a> {
        state: crate::model::CommitStatusState,
        context: &'a str,
        description: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        target_url: Option<&'a str>,
    }
    let hex = matches!(sha.len(), 40 | 64) && sha.bytes().all(|b| b.is_ascii_hexdigit());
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
    .refuse_if((!hex).then(|| format!("the commit must be 40 or 64 hex digits, got '{sha}'")))
    .refuse_if(
        status
            .context
            .is_empty()
            .then(|| "the context is empty".to_owned()),
    )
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
