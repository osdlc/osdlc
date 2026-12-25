//! Runs the typed-gh conformance suite, `packages/conformance/typed-gh/suite.json`.
//!
//! The suite holds the cases this crate and the TypeScript `@osdlc/typed-gh`
//! package must agree on: same input, same result. The TypeScript package is
//! the family's reference: its generator writes every `expect` and `error`. A
//! case added on either side goes in the suite, never in one package's own
//! tests. Every section and every case runs here. The suite's sections must be
//! exactly [`SECTIONS`], and a case key or input key this test does not know
//! fails it. An `error` holds its kind only: the two implementations' messages
//! differ by design.
//!
//! No case starts a process: a fake runner answers each call from the case's
//! input. The family README lists what the suite leaves out, and why.
//!
//! An integration test, not a unit test, so it uses only the public API.

use std::collections::BTreeMap;
use std::panic::AssertUnwindSafe;

use command_seam::testing::{FakeRunner, fake_never_exited};
use command_seam::{CommandResult, StopReason};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use typed_gh::{
    Gh, GhError, GhFailureKind, GraphqlVariable, PrField, PullRequest, RepoSlug, Target, Verb,
    parse_json_pages, verbs,
};

/// Compiled in rather than read at runtime: the test binary then carries the
/// suite, and a moved or deleted suite is a build error, not a late panic.
const SUITE_JSON: &str = include_str!("../../../conformance/typed-gh/suite.json");

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Suite {
    family: String,
    reference: String,
    #[allow(
        dead_code,
        reason = "the suite format carries it; this test reads none"
    )]
    reference_version: String,
    sections: BTreeMap<String, Section>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Section {
    #[allow(dead_code, reason = "prose for the reader")]
    description: String,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    name: String,
    input: Value,
    #[serde(default)]
    expect: Option<Value>,
    #[serde(default)]
    error: Option<ErrorKind>,
    #[serde(default)]
    platforms: Option<Vec<String>>,
    #[serde(default)]
    skip: BTreeMap<String, String>,
}

/// Rejects a `message`: the suite compares error kinds only.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ErrorKind {
    kind: String,
}

/// What a case gives: its `expect`, or the kind of its `error`.
type Outcome = Result<Value, String>;

const HOST: &str = if cfg!(windows) { "windows" } else { "unix" };

/// The hosts a case's `platforms` may name.
const PLATFORMS: [&str; 2] = ["unix", "windows"];

impl Case {
    /// Whether the case names this host, or names no platform.
    fn for_this_host(&self) -> bool {
        self.platforms
            .as_ref()
            .is_none_or(|platforms| platforms.iter().any(|p| p == HOST))
    }

    fn input<T: DeserializeOwned>(&self) -> T {
        serde_json::from_value(self.input.clone())
            .unwrap_or_else(|err| panic!("{}: input: {err}", self.name))
    }

    fn want(&self) -> Outcome {
        match (&self.expect, &self.error) {
            (Some(expect), None) => Ok(expect.clone()),
            (None, Some(error)) => Err(error.kind.clone()),
            _ => panic!("{}: a case sets exactly one of expect and error", self.name),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StdoutInput {
    stdout: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ClassifyInput {
    exit_code: Option<i32>,
    #[serde(default)]
    stdout: String,
    #[serde(default)]
    stderr: String,
    stop: Option<Stop>,
}

/// How a run that never exited stopped.
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Stop {
    Timeout,
    Signal,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApiCommandInput {
    repo: Option<String>,
    hostname: Option<String>,
    endpoint: String,
    #[serde(default)]
    paginate: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GraphqlCommandInput {
    repo: Option<String>,
    hostname: Option<String>,
    query: String,
    #[serde(default)]
    variables: Vec<(String, Value)>,
    #[serde(default)]
    paginate: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnswerInput {
    stdout: String,
    #[serde(default)]
    paginate: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PullRequestInput {
    fields: Vec<String>,
    node: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BranchNameInput {
    name: String,
}

const SECTIONS: [&str; 8] = [
    "parse_json_pages",
    "classify_failure",
    "api_command",
    "graphql_command",
    "api_answer",
    "graphql_answer",
    "pull_request",
    "branch_name",
];

/// Parses the case's input as its section's, so an unknown section or input
/// key fails on every host.
fn check_input(section: &str, case: &Case) {
    match section {
        "parse_json_pages" => drop(case.input::<StdoutInput>()),
        "classify_failure" => {
            let input: ClassifyInput = case.input();
            assert!(
                input.stop.is_none() || input.exit_code.is_none(),
                "{}: a run that never exited has no exit code",
                case.name
            );
        }
        "api_command" => drop(case.input::<ApiCommandInput>()),
        "graphql_command" => drop(case.input::<GraphqlCommandInput>()),
        "api_answer" | "graphql_answer" => drop(case.input::<AnswerInput>()),
        "pull_request" => drop(case.input::<PullRequestInput>()),
        "branch_name" => drop(case.input::<BranchNameInput>()),
        other => panic!("the suite has a section this test does not know: {other}"),
    }
}

/// A query `graphql_paginate` takes: the answer sections send it, and never
/// look at it.
const PAGED_QUERY: &str = "query($endCursor: String) { viewer { repositories(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { name } } } }";

/// The target a case names. `None` when its repository is no `owner/name`:
/// the crate cannot make one, so the call is refused before anything runs.
fn target_of(repo: Option<&str>, hostname: Option<&str>) -> Option<Target> {
    let mut target = match repo {
        Some(repo) => Target::repo(RepoSlug::parse(repo)?),
        None => Target::default(),
    };
    if let Some(hostname) = hostname {
        target = target.with_hostname(hostname);
    }
    Some(target)
}

/// What the suite says of a built call: its arguments and variables, or
/// `refused`. A refusal of any other kind is a failure of the case.
fn command<T>(verb: Option<Verb<T>>) -> Result<Outcome, String> {
    let Some(verb) = verb else {
        return Ok(Err("refused".to_owned()));
    };
    Ok(match verb.args() {
        Ok(args) => {
            let env: Map<String, Value> = verb
                .env()
                .iter()
                .map(|(name, value)| ((*name).to_owned(), json!(value)))
                .collect();
            Ok(json!({ "args": args, "env": env }))
        }
        Err(error) if error.kind() == GhFailureKind::Refused => Err("refused".to_owned()),
        Err(error) => return Err(format!("expected a call or refused, got {error}")),
    })
}

/// A client whose gh answers every run with `result`.
fn answering(result: CommandResult) -> FakeRunner {
    FakeRunner::from_fn(move |_, _| Some(result.clone()))
}

/// The suite's `unreadable` for a read gh answered with what cannot be read.
/// An error of any other kind is a failure of the case.
fn read<T>(result: Result<T, GhError>, shape: impl FnOnce(T) -> Value) -> Result<Outcome, String> {
    match result {
        Ok(value) => Ok(Ok(shape(value))),
        Err(error) if error.kind() == GhFailureKind::Unreadable => Ok(Err("unreadable".to_owned())),
        Err(error) => Err(format!("expected a value or unreadable, got {error}")),
    }
}

fn variable(value: &Value) -> Result<GraphqlVariable, String> {
    Ok(match value {
        Value::String(text) => GraphqlVariable::String(text.clone()),
        // Past 2^53 the TypeScript reader cannot hold an integer exactly.
        Value::Number(n) => match n.as_i64() {
            Some(int) if int.unsigned_abs() < 1 << 53 => GraphqlVariable::Int(int),
            _ => return Err(format!("not an integer variable both read exactly: {n}")),
        },
        Value::Bool(yes) => GraphqlVariable::Bool(*yes),
        Value::Null => GraphqlVariable::Null,
        Value::Object(marker) => match marker.get("fromTarget").and_then(Value::as_str) {
            Some("owner") => GraphqlVariable::Owner,
            Some("repo") => GraphqlVariable::Repo,
            _ => return Err(format!("not a fromTarget marker: {value}")),
        },
        Value::Array(_) => return Err(format!("not a variable: {value}")),
    })
}

/// The fields of `pr` a `pull_request` case compares, as the suite writes
/// them.
fn pr_shape(pr: &PullRequest, fields: &[String]) -> Result<Value, String> {
    let mut out = Map::new();
    for field in fields {
        let value = match field.as_str() {
            "number" => json!(pr.number),
            "title" => json!(pr.title),
            "state" => json!(pr.state),
            "isDraft" => json!(pr.is_draft),
            "url" => json!(pr.url),
            "baseRefName" => json!(pr.base_ref_name),
            "baseRefOid" => json!(pr.base_ref_oid),
            "headRefName" => json!(pr.head_ref_name),
            "headRefOid" => json!(pr.head_ref_oid),
            "isCrossRepository" => json!(pr.is_cross_repository),
            "headRepositoryOwner" => json!(pr.head_repository_owner),
            "author" => match &pr.author {
                Some(actor) => json!({ "name": actor.name(), "isBot": actor.is_bot }),
                None => Value::Null,
            },
            "labels" => json!(pr.labels.iter().map(|l| &l.name).collect::<Vec<_>>()),
            "mergeable" => json!(pr.mergeable),
            "mergeStateStatus" => json!(pr.merge_state_status),
            "reviewDecision" => json!(pr.review_decision),
            "mergedAt" => json!(pr.merged_at),
            "closedAt" => json!(pr.closed_at),
            other => return Err(format!("a field this test does not compare: {other}")),
        };
        out.insert(field.clone(), value);
    }
    Ok(Value::Object(out))
}

fn run(section: &str, case: &Case) -> Result<Outcome, String> {
    Ok(match section {
        "parse_json_pages" => {
            let input: StdoutInput = case.input();
            Ok(json!({ "pages": parse_json_pages(input.stdout.as_bytes()) }))
        }
        "classify_failure" => {
            let input: ClassifyInput = case.input();
            let result = match input.stop {
                None => CommandResult::exited(input.exit_code.unwrap_or(1)),
                Some(Stop::Timeout) => fake_never_exited(StopReason::Timeout),
                Some(Stop::Signal) => fake_never_exited(StopReason::Signal),
            }
            .stdout(input.stdout.as_str())
            .stderr(input.stderr.as_str());
            let runner = answering(result);
            let Err(error) = Gh::new(&runner).raw(["api", "user"]) else {
                return Err("a failed run did not fail the call".to_owned());
            };
            Ok(json!({ "kind": error.kind().as_str(), "tooOld": error.is_too_old() }))
        }
        "api_command" => {
            let input: ApiCommandInput = case.input();
            let target = target_of(input.repo.as_deref(), input.hostname.as_deref());
            if input.paginate {
                command(target.map(|t| verbs::api_paginate::<Value>(&t, &input.endpoint)))?
            } else {
                command(target.map(|t| verbs::api::<Value>(&t, &input.endpoint)))?
            }
        }
        "graphql_command" => {
            let input: GraphqlCommandInput = case.input();
            let target = target_of(input.repo.as_deref(), input.hostname.as_deref());
            let variables: Vec<(&str, GraphqlVariable)> = input
                .variables
                .iter()
                .map(|(name, value)| Ok((name.as_str(), variable(value)?)))
                .collect::<Result<_, String>>()?;
            if input.paginate {
                command(
                    target.map(|t| verbs::graphql_paginate::<Value>(&t, &input.query, &variables)),
                )?
            } else {
                command(target.map(|t| verbs::graphql::<Value>(&t, &input.query, &variables)))?
            }
        }
        "api_answer" => {
            let input: AnswerInput = case.input();
            let runner = answering(CommandResult::exited(0).stdout(input.stdout.as_str()));
            let gh = Gh::new(&runner);
            if input.paginate {
                read(
                    gh.api_paginate::<Value>("user"),
                    |rows| json!({ "body": rows }),
                )?
            } else {
                read(gh.api::<Value>("user"), |body| json!({ "body": body }))?
            }
        }
        "graphql_answer" => {
            let input: AnswerInput = case.input();
            let runner = answering(CommandResult::exited(0).stdout(input.stdout.as_str()));
            let gh = Gh::new(&runner);
            if input.paginate {
                read(
                    gh.graphql_paginate::<Value>(PAGED_QUERY, &[]),
                    |pages| json!({ "data": pages }),
                )?
            } else {
                read(
                    gh.graphql::<Value>("{ viewer { login } }", &[]),
                    |data| json!({ "data": [data] }),
                )?
            }
        }
        "pull_request" => {
            let input: PullRequestInput = case.input();
            let asked: Vec<PrField> = PrField::ALL
                .iter()
                .copied()
                .filter(|field| input.fields.iter().any(|f| f == field.name()))
                .collect();
            let stdout = json!({ "data": { "repository": { "pullRequest": input.node } } });
            let runner = answering(CommandResult::exited(0).stdout(stdout.to_string()));
            let gh = Gh::new(&runner).with_repo(RepoSlug::parse("o/r").expect("a slug"));
            let pr = gh
                .pr_view_with(7, &asked)
                .map_err(|error| format!("no pull request was read: {error}"))?;
            Ok(json!({ "pr": pr_shape(&pr, &input.fields)? }))
        }
        "branch_name" => {
            let input: BranchNameInput = case.input();
            let target = Target::repo(RepoSlug::parse("o/r").expect("a slug"));
            let verb = verbs::open_prs_for_branch(&target, &input.name, 5);
            Ok(json!({ "branch": verb.args().is_ok() }))
        }
        other => panic!("no runner for the section {other}"),
    })
}

/// [`run`], with a panic in the crate counted as a failure of the case, so it
/// does not hide the cases after it.
fn run_caught(section: &str, case: &Case) -> Result<Outcome, String> {
    std::panic::catch_unwind(AssertUnwindSafe(|| run(section, case)))
        .unwrap_or_else(|_| Err("panicked".to_owned()))
}

#[test]
fn every_case_in_the_suite_conforms() {
    let suite: Suite = serde_json::from_str(SUITE_JSON).expect("the suite parses");
    assert_eq!(
        (suite.family.as_str(), suite.reference.as_str()),
        ("typed-gh", "ts")
    );
    assert_eq!(
        suite
            .sections
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        {
            let mut sections = SECTIONS.to_vec();
            sections.sort_unstable();
            sections
        },
        "the suite's sections are not the ones this test runs"
    );

    let mut failures = Vec::new();
    for (name, section) in &suite.sections {
        let mut ran = 0;
        for case in &section.cases {
            // Every case's shape and input are checked on every host, before
            // `platforms` filters it.
            check_input(name, case);
            let want = case.want();
            assert!(
                case.skip.values().all(|reason| !reason.trim().is_empty()),
                "{name}: {}: a skip needs a reason",
                case.name
            );
            // The TypeScript package writes every expected value, so only this
            // crate can fail a case. A misspelled host would leave it run nowhere.
            assert!(
                case.skip.keys().all(|language| language == "rust"),
                "{name}: {}: a skip names a language other than rust",
                case.name
            );
            assert!(
                case.platforms.as_ref().is_none_or(|platforms| {
                    !platforms.is_empty()
                        && platforms.iter().all(|p| PLATFORMS.contains(&p.as_str()))
                }),
                "{name}: {}: platforms is a non-empty list of {PLATFORMS:?}",
                case.name
            );
            if !case.for_this_host() {
                continue;
            }
            // A skipped case still runs, and fails once it passes, so the skip
            // goes with the fix.
            if case.skip.contains_key("rust") {
                if matches!(run_caught(name, case), Ok(got) if got == want) {
                    failures.push(format!(
                        "{name}: {}: passes now; remove its skip",
                        case.name
                    ));
                }
                continue;
            }
            ran += 1;
            match run_caught(name, case) {
                Ok(got) if got == want => {}
                Ok(got) => failures.push(format!(
                    "{name}: {}: expected {want:?}, got {got:?}",
                    case.name
                )),
                Err(msg) => failures.push(format!("{name}: {}: {msg}", case.name)),
            }
        }
        // A section none of whose cases run here would pass unseen.
        if section.cases.iter().any(Case::for_this_host) {
            assert!(ran > 0, "{name}: no case of this section runs on this host");
        }
    }
    assert!(
        failures.is_empty(),
        "{} failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
