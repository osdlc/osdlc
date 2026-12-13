//! The typed-git conformance suite: every case in
//! `packages/conformance/typed-git/`, one JSON file per section
//! (`packages/conformance/typed-git/verb_refs.json` and so on), run against
//! this crate. The TypeScript library is the reference and its generator
//! writes the expected values; this test checks that the Rust client gives
//! the same ones.
//!
//! A verb case names a method of the TypeScript client and gives its
//! arguments and options as JSON, plus the replies a fake runner gives to
//! each git call. The match in [`dispatch`] calls the Rust method that does
//! the same thing, with options built from the JSON. The result is the git
//! calls the client made, as argv, env, stdin and the rest, then the value
//! returned or the failure, converted to the reference's JSON shapes.
//!
//! The test fails on a section it does not know, on a section the suite
//! lacks, on a case it does not run, and on a case skipped for Rust that
//! passes, so a skip goes with the fix.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::ffi::OsString;
use std::io;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use command_seam::testing::{FakeCall, FakeRunner};
use command_seam::{CommandResult, CommandRunner, EnvMode, RunOptions, SpawnProblem, StopReason};
use serde_json::{Map, Value, json};
use typed_git::*;

/// The family's suite, from this crate's directory.
const SUITE_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../conformance/typed-git");

/// Every section this implementation runs.
const SECTIONS: &[&str] = &[
    "classify_failure",
    "constants",
    "empty_tree_id",
    "force_with_lease_arg",
    "git_config_env",
    "git_supports",
    "hooks_off_env",
    "parse_git_version",
    "parse_ref_rows",
    "parse_status_v2",
    "push_report",
    "resolve_git_dirs",
    "url_git_ssh_url",
    "url_is_ssh_remote",
    "url_parse_git_url",
    "url_parse_remote_repo",
    "url_parse_remote_url",
    "url_parse_repo_ref",
    "url_read_remote",
    "url_same_repo",
    "verb_config",
    "verb_history",
    "verb_objects",
    "verb_refs",
    "verb_remotes",
    "verb_repo",
    "verb_status",
    "verb_submodules",
    "verb_worktrees",
    "verb_write",
    "without_repository_vars",
];

/// The keys a case may have.
const CASE_KEYS: &[&str] = &["name", "input", "expect", "error", "platforms", "skip"];

/// The client's directory in a verb case with no `fs`.
const CLIENT_CWD: &str = "/repo";

/// The pinned git version of a verb case that names none.
const DEFAULT_GIT_VERSION: &str = "2.50.1";

const HOST: &str = if cfg!(windows) { "windows" } else { "unix" };

#[test]
fn conformance_suite() {
    // A case that panics is reported with its message; keep the default
    // hook from printing each one as well.
    std::panic::set_hook(Box::new(|_| {}));
    let mut files: Vec<PathBuf> = std::fs::read_dir(SUITE_DIR)
        .unwrap_or_else(|e| panic!("read {SUITE_DIR}: {e}"))
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();

    let mut seen = BTreeSet::new();
    let mut problems = Vec::new();
    let mut ran = 0usize;
    let mut skipped = 0usize;
    for file in &files {
        let text = std::fs::read_to_string(file).unwrap();
        let suite: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(suite["family"], "typed-git", "{}", file.display());
        assert_eq!(suite["reference"], "ts", "{}", file.display());
        let sections = suite["sections"].as_object().unwrap();
        assert_eq!(
            sections.len(),
            1,
            "{}: one section per file",
            file.display()
        );
        for (name, section) in sections {
            assert!(
                SECTIONS.contains(&name.as_str()),
                "{}: unknown section {name}",
                file.display()
            );
            assert!(seen.insert(name.clone()), "section {name} appears twice");
            for case in section["cases"].as_array().unwrap() {
                let case_name = case["name"].as_str().unwrap();
                let label = format!("{name} / {case_name}");
                for key in case.as_object().unwrap().keys() {
                    assert!(
                        CASE_KEYS.contains(&key.as_str()),
                        "{label}: unknown key {key}"
                    );
                }
                assert!(
                    case.get("error").is_none(),
                    "{label}: this family writes failures in `expect`"
                );
                let expect = case
                    .get("expect")
                    .unwrap_or_else(|| panic!("{label}: no expect"));
                if let Some(platforms) = case.get("platforms").and_then(Value::as_array)
                    && !platforms.iter().any(|p| p == HOST)
                {
                    skipped += 1;
                    continue;
                }
                let skip = case.get("skip").and_then(|s| s.get("rust"));
                if let Some(reason) = skip {
                    assert!(
                        reason.as_str().is_some_and(|r| !r.trim().is_empty()),
                        "{label}: a skip needs a reason"
                    );
                }
                ran += 1;
                let got = catch_unwind(AssertUnwindSafe(|| run(name, &case["input"])));
                let passed = matches!(&got, Ok(v) if v == expect);
                match (skip, passed) {
                    (None, true) | (Some(_), false) => {}
                    (Some(_), true) => problems.push(format!(
                        "{label}: skipped for Rust but passes; remove the skip"
                    )),
                    (None, false) => problems.push(match got {
                        Ok(v) => format!(
                            "{label}\n  input:  {}\n  expect: {}\n  got:    {}",
                            case["input"], expect, v
                        ),
                        Err(e) => format!("{label}: panicked: {}", panic_text(&e)),
                    }),
                }
            }
        }
    }
    drop(std::panic::take_hook());
    let missing: Vec<_> = SECTIONS.iter().filter(|s| !seen.contains(**s)).collect();
    assert!(missing.is_empty(), "sections the suite lacks: {missing:?}");
    assert!(ran > 0, "no case ran");
    assert!(
        problems.is_empty(),
        "{} of {ran} cases differ ({skipped} not on this platform):\n\n{}",
        problems.len(),
        problems.join("\n\n")
    );
}

fn panic_text(e: &Box<dyn std::any::Any + Send>) -> String {
    e.downcast_ref::<String>()
        .cloned()
        .or_else(|| e.downcast_ref::<&str>().map(|s| (*s).to_string()))
        .unwrap_or_default()
}

/// The result of `input` in `section`: what a case's `expect` holds.
fn run(section: &str, i: &Value) -> Value {
    match section {
        "url_parse_remote_url" => parse_remote_url(s(i, "url")).j(),
        "url_parse_remote_repo" => parse_remote_repo(s(i, "url")).j(),
        "url_parse_git_url" => parse_git_url(s(i, "url")).j(),
        "url_is_ssh_remote" => json!(is_ssh_remote(s(i, "url"))),
        "url_git_ssh_url" => git_ssh_url(s(i, "url")).j(),
        "url_parse_repo_ref" => {
            let protocol = match i.get("protocol").and_then(Value::as_str) {
                None | Some("https") => CloneProtocol::Https,
                Some("ssh") => CloneProtocol::Ssh,
                Some(p) => panic!("unknown protocol {p}"),
            };
            parse_repo_ref(s(i, "input"), protocol).j()
        }
        "url_read_remote" => {
            let aliases = i.get("aliases").cloned().unwrap_or(json!({}));
            let resolve = move |alias: &str| {
                aliases
                    .get(alias)
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            read_remote_with(s(i, "url"), &resolve).j()
        }
        "url_same_repo" => json!(same_repo(&coordinate(&i["a"]), &coordinate(&i["b"]))),
        "classify_failure" => classify_case(i),
        "push_report" => run_verb(&json!({
            "method": "push",
            "args": ["origin", "HEAD:refs/heads/main"],
            "replies": [{ "exitCode": i["exitCode"], "stdout": i["stdout"], "stderr": i["stderr"] }],
        })),
        "parse_status_v2" => parse_status_v2(s(i, "stdout")).j(),
        "parse_ref_rows" => parse_ref_rows(strs(&i["rows"])).j(),
        "parse_git_version" => parse_git_version(s(i, "output")).j(),
        "git_supports" => {
            let have = parse_git_version(&format!("git version {}", s(i, "have")))
                .expect("a readable version")
                .release;
            json!(git_supports(feature(s(i, "feature")), have))
        }
        "empty_tree_id" => json!(object_format(s(i, "format")).empty_tree_id()),
        "force_with_lease_arg" => {
            let lease = match i["expect"].as_str() {
                Some(sha) => ForceLease::at(s(i, "ref"), sha),
                None => ForceLease::absent(s(i, "ref")),
            };
            match force_with_lease_arg(&lease) {
                Ok(arg) => json!({ "returns": arg }),
                Err(f) => json!({ "fails": failure_json(&f, &|s: &str| s.to_string()) }),
            }
        }
        "constants" => constant(s(i, "constant")),
        "git_config_env" => {
            let entries: Vec<(String, String)> = i["entries"]
                .as_array()
                .unwrap()
                .iter()
                .map(|e| {
                    (
                        e[0].as_str().unwrap().to_string(),
                        e[1].as_str().unwrap().to_string(),
                    )
                })
                .collect();
            let parent = i.get("parent").cloned().unwrap_or(json!({}));
            json!(git_config_env_over(&entries, |k| parent
                .get(k)
                .and_then(Value::as_str)
                .map(str::to_string)))
        }
        "hooks_off_env" => {
            let parent = i.get("parent").cloned().unwrap_or(json!({}));
            json!(hooks_off_env_over(|k| parent
                .get(k)
                .and_then(Value::as_str)
                .map(str::to_string)))
        }
        "without_repository_vars" => without_repository_vars_case(i),
        "resolve_git_dirs" => resolve_git_dirs_case(i),
        _ if section.starts_with("verb_") => run_verb(i),
        _ => panic!("no runner for section {section}"),
    }
}

// ---------------------------------------------------------------- JSON input

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("expected a string at {key} in {v}"))
}

fn strs(v: &Value) -> Vec<&str> {
    v.as_array()
        .unwrap_or_else(|| panic!("expected a list of strings, got {v}"))
        .iter()
        .map(|x| {
            x.as_str()
                .unwrap_or_else(|| panic!("expected a string, got {x}"))
        })
        .collect()
}

fn coordinate(v: &Value) -> RepoCoordinate {
    RepoCoordinate {
        owner: s(v, "owner").to_string(),
        repo: s(v, "repo").to_string(),
        host: v.get("host").and_then(Value::as_str).map(str::to_string),
    }
}

fn feature(name: &str) -> GitFeature {
    GitFeature::ALL
        .into_iter()
        .find(|f| f.name() == name)
        .unwrap_or_else(|| panic!("no feature {name}"))
}

fn object_format(name: &str) -> ObjectFormat {
    match name {
        "sha1" => ObjectFormat::Sha1,
        "sha256" => ObjectFormat::Sha256,
        _ => panic!("no object format {name}"),
    }
}

fn object_type(name: &str) -> ObjectType {
    match name {
        "blob" => ObjectType::Blob,
        "tree" => ObjectType::Tree,
        "commit" => ObjectType::Commit,
        "tag" => ObjectType::Tag,
        _ => panic!("no object type {name}"),
    }
}

/// Replaces every string in `v` by `f(string)`, deeply.
fn map_strings(v: &Value, f: &dyn Fn(&str) -> String) -> Value {
    match v {
        Value::String(x) => Value::String(f(x)),
        Value::Array(xs) => Value::Array(xs.iter().map(|x| map_strings(x, f)).collect()),
        Value::Object(m) => Value::Object(
            m.iter()
                .map(|(k, x)| (k.clone(), map_strings(x, f)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// A verb's positional arguments: a `null` or a missing one is left out.
struct Args<'a>(&'a [Value]);

impl<'a> Args<'a> {
    fn get(&self, i: usize) -> Option<&'a Value> {
        self.0.get(i).filter(|v| !v.is_null())
    }
    fn s(&self, i: usize) -> &'a str {
        self.os(i)
            .unwrap_or_else(|| panic!("argument {i} must be a string"))
    }
    fn os(&self, i: usize) -> Option<&'a str> {
        self.get(i).map(|v| {
            v.as_str()
                .unwrap_or_else(|| panic!("argument {i} must be a string, got {v}"))
        })
    }
    /// A list argument; a lone string is a list of one, as TypeScript's
    /// `string | string[]` parameters take it.
    fn list(&self, i: usize) -> Vec<&'a str> {
        match self.get(i) {
            None => Vec::new(),
            Some(Value::String(one)) => vec![one.as_str()],
            Some(v) => strs(v),
        }
    }
    /// The rest of the arguments from `i`, as strings.
    fn rest(&self, i: usize) -> Vec<&'a str> {
        self.0.iter().skip(i).map(|v| v.as_str().unwrap()).collect()
    }
}

/// A verb's options: a `null` or a missing one is left out.
struct Opts<'a>(&'a Map<String, Value>);

impl<'a> Opts<'a> {
    fn get(&self, k: &str) -> Option<&'a Value> {
        self.0.get(k).filter(|v| !v.is_null())
    }
    /// A boolean option that is unset when absent: git's own default, which
    /// `false` (`--no-prune`, `--no-rebase`) would override.
    fn tri<T>(&self, x: T, k: &str, set: fn(T, bool) -> T) -> T {
        match self.get(k) {
            Some(v) => set(
                x,
                v.as_bool()
                    .unwrap_or_else(|| panic!("option {k} must be a boolean")),
            ),
            None => x,
        }
    }
    fn b(&self, k: &str) -> bool {
        self.get(k).is_some_and(|v| {
            v.as_bool()
                .unwrap_or_else(|| panic!("option {k} must be a boolean"))
        })
    }
    fn s(&self, k: &str) -> Option<&'a str> {
        self.get(k).map(|v| {
            v.as_str()
                .unwrap_or_else(|| panic!("option {k} must be a string, got {v}"))
        })
    }
    fn n(&self, k: &str) -> Option<u64> {
        self.get(k).map(|v| {
            v.as_u64()
                .unwrap_or_else(|| panic!("option {k} must be a count, got {v}"))
        })
    }
    fn list(&self, k: &str) -> Option<Vec<&'a str>> {
        self.get(k).map(strs)
    }
}

fn config_scope(o: &Opts<'_>) -> Option<ConfigScope> {
    o.s("scope").map(|x| match x {
        "local" => ConfigScope::Local,
        "global" => ConfigScope::Global,
        "system" => ConfigScope::System,
        _ => panic!("no scope {x}"),
    })
}

fn ref_sets(v: &Value) -> RefSets {
    let mut sets = RefSets::new();
    for (key, all, matching) in [
        (
            "branches",
            RefSets::all_branches as fn(RefSets) -> RefSets,
            RefSets::branches_matching as fn(RefSets, String) -> RefSets,
        ),
        ("tags", RefSets::all_tags, RefSets::tags_matching),
        ("remotes", RefSets::all_remotes, RefSets::remotes_matching),
    ] {
        match v.get(key) {
            None | Some(Value::Null) | Some(Value::Bool(false)) => {}
            Some(Value::Bool(true)) => sets = all(sets),
            Some(Value::String(p)) => sets = matching(sets, p.clone()),
            Some(other) => panic!("{key}: {other}"),
        }
    }
    if let Some(globs) = v.get("glob").filter(|g| !g.is_null()) {
        for g in strs(globs) {
            sets = sets.glob(g);
        }
    }
    sets
}

fn lease(v: &Value) -> ForceWithLease {
    let one = |l: &Value| match l["expect"].as_str() {
        Some(sha) => ForceLease::at(s(l, "ref"), sha),
        None => ForceLease::absent(s(l, "ref")),
    };
    match v {
        Value::Bool(true) => ForceWithLease::Unpinned,
        Value::Array(ls) => ls.iter().map(one).collect::<Vec<_>>().into(),
        Value::Object(_) => one(v).into(),
        other => panic!("forceWithLease: {other}"),
    }
}

fn push_options(o: &Opts<'_>) -> PushOptions {
    let mut p = PushOptions::new()
        .atomic(o.b("atomic"))
        .delete(o.b("delete"));
    if let Some(l) = o.get("forceWithLease")
        && l != &Value::Bool(false)
    {
        p = p.force_with_lease(lease(l));
    }
    p
}

// ---------------------------------------------------------------- the fake runner

/// One canned answer to a git call, as [`CommandResult`].
fn result_of(r: &Value) -> CommandResult {
    let text = |k: &str| {
        r.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .as_bytes()
            .to_vec()
    };
    let error = r.get("error").and_then(Value::as_str).map(str::to_string);
    let signal = r
        .get("signal")
        .and_then(Value::as_str)
        .map(|name| match name {
            "SIGHUP" => 1,
            "SIGINT" => 2,
            "SIGKILL" => 9,
            "SIGTERM" => 15,
            _ => panic!("no signal {name}"),
        });
    let mut out = match r.get("stopped").and_then(Value::as_str) {
        None => {
            CommandResult::exited(r.get("exitCode").and_then(Value::as_i64).unwrap_or(0) as i32)
        }
        Some(why) => {
            let reason = match why {
                "spawn" => StopReason::Spawn(match error.as_deref() {
                    Some(e) if e.contains("ENOENT") => SpawnProblem::NotFound,
                    Some(e) if e.contains("EACCES") => SpawnProblem::NotExecutable,
                    _ => SpawnProblem::Other,
                }),
                "timeout" => StopReason::Timeout,
                "abort" => StopReason::Abort,
                "signal" => StopReason::Signal,
                "output" => StopReason::Output,
                _ => panic!("no stop reason {why}"),
            };
            CommandResult::stopped(reason).stop_details(signal, error)
        }
    };
    out = out.stdout(text("stdout")).stderr(text("stderr"));
    out.output_incomplete = r
        .get("outputIncomplete")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    out
}

/// A runner that answers from `replies` in order, then exit 0 with no output.
fn fake_runner(replies: &Value) -> Arc<FakeRunner> {
    let queue: VecDeque<CommandResult> = replies
        .as_array()
        .map(|rs| rs.iter().map(result_of).collect())
        .unwrap_or_default();
    let queue = Mutex::new(queue);
    Arc::new(FakeRunner::from_fn(move |_, _| {
        Some(
            queue
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| CommandResult::exited(0)),
        )
    }))
}

/// One git call as the suite records it.
fn call_json(call: &FakeCall, client_cwd: &str, unroot: &dyn Fn(&str) -> String) -> Value {
    let mut out = Map::new();
    out.insert(
        "argv".into(),
        call.args
            .iter()
            .map(|a| unroot(&a.to_string_lossy()))
            .collect(),
    );
    let opts: &RunOptions = &call.opts;
    if let Some(cwd) = &opts.cwd {
        let tmp = std::env::temp_dir();
        let cwd = if *cwd == tmp || tmp.canonicalize().is_ok_and(|t| *cwd == t) {
            "<tmp>".to_string()
        } else {
            unroot(&cwd.to_string_lossy())
        };
        if cwd != client_cwd {
            out.insert("cwd".into(), json!(cwd));
        }
    }
    let env: BTreeMap<String, Value> = match &opts.env {
        EnvMode::Inherit => BTreeMap::new(),
        EnvMode::Extend(m) => m
            .iter()
            .map(|(k, v)| {
                let v = v
                    .as_ref()
                    .map_or(Value::Null, |v| json!(unroot(&v.to_string_lossy())));
                (k.to_string_lossy().into_owned(), v)
            })
            .collect(),
        EnvMode::Replace(m) => m
            .iter()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    json!(unroot(&v.to_string_lossy())),
                )
            })
            .collect(),
    };
    if !env.is_empty() {
        out.insert("env".into(), json!(env));
    }
    if let Some(input) = &opts.input {
        out.insert(
            "input".into(),
            json!(unroot(&String::from_utf8_lossy(input))),
        );
    }
    if let Some(t) = opts.timeout {
        out.insert("timeoutMs".into(), json!(t.as_millis() as u64));
    }
    if let Some(m) = opts.max_output_bytes {
        out.insert("maxOutputBytes".into(), json!(m));
    }
    Value::Object(out)
}

/// A failure message as the suite records it: without the
/// `typed-git: <name>: ` lead some messages carry, which names the function
/// in each language's own spelling (`cached_checkout` here, `cachedCheckout`
/// in TypeScript).
fn message_of(message: &str) -> String {
    if let Some(rest) = message.strip_prefix("typed-git: ")
        && let Some((name, tail)) = rest.split_once(": ")
        && !name.is_empty()
        && name.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_')
    {
        return tail.to_string();
    }
    message.to_string()
}

/// A failure as the suite records it: the kind and message, and the line a
/// parse could not read when there is one; or only the kind for an argument
/// refused before git ran, whose message is each language's own.
fn failure_json(f: &GitFailure, unroot: &dyn Fn(&str) -> String) -> Value {
    if f.kind() == GitFailureKind::Refused {
        return json!({ "kind": "refused" });
    }
    let mut out = json!({ "kind": f.kind().as_str(), "message": message_of(&unroot(f.message())) });
    if let Some(line) = f.unreadable() {
        out["unreadable"] = json!(line);
    }
    out
}

// ---------------------------------------------------------------- verbs

static SCRATCH: AtomicUsize = AtomicUsize::new(0);

/// A scratch directory with the folders and files a case's `fs` lists.
fn scratch(fs: &Value) -> PathBuf {
    let n = SCRATCH.fetch_add(1, Ordering::SeqCst);
    let root =
        std::env::temp_dir().join(format!("typed-git-conformance-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = root.canonicalize().unwrap();
    for d in fs.get("dirs").map(strs).unwrap_or_default() {
        std::fs::create_dir_all(root.join(d)).unwrap();
    }
    if let Some(files) = fs.get("files").and_then(Value::as_object) {
        for (f, text) in files {
            let path = root.join(f);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text.as_str().unwrap()).unwrap();
        }
    }
    root
}

/// Removes a scratch directory when the case ends, however it ends.
struct Scratch(Option<PathBuf>);

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Some(root) = &self.0 {
            let _ = std::fs::remove_dir_all(root);
        }
    }
}

/// What a verb case expects: the calls, then the value returned or the failure.
fn run_verb(input: &Value) -> Value {
    let guard = Scratch(input.get("fs").map(scratch));
    let root = guard.0.as_ref().map(|r| r.to_string_lossy().into_owned());
    let enroot = |s: &str| match &root {
        Some(r) => s.replace("<root>", r),
        None => s.to_string(),
    };
    let unroot = |s: &str| match &root {
        Some(r) => s.replace(r.as_str(), "<root>"),
        None => s.to_string(),
    };
    let cwd = root.clone().unwrap_or_else(|| CLIENT_CWD.to_string());
    let client_cwd = if root.is_some() { "<root>" } else { CLIENT_CWD };

    let replies = map_strings(input.get("replies").unwrap_or(&json!([])), &enroot);
    let fake = fake_runner(&replies);
    let client = map_strings(input.get("client").unwrap_or(&json!({})), &enroot);
    let git = client_of(&cwd, &client, fake.clone());

    let method = s(input, "method");
    let args = map_strings(input.get("args").unwrap_or(&json!([])), &enroot);
    let args = Args(args.as_array().unwrap());
    let options = map_strings(input.get("options").unwrap_or(&json!({})), &enroot);
    let opts = Opts(options.as_object().unwrap());
    let git = git.with_call(&call_options(&opts));

    let outcome = match dispatch(&git, method, &args, &opts) {
        Ok(v) => ("returns", map_strings(&v, &unroot)),
        Err(f) => ("fails", failure_json(&f, &unroot)),
    };
    let calls: Vec<Value> = fake
        .calls()
        .iter()
        .map(|c| call_json(c, client_cwd, &unroot))
        .collect();
    let mut out = Map::new();
    out.insert("calls".into(), Value::Array(calls));
    out.insert(outcome.0.into(), outcome.1);
    Value::Object(out)
}

fn client_of(cwd: &str, c: &Value, runner: Arc<FakeRunner>) -> Git {
    let mut git = Git::new(cwd).with_runner(runner as Arc<dyn CommandRunner>);
    if let Some(d) = c.get("gitDir").and_then(Value::as_str) {
        git = git.with_git_dir(d);
    }
    if let Some(d) = c.get("workTree").and_then(Value::as_str) {
        git = git.with_work_tree(d);
    }
    if let Some(env) = c.get("env").and_then(Value::as_object) {
        for (k, v) in env {
            git = match v.as_str() {
                Some(v) => git.with_env(k, v),
                None => git.with_env_removed(k),
            };
        }
    }
    if let Some(config) = c.get("config").and_then(Value::as_array) {
        for pair in config {
            git = git.with_config(pair[0].as_str().unwrap(), pair[1].as_str().unwrap());
        }
    }
    if let Some(ms) = c.get("timeoutMs").and_then(Value::as_u64) {
        git = git.with_timeout(Duration::from_millis(ms));
    }
    match c.get("gitVersion") {
        Some(Value::Null) => {}
        v => {
            let text = v.and_then(Value::as_str).unwrap_or(DEFAULT_GIT_VERSION);
            let version =
                parse_git_version(&format!("git version {text}")).expect("a readable version");
            git = git.with_git_version(version);
        }
    }
    git
}

/// The per-call settings among a case's options: env, config, a timeout, stdin.
fn call_options(o: &Opts<'_>) -> CallOptions {
    let mut call = CallOptions::new();
    if let Some(env) = o.get("env").and_then(Value::as_object) {
        for (k, v) in env {
            call = match v.as_str() {
                Some(v) => call.env(k, v),
                None => call.env_remove(k),
            };
        }
    }
    if let Some(config) = o.get("config").and_then(Value::as_array) {
        for pair in config {
            call = call.config(pair[0].as_str().unwrap(), pair[1].as_str().unwrap());
        }
    }
    if let Some(ms) = o.n("timeoutMs") {
        call = call.timeout(Duration::from_millis(ms));
    }
    if let Some(input) = o.s("input") {
        call = call.input(input.as_bytes().to_vec());
    }
    call
}

type Outcome = Result<Value, GitFailure>;

fn ok<T: J>(r: Result<T, GitFailure>) -> Outcome {
    r.map(|v| v.j())
}

/// Calls the Rust method that does what the TypeScript `method` does.
#[allow(clippy::too_many_lines)]
fn dispatch(git: &Git, method: &str, a: &Args<'_>, o: &Opts<'_>) -> Outcome {
    match method {
        // ---- the client
        "version" => ok(git.version()),
        "raw" => Ok(command_json(&git.raw(a.list(0)), false)),
        "rawBytes" => Ok(command_json(&git.raw(a.list(0)), true)),
        "rawChecked" => git.raw_checked(a.list(0)).map(|r| command_json(&r, false)),

        // ---- config
        "configGet" => ok(git.config_get(a.s(0), config_scope(o))),
        "configGetAll" => ok(git.config_get_all(a.s(0), config_scope(o))),
        "configGetBool" => ok(git.config_get_bool(a.s(0), config_scope(o))),
        "configGetRegexp" => ok(git.config_get_regexp(a.s(0), config_scope(o))),
        "configSet" => ok(git.config_set(a.s(0), a.s(1), config_scope(o))),
        "configAdd" => ok(git.config_add(a.s(0), a.s(1), config_scope(o))),
        "configUnsetAll" => ok(git.config_unset_all(a.s(0), config_scope(o))),
        "configRemoveSection" => ok(git.config_remove_section(a.s(0))),

        // ---- history
        "showAtRev" => ok(git.show_at_rev(a.s(0), a.s(1))),
        "showAtRevChecked" => ok(git.show_at_rev_checked(a.s(0), a.s(1))),
        "fileBytesAt" => git
            .file_bytes_at(a.s(0), a.s(1))
            .map(|b| b.map_or(Value::Null, |b| bytes_json(&b))),
        "mergeBase" => ok(git.merge_base(a.s(0), a.s(1))),
        "mergeBaseIndependent" => ok(git.merge_base_independent(&a.list(0))),
        "mergeBaseOctopus" => ok(git.merge_base_octopus(&a.list(0))),
        "logSubject" => ok(git.log_subject(a.s(0))),
        "diffNameOnly" => {
            let mut d = DiffNameOnlyOptions::new()
                .cached(o.b("cached"))
                .no_renames(o.b("noRenames"));
            if let Some(f) = o.s("diffFilter") {
                d = d.diff_filter(f);
            }
            if let Some(t) = o.n("renameThreshold") {
                d = d.rename_threshold(t as u8);
            }
            if let Some(r) = o.list("rangeArgs") {
                d = d.range_args(r);
            }
            if let Some(p) = o.list("paths") {
                d = d.paths(p);
            }
            ok(git.diff_name_only(&d))
        }
        "diffStat" => {
            let mut d = DiffStatOptions::new();
            if let Some(r) = o.list("rangeArgs") {
                d = d.range_args(r);
            }
            if let Some(p) = o.list("paths") {
                d = d.paths(p);
            }
            ok(git.diff_stat(&d))
        }
        "diffCheck" => {
            let mut d = DiffCheckOptions::new();
            if let Some(p) = o.list("paths") {
                d = d.paths(p);
            }
            ok(git.diff_check(&d))
        }
        "diffNameStatus" => {
            let mut d = DiffNameStatusOptions::new()
                .cached(o.b("cached"))
                .no_renames(o.b("noRenames"));
            if let Some(r) = o.s("range") {
                d = d.range(r);
            }
            if let Some(t) = o.n("renameThreshold") {
                d = d.rename_threshold(t as u8);
            }
            if let Some(w) = o.s("ignoreSubmodules") {
                d = d.ignore_submodules(ignore_submodules(w));
            }
            if let Some(p) = o.list("paths") {
                d = d.paths(p);
            }
            ok(git.diff_name_status(&d))
        }
        "diffText" => {
            let mut d = DiffTextOptions::new()
                .staged(o.b("staged"))
                .binary(o.b("binary"))
                .find_renames(o.b("findRenames"));
            if let Some(c) = o.n("context") {
                d = d.context(c as u32);
            }
            if let Some(p) = o.list("paths") {
                d = d.paths(p);
            }
            ok(git.diff_text(a.os(0), &d))
        }
        "diffAddedFile" => ok(git.diff_added_file(a.s(0), o.n("context").map(|c| c as u32))),
        "diffNoIndex" => {
            let mut d = DiffNoIndexOptions::new()
                .binary(o.b("binary"))
                .find_renames(o.b("findRenames"))
                .stat(o.b("stat"))
                .numstat(o.b("numstat"));
            if let Some(c) = o.n("context") {
                d = d.context(c as u32);
            }
            ok(git.diff_no_index(a.s(0), a.s(1), &d))
        }
        "log" | "logLines" | "logOneline" => {
            let l = log_options(o);
            match method {
                "log" => ok(git.log(&l)),
                "logLines" => ok(git.log_lines(&l)),
                _ => ok(git.log_oneline(&l)),
            }
        }
        "revListCount" => {
            let mut r = RevSelection::new();
            if let Some(x) = o.s("rev") {
                r = r.rev(x);
            }
            if let Some(x) = o.s("range") {
                r = r.range(x);
            }
            if let Some(x) = o.get("refSets") {
                r = r.ref_sets(ref_sets(x));
            }
            if let Some(x) = o.list("notRefs") {
                r = r.not_refs(x);
            }
            if let Some(x) = o.get("notRefSets") {
                r = r.not_ref_sets(ref_sets(x));
            }
            if let Some(p) = o.list("paths") {
                r = r.paths(p);
            }
            ok(git.rev_list_count(&r))
        }
        "reflog" => {
            let mut r = ReflogOptions::new();
            if let Some(n) = o.n("maxCount") {
                r = r.max_count(n as usize);
            }
            ok(git.reflog(a.os(0).unwrap_or("HEAD"), &r))
        }
        "diffTree" | "diffTreeNumstat" => {
            let mut d = DiffTreeOptions::new()
                .root(o.b("root"))
                .no_renames(o.b("noRenames"))
                .find_renames(o.b("findRenames"));
            if let Some(p) = o.list("paths") {
                d = d.paths(p);
            }
            if method == "diffTree" {
                ok(git.diff_tree(a.s(0), &d))
            } else {
                ok(git.diff_tree_numstat(a.s(0), &d))
            }
        }
        "grep" => {
            let mut g = GrepOptions::new()
                .extended_regexp(o.b("extendedRegexp"))
                .line_number(o.b("lineNumber"))
                .no_color(o.b("noColor"));
            if let Some(r) = o.s("rev") {
                g = g.rev(r);
            }
            if let Some(p) = o.list("paths") {
                g = g.paths(p);
            }
            ok(git.grep(a.s(0), &g))
        }
        "isAncestor" => ok(git.is_ancestor(a.s(0), a.s(1))),
        "aheadBehind" => ok(git.ahead_behind(a.s(0), a.s(1))),
        "cherry" => ok(git.cherry(a.s(0), a.os(1))),
        "commitPaths" => ok(git.commit_paths(a.s(0))),
        "shortSha" => ok(git.short_sha(a.s(0), o.n("length").map(|n| n as usize))),

        // ---- objects
        "forEachRef" => {
            let mut f = ForEachRefOptions::new();
            if let Some(x) = o.s("format") {
                f = f.format(x);
            }
            if let Some(x) = o.s("sort") {
                f = f.sort(x);
            }
            if let Some(n) = o.n("count") {
                f = f.count(n as usize);
            }
            if let Some(x) = o.s("contains") {
                f = f.contains(x);
            }
            ok(git.for_each_ref(&a.list(0), &f))
        }
        "refs" => ok(git.refs(&a.list(0))),
        "lsTree" => {
            let mut l = LsTreeOptions::new()
                .recursive(o.b("recursive"))
                .long(o.b("long"));
            if let Some(p) = o.list("paths") {
                l = l.paths(p);
            }
            ok(git.ls_tree(a.s(0), &l))
        }
        "commitTree" => {
            let spec = a.get(1).expect("commitTree options");
            let parents = spec.get("parents").map(strs).unwrap_or_default();
            ok(git.commit_tree(a.s(0), &parents, s(spec, "message")))
        }
        "readTree" => ok(git.read_tree(a.s(0))),
        "writeTree" => ok(git.write_tree()),
        "hashObject" => {
            let mut h = HashObjectOptions::new().write(o.b("write"));
            if let Some(t) = o.s("type") {
                h = h.object_type(object_type(t));
            }
            ok(git.hash_object(a.s(0), &h))
        }
        "hashObjectFile" => {
            let mut h = HashObjectFileOptions::new()
                .write(o.b("write"))
                .no_filters(o.b("noFilters"));
            if let Some(t) = o.s("type") {
                h = h.object_type(object_type(t));
            }
            ok(git.hash_object_file(a.s(0), &h))
        }
        "mktree" => {
            let entries: Vec<MktreeEntry> = a
                .get(0)
                .and_then(Value::as_array)
                .unwrap()
                .iter()
                .map(|e| {
                    let mut m = MktreeEntry::new(s(e, "mode"), s(e, "sha"), s(e, "path"));
                    if let Some(t) = e.get("type").and_then(Value::as_str) {
                        m = m.object_type(object_type(t));
                    }
                    m
                })
                .collect();
            ok(git.mktree(&entries))
        }
        "updateRef" => {
            let spec = a.get(2).expect("updateRef options");
            let old = spec.get("oldSha").and_then(Value::as_str);
            let reason = spec.get("reason").and_then(Value::as_str);
            ok(git.update_ref(a.s(0), a.s(1), old, reason))
        }
        "deleteRef" => ok(git.delete_ref(a.s(0), s(a.get(1).unwrap(), "expected"))),
        "mergeTree" => ok(git.merge_tree(a.s(0), a.s(1), o.s("mergeBase"))),
        "catFileBatch" => ok(git.cat_file_batch(&a.list(0), &cat_file_options(o))),
        "catFileBatchChunks" => {
            let chunks = git.cat_file_batch_chunks(&a.list(0), &cat_file_options(o))?;
            let mut out = Vec::new();
            for chunk in chunks {
                out.push(chunk?.j());
            }
            Ok(Value::Array(out))
        }
        "objectFormat" => git.object_format().map(|f| json!(f.as_str())),

        // ---- refs
        "revParse" => ok(git.rev_parse(a.rest(0))),
        "resolveRef" => ok(git.resolve_ref(a.s(0))),
        "hasHistory" => ok(git.has_history()),
        "headRef" => ok(git.head_ref()),
        "symbolicRef" => ok(git.symbolic_ref(a.s(0))),
        "currentBranch" => ok(git.current_branch()),
        "branches" => ok(git.branches(a.os(0))),
        "branchExists" => ok(git.branch_exists(a.s(0))),
        "objectExists" => ok(git.object_exists(a.s(0))),

        // ---- remotes
        "remotes" => ok(git.remotes()),
        "remoteGetUrl" => {
            ok(git.remote_get_url(a.s(0), &RemoteGetUrlOptions::new().push(o.b("push"))))
        }
        "remoteGetUrls" => {
            ok(git.remote_get_urls(a.s(0), &RemoteGetUrlOptions::new().push(o.b("push"))))
        }
        "remoteHead" => ok(git.remote_head(a.s(0))),
        "remoteOwnerRepo" => ok(git.remote_owner_repo(a.os(0))),
        "lsRemote" => {
            let mut l = LsRemoteOptions::new().heads(o.b("heads")).tags(o.b("tags"));
            if let Some(p) = a.os(1) {
                l = l.pattern(p);
            }
            ok(git.ls_remote(a.s(0), &l))
        }
        "fetch" => {
            let mut f = o
                .tri(FetchOptions::new(), "prune", FetchOptions::prune)
                .quiet(o.b("quiet"))
                .no_write_fetch_head(o.b("noWriteFetchHead"))
                .no_tags(o.b("noTags"));
            match a.get(1) {
                None => {}
                Some(Value::String(r)) => f = f.refspec(r.clone()),
                Some(list) => f = f.refspecs(strs(list)),
            }
            if let Some(r) = o.s("refmap") {
                f = f.refmap(r);
            }
            if let Some(d) = o.n("depth") {
                f = f.depth(d as u32);
            }
            ok(git.fetch(a.s(0), &f))
        }
        "fetchMany" => {
            let mut f = o
                .tri(FetchManyOptions::new(), "prune", FetchManyOptions::prune)
                .quiet(o.b("quiet"))
                .no_write_fetch_head(o.b("noWriteFetchHead"))
                .no_tags(o.b("noTags"));
            if let Some(j) = o.n("jobs") {
                f = f.jobs(j as u32);
            }
            ok(git.fetch_many(&a.list(0), &f))
        }
        "init" => {
            let mut i = InitOptions::new().bare(o.b("bare")).quiet(o.b("quiet"));
            if let Some(p) = a.os(0) {
                i = i.path(p);
            }
            if let Some(b) = o.s("initialBranch") {
                i = i.initial_branch(b);
            }
            ok(git.init(&i))
        }
        "clone" => {
            let mut c = CloneOptions::new()
                .single_branch(o.b("singleBranch"))
                .no_tags(o.b("noTags"))
                .quiet(o.b("quiet"))
                .no_checkout(o.b("noCheckout"))
                .bare(o.b("bare"))
                .mirror(o.b("mirror"));
            if let Some(d) = a.os(1) {
                c = c.dest(d);
            }
            if let Some(d) = o.n("depth") {
                c = c.depth(d as u32);
            }
            if let Some(b) = o.s("branch") {
                c = c.branch(b);
            }
            ok(git.clone_repo(a.s(0), &c))
        }
        "push" => ok(git.push(a.s(0), &a.list(1), &push_options(o))),
        "pushUpstream" => ok(git.push_upstream(&push_options(o))),
        "remoteAdd" => ok(git.remote_add(a.s(0), a.s(1))),
        "remoteSetHead" => {
            let how = a.get(1).expect("remoteSetHead options");
            let how = if let Some(b) = how.get("branch").and_then(Value::as_str) {
                RemoteSetHead::Branch(b.to_string())
            } else if how.get("auto") == Some(&Value::Bool(true)) {
                RemoteSetHead::Auto
            } else if how.get("delete") == Some(&Value::Bool(true)) {
                RemoteSetHead::Delete
            } else {
                panic!("remoteSetHead: {how}")
            };
            ok(git.remote_set_head(a.s(0), &how))
        }
        "remoteSetBranches" => ok(git.remote_set_branches(
            a.s(0),
            &a.list(1),
            &RemoteSetBranchesOptions::new().add_branches(o.b("add")),
        )),
        "pull" => {
            let mut p = o
                .tri(PullOptions::new(), "rebase", PullOptions::rebase)
                .ff_only(o.b("ffOnly"))
                .no_ff(o.b("noFf"))
                .autostash(o.b("autostash"))
                .quiet(o.b("quiet"));
            if let Some(r) = a.os(0) {
                p = p.remote(r);
            }
            match a.get(1) {
                None => {}
                Some(Value::String(r)) => p = p.refspec(r.clone()),
                Some(list) => {
                    for r in strs(list) {
                        p = p.refspec(r);
                    }
                }
            }
            ok(git.pull(&p))
        }
        "remotesWithUrls" => ok(git.remotes_with_urls()),
        "upstreamOfHead" => ok(git.upstream_of_head()),
        "cloneAtRef" => ok(git.clone_at_ref(a.s(0), a.s(1), a.os(2))),
        "refreshToRef" => ok(git.refresh_to_ref(a.os(0))),
        "cachedCheckout" => ok(git.cached_checkout(a.s(0), a.s(1), a.os(2))),

        // ---- repo
        "topLevel" => ok(git.top_level()),
        "gitCommonDir" => ok(git.git_common_dir()),
        "gitDir" => ok(git.git_dir()),
        "mainCheckout" => ok(git.main_checkout()),
        "gitPath" => ok(git.git_path(a.s(0))),
        "gitPaths" => ok(git.git_paths(&a.list(0))),

        // ---- status
        "statusPorcelain" => ok(git.status_porcelain(&o.list("paths").unwrap_or_default())),
        "statusEntries" => ok(git.status_entries(o.b("ignored"))),
        "statusReport" => {
            let mut r = StatusReportOptions::new()
                .ignored(o.b("ignored"))
                .no_renames(o.b("noRenames"));
            if let Some(p) = o.list("paths") {
                r = r.paths(p);
            }
            if let Some(u) = o.s("untrackedFiles") {
                r = r.untracked_files(match u {
                    "all" => UntrackedFiles::All,
                    "normal" => UntrackedFiles::Normal,
                    "no" => UntrackedFiles::No,
                    _ => panic!("untrackedFiles: {u}"),
                });
            }
            if let Some(w) = o.s("ignoreSubmodules") {
                r = r.ignore_submodules(ignore_submodules(w));
            }
            ok(git.status_report(&r))
        }
        "hasStagedChanges" => ok(git.has_staged_changes(
            &HasStagedChangesOptions::new()
                .all_submodules(o.b("allSubmodules"))
                .intent_to_add(o.b("intentToAdd")),
        )),
        "isDirty" => ok(git.is_dirty(&o.list("paths").unwrap_or_default())),
        "repoState" => ok(git.repo_state()),
        "checkIgnore" => ok(git.check_ignore(&a.list(0))),
        "checkIgnoreVerbose" => ok(git.check_ignore_verbose(&a.list(0))),
        "checkAttr" => ok(git.check_attr(&a.list(0), &a.list(1))),
        "lsFiles" => {
            let mut l = LsFilesOptions::new()
                .cached(o.b("cached"))
                .others(o.b("others"))
                .exclude_standard(o.b("excludeStandard"))
                .directory(o.b("directory"));
            if let Some(t) = o.s("withTree") {
                l = l.with_tree(t);
            }
            if let Some(p) = o.list("paths") {
                l = l.paths(p);
            }
            ok(git.ls_files(&l))
        }
        "lsFilesTagged" => ok(git.ls_files_tagged()),
        "submodules" => ok(git.submodules()),
        "lsFilesUnmerged" => ok(git.ls_files_unmerged()),
        "add" => ok(git.add(
            &a.list(0),
            &AddOptions::new()
                .all(o.b("all"))
                .update(o.b("update"))
                .intent_to_add(o.b("intentToAdd")),
        )),
        "rmCached" => ok(git.rm_cached(
            &a.list(0),
            &RmCachedOptions::new()
                .recursive(o.b("recursive"))
                .ignore_unmatch(o.b("ignoreUnmatch"))
                .quiet(o.b("quiet")),
        )),
        "restore" => {
            let mut r = RestoreOptions::new()
                .staged(o.b("staged"))
                .worktree(o.b("worktree"));
            if let Some(src) = o.s("source") {
                r = r.source(src);
            }
            ok(git.restore(&a.list(0), &r))
        }
        "checkoutIndex" => {
            let mut c = CheckoutIndexOptions::new()
                .all(o.b("all"))
                .force(o.b("force"));
            if let Some(p) = o.s("prefix") {
                c = c.prefix(p);
            }
            ok(git.checkout_index(&a.list(0), &c))
        }
        "clean" => ok(git.clean(
            &CleanOptions::new()
                .directories(o.b("directories"))
                .nested(o.b("nested")),
        )),
        "resetHard" => ok(git.reset_hard(a.s(0))),
        "resetMerge" => ok(git.reset_merge(a.s(0))),
        "checkoutSide" => {
            let side = match a.s(0) {
                "ours" => ConflictSide::Ours,
                "theirs" => ConflictSide::Theirs,
                x => panic!("checkoutSide: {x}"),
            };
            ok(git.checkout_side(side, &a.list(1)))
        }
        "checkout" => {
            let mut c = CheckoutOptions::new()
                .no_track(o.b("noTrack"))
                .reset_branch(o.b("resetBranch"))
                .force(o.b("force"));
            if let Some(b) = o.s("branch") {
                c = c.branch(b);
            }
            ok(git.checkout(a.s(0), &c))
        }

        // ---- submodules
        "submoduleUpdate" => ok(git.submodule_update()),
        "submoduleSync" => {
            let mut s = SubmoduleSyncOptions::new()
                .recursive(o.b("recursive"))
                .quiet(o.b("quiet"));
            if let Some(p) = o.list("paths") {
                s = s.paths(p);
            }
            ok(git.submodule_sync(&s))
        }

        // ---- worktrees
        "worktrees" => ok(git.worktrees()),
        "worktreeAdd" => {
            let mut w = WorktreeAddOptions::new()
                .reset_branch(o.b("resetBranch"))
                .detach(o.b("detach"));
            if let Some(b) = o.s("branch") {
                w = w.branch(b);
            }
            if let Some(p) = o.s("startPoint") {
                w = w.start_point(p);
            }
            if let Some(h) = o.s("hooksPath") {
                w = w.hooks_path(h);
            }
            ok(git.worktree_add(a.s(0), &w))
        }
        "worktreeRemove" => ok(git.worktree_remove(a.s(0), o.b("force"))),
        "worktreeMove" => ok(git.worktree_move(a.s(0), a.s(1), o.b("force"))),
        "worktreeLock" => ok(git.worktree_lock(a.s(0), o.s("reason"))),
        "worktreeUnlock" => ok(git.worktree_unlock(a.s(0))),
        "worktreePrune" => {
            let mut w = WorktreePruneOptions::new()
                .dry_run(o.b("dryRun"))
                .strict(o.b("strict"));
            if let Some(e) = o.s("expire") {
                w = w.expire(e);
            }
            ok(git.worktree_prune(&w))
        }
        "worktreeCreate" => {
            ok(git.worktree_create(a.s(0), a.s(1), a.s(2), o.s("hooksPath").map(Path::new)))
        }
        "worktreeIsHealthy" => ok(git.worktree_is_healthy(a.s(0))),
        "worktreeDiscard" => ok(git.worktree_discard(a.s(0))),

        // ---- write
        "commit" => {
            let message = if let Some(f) = o.s("messageFile") {
                CommitMessage::file(f)
            } else if let Some(text) = o.s("messageStdin") {
                CommitMessage::stdin(text.as_bytes().to_vec())
            } else {
                match (o.s("message"), o.s("body")) {
                    (m, Some(b)) => CommitMessage::subject_and_body(m.unwrap_or(""), b),
                    (m, None) => CommitMessage::subject(m.unwrap_or("")),
                }
            };
            let mut c = CommitOptions::new()
                .allow_empty(o.b("allowEmpty"))
                .amend(o.b("amend"))
                .no_verify(o.b("noVerify"))
                .signoff(o.b("signoff"));
            if let Some(au) = o.s("author") {
                c = c.author(au);
            }
            if let Some(p) = o.list("paths") {
                c = c.paths(p);
            }
            ok(git.commit(&message, &c))
        }
        "commitOnly" => ok(git.commit_only(a.list(0), a.s(1), o.s("author"))),
        "revertOnly" => ok(git.revert_only(a.s(0), a.s(1), o.s("author"))),
        "revert" => {
            let mut r = RevertOptions::new().no_commit(o.b("noCommit"));
            if let Some(m) = o.n("mainline") {
                r = r.mainline(m as u32);
            }
            ok(git.revert(a.s(0), &r))
        }
        "revertAbort" => ok(git.revert_abort()),
        "revertQuit" => ok(git.revert_quit()),
        "maintenanceRun" => {
            let mut m = MaintenanceRunOptions::new()
                .auto(o.b("auto"))
                .quiet(o.b("quiet"));
            if let Some(t) = o.list("tasks") {
                m = m.tasks(t);
            }
            ok(git.maintenance_run(&m))
        }
        "deleteBranch" => ok(git.delete_branch(a.s(0), o.b("force"))),
        "gc" => {
            let mut g = GcOptions::new()
                .auto(o.b("auto"))
                .aggressive(o.b("aggressive"))
                .quiet(o.b("quiet"));
            match o.get("prune") {
                None => {}
                Some(Value::Bool(false)) => g = g.no_prune(),
                Some(Value::String(d)) => g = g.prune(d.clone()),
                Some(other) => panic!("gc prune: {other}"),
            }
            ok(git.gc(&g))
        }
        "merge" => {
            let mut m = MergeOptions::new()
                .no_ff(o.b("noFf"))
                .no_commit(o.b("noCommit"))
                .ff_only(o.b("ffOnly"));
            if let Some(msg) = o.s("message") {
                m = m.message(msg);
            }
            ok(git.merge(a.s(0), &m))
        }
        "mergeAbort" => ok(git.merge_abort()),
        "rebase" => {
            let mut r = RebaseOptions::new()
                .autostash(o.b("autostash"))
                .fork_point(o.b("forkPoint"));
            if let Some(u) = o.s("upstream") {
                r = r.upstream(u);
            }
            ok(git.rebase(a.s(0), &r))
        }
        "rebaseAbort" => ok(git.rebase_abort()),
        "rebaseContinue" => ok(git.rebase_continue()),

        _ => panic!("no Rust dispatch for {method}"),
    }
}

fn ignore_submodules(w: &str) -> DiffIgnoreSubmodules {
    match w {
        "none" => DiffIgnoreSubmodules::None,
        "untracked" => DiffIgnoreSubmodules::Untracked,
        "dirty" => DiffIgnoreSubmodules::Dirty,
        "all" => DiffIgnoreSubmodules::All,
        _ => panic!("ignoreSubmodules: {w}"),
    }
}

fn cat_file_options(o: &Opts<'_>) -> CatFileBatchOptions {
    let mut c = CatFileBatchOptions::new();
    if let Some(n) = o.n("maxBytes") {
        c = c.max_bytes(n);
    }
    if let Some(n) = o.n("chunkBytes") {
        c = c.chunk_bytes(n);
    }
    c
}

fn log_options(o: &Opts<'_>) -> LogOptions {
    let mut l = LogOptions::new()
        .no_merges(o.b("noMerges"))
        .reverse(o.b("reverse"))
        .no_renames(o.b("noRenames"))
        .name_status(o.b("nameStatus"))
        .numstat(o.b("numstat"))
        .relative(o.b("relative"))
        .patch(o.b("patch"));
    if let Some(x) = o.s("rev") {
        l = l.rev(x);
    }
    if let Some(x) = o.s("range") {
        l = l.range(x);
    }
    if let Some(x) = o.get("refSets") {
        l = l.ref_sets(ref_sets(x));
    }
    if let Some(x) = o.s("format") {
        l = l.format(x);
    }
    if let Some(n) = o.n("maxCount") {
        l = l.max_count(n as usize);
    }
    if let Some(n) = o.n("context") {
        l = l.context(n as u32);
    }
    if let Some(x) = o.list("notRefs") {
        l = l.not_refs(x);
    }
    if let Some(x) = o.get("notRefSets") {
        l = l.not_ref_sets(ref_sets(x));
    }
    if let Some(p) = o.list("paths") {
        l = l.paths(p);
    }
    l
}

// ---------------------------------------------------------------- other sections

/// A failed run through `raw_checked`: the failure the client reads from it.
fn classify_case(i: &Value) -> Value {
    let fake = fake_runner(&json!([i["reply"]]));
    let version = parse_git_version(&format!("git version {DEFAULT_GIT_VERSION}")).unwrap();
    let git = Git::new(CLIENT_CWD)
        .with_runner(fake as Arc<dyn CommandRunner>)
        .with_git_version(version);
    let argv = i.get("argv").map(strs).unwrap_or_else(|| vec!["status"]);
    match git.raw_checked(argv) {
        Ok(_) => Value::Null,
        Err(f) => {
            let mut out = Map::new();
            out.insert("kind".into(), json!(f.kind().as_str()));
            out.insert("message".into(), json!(f.message()));
            if let Some(h) = f.hint() {
                out.insert("hint".into(), json!(h));
            }
            if let Some(d) = f.detail() {
                out.insert("detail".into(), json!(d));
            }
            out.insert("exitCode".into(), json!(f.exit_code()));
            out.insert(
                "argv".into(),
                f.argv()
                    .iter()
                    .map(|a| a.to_string_lossy().into_owned())
                    .collect(),
            );
            Value::Object(out)
        }
    }
}

fn constant(name: &str) -> Value {
    match name {
        "REF_FORMAT" => json!(REF_FORMAT),
        "EMPTY_TREE_SHA1" => json!(EMPTY_TREE_SHA1),
        "EMPTY_TREE_SHA256" => json!(EMPTY_TREE_SHA256),
        "REPOSITORY_VARS" => json!(REPOSITORY_VARS),
        "GIT_FLOOR" => GIT_FLOOR.j(),
        // `usedBy` names each language's methods, so it is left out.
        "GIT_FEATURES" => GitFeature::ALL
            .into_iter()
            .map(|f| json!({ "name": f.name(), "minimum": f.minimum().j(), "fallback": f.fallback() }))
            .collect(),
        "PUSH_REJECTIONS" => PushRejection::ALL
            .into_iter()
            .map(|r| {
                let info = r.info();
                json!({
                    "kind": r.as_str(),
                    "message": info.message,
                    "explanation": info.explanation,
                    "hint": info.hint,
                    "docs": info.docs,
                })
            })
            .collect(),
        _ => panic!("no constant {name}"),
    }
}

/// The environment the wrapped runner sees for a call that sets `env`.
fn without_repository_vars_case(i: &Value) -> Value {
    let inner = FakeRunner::from_fn(|_, _| Some(CommandResult::exited(0)));
    let wrapped = WithoutRepositoryVars::new(inner);
    let mut opts = RunOptions::in_dir(CLIENT_CWD);
    if let Some(env) = i.get("env").and_then(Value::as_object) {
        let map: BTreeMap<OsString, Option<OsString>> = env
            .iter()
            .map(|(k, v)| (OsString::from(k), v.as_str().map(OsString::from)))
            .collect();
        opts.env = EnvMode::Extend(map);
    }
    wrapped.run(&[OsString::from("status")], &opts);
    let call = wrapped.inner().calls().pop().expect("one call");
    match call.opts.env {
        EnvMode::Inherit => json!({}),
        EnvMode::Extend(m) => m
            .into_iter()
            .map(|(k, v)| {
                let v = v.map_or(Value::Null, |v| json!(v.to_string_lossy()));
                (k.to_string_lossy().into_owned(), v)
            })
            .collect::<Map<_, _>>()
            .into(),
        EnvMode::Replace(m) => m
            .into_iter()
            .map(|(k, v)| (k.to_string_lossy().into_owned(), json!(v.to_string_lossy())))
            .collect::<Map<_, _>>()
            .into(),
    }
}

/// A virtual file system: `files` maps a path to its text, `dirs` lists
/// folders (a file's folders exist too), and `links` maps a path to what
/// `realpath` gives for it and everything under it.
struct VirtualFs {
    files: BTreeMap<String, String>,
    dirs: BTreeSet<String>,
    links: Vec<(String, String)>,
}

impl VirtualFs {
    fn real(&self, p: &Path) -> String {
        let p = p.to_string_lossy();
        for (from, to) in &self.links {
            if p == from.as_str() {
                return to.clone();
            }
            if let Some(rest) = p.strip_prefix(&format!("{from}/")) {
                return format!("{to}/{rest}");
            }
        }
        p.into_owned()
    }
    fn found(&self, real: &str) -> bool {
        self.dirs.contains(real) || self.files.contains_key(real)
    }
}

impl GitDirsFs for VirtualFs {
    fn read_text(&self, path: &Path) -> io::Result<Option<String>> {
        Ok(self.files.get(&self.real(path)).cloned())
    }
    fn is_directory(&self, path: &Path) -> io::Result<bool> {
        Ok(self.dirs.contains(&self.real(path)))
    }
    fn exists(&self, path: &Path) -> io::Result<bool> {
        Ok(self.found(&self.real(path)))
    }
    fn realpath(&self, path: &Path) -> io::Result<Option<PathBuf>> {
        let real = self.real(path);
        Ok(self.found(&real).then(|| PathBuf::from(real)))
    }
}

fn resolve_git_dirs_case(i: &Value) -> Value {
    let files: BTreeMap<String, String> = i
        .get("files")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
                .collect()
        })
        .unwrap_or_default();
    let mut dirs: BTreeSet<String> = i
        .get("dirs")
        .map(|d| strs(d).into_iter().map(str::to_string).collect())
        .unwrap_or_default();
    for f in files.keys() {
        let mut d = Path::new(f).parent();
        while let Some(dir) = d {
            if dir.parent().is_none() {
                break;
            }
            dirs.insert(dir.to_string_lossy().into_owned());
            d = dir.parent();
        }
    }
    let links = i
        .get("links")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
                .collect()
        })
        .unwrap_or_default();
    let fs = VirtualFs { files, dirs, links };
    let invalid = match i.get("invalid").and_then(Value::as_str) {
        None | Some("throw") => InvalidGitLink::Error,
        Some("null") => InvalidGitLink::None,
        Some(x) => panic!("invalid: {x}"),
    };
    let opts = ResolveGitDirsOptions::new().fs(&fs).invalid(invalid);
    match resolve_git_dirs(s(i, "dir"), &opts) {
        Ok(dirs) => json!({ "returns": dirs.j() }),
        Err(e) => {
            json!({ "fails": { "kind": "invalid_git_link", "message": message_of(&e.to_string()) } })
        }
    }
}

// ---------------------------------------------------------------- values as JSON

/// Bytes as the suite writes them: text when they are UTF-8, else `{ hex }`.
fn bytes_json(b: &[u8]) -> Value {
    match std::str::from_utf8(b) {
        Ok(t) => json!(t),
        Err(_) => json!({ "hex": b.iter().map(|x| format!("{x:02x}")).collect::<String>() }),
    }
}

/// A run's result as TypeScript's `raw` gives it.
fn command_json(r: &CommandResult, bytes: bool) -> Value {
    json!({
        "exitCode": r.exit_code(),
        "stdout": if bytes { bytes_json(&r.stdout) } else { json!(r.stdout_lossy()) },
        "stderr": r.stderr_lossy(),
    })
}

/// A returned value in the reference's JSON shape.
trait J {
    fn j(&self) -> Value;
}

impl J for () {
    fn j(&self) -> Value {
        Value::Null
    }
}
impl J for bool {
    fn j(&self) -> Value {
        json!(self)
    }
}
impl J for u64 {
    fn j(&self) -> Value {
        json!(self)
    }
}
impl J for u32 {
    fn j(&self) -> Value {
        json!(self)
    }
}
impl J for String {
    fn j(&self) -> Value {
        json!(self)
    }
}
impl J for &str {
    fn j(&self) -> Value {
        json!(self)
    }
}
impl J for PathBuf {
    fn j(&self) -> Value {
        json!(self.to_string_lossy())
    }
}
impl<T: J> J for Option<T> {
    fn j(&self) -> Value {
        self.as_ref().map_or(Value::Null, J::j)
    }
}
impl<T: J> J for Vec<T> {
    fn j(&self) -> Value {
        self.iter().map(J::j).collect()
    }
}
impl J for BTreeSet<String> {
    fn j(&self) -> Value {
        self.iter().map(J::j).collect()
    }
}
impl<A: J, B: J> J for (A, B) {
    fn j(&self) -> Value {
        json!([self.0.j(), self.1.j()])
    }
}

impl J for RemoteCoordinate {
    fn j(&self) -> Value {
        json!({ "host": self.host, "port": self.port, "owner": self.owner, "repo": self.repo })
    }
}
impl J for RemoteRepo {
    fn j(&self) -> Value {
        json!({ "host": self.host, "owner": self.owner, "repo": self.repo })
    }
}
impl J for GitHostInfo {
    fn j(&self) -> Value {
        json!({
            "type": self.kind,
            "domain": self.domain,
            "user": self.user,
            "project": self.project,
            "committish": self.committish,
        })
    }
}
impl J for RepoRef {
    fn j(&self) -> Value {
        json!({
            "host": self.host,
            "owner": self.owner,
            "repo": self.repo,
            "cloneUrl": self.clone_url,
            "committish": self.committish,
        })
    }
}
impl J for GitRelease {
    fn j(&self) -> Value {
        json!({ "major": self.major, "minor": self.minor, "patch": self.patch })
    }
}
impl J for GitVersion {
    fn j(&self) -> Value {
        json!({
            "major": self.release.major,
            "minor": self.release.minor,
            "patch": self.release.patch,
            "text": self.text,
        })
    }
}
impl J for RefRow {
    fn j(&self) -> Value {
        json!({ "sha": self.sha, "ref": self.refname })
    }
}
impl J for StatusReport {
    fn j(&self) -> Value {
        json!({
            "branch": self.branch,
            "head": self.head,
            "upstream": self.upstream,
            "ahead": self.ahead,
            "behind": self.behind,
            "entries": self.entries.j(),
        })
    }
}

fn change_letter(c: Option<StatusChange>) -> char {
    match c {
        None => '.',
        Some(StatusChange::Modified) => 'M',
        Some(StatusChange::TypeChanged) => 'T',
        Some(StatusChange::Added) => 'A',
        Some(StatusChange::Deleted) => 'D',
        Some(StatusChange::Renamed) => 'R',
        Some(StatusChange::Copied) => 'C',
        Some(other) => panic!("no letter for {other:?}"),
    }
}

impl J for PathStatus {
    fn j(&self) -> Value {
        let (kind, xy) = if self.ignored {
            ("ignored", "!!".to_string())
        } else if self.untracked {
            ("untracked", "??".to_string())
        } else if let Some(u) = self.unmerged {
            let xy = match u {
                StatusConflict::BothDeleted => "DD",
                StatusConflict::AddedByUs => "AU",
                StatusConflict::DeletedByThem => "UD",
                StatusConflict::AddedByThem => "UA",
                StatusConflict::DeletedByUs => "DU",
                StatusConflict::BothAdded => "AA",
                StatusConflict::BothModified => "UU",
                other => panic!("no letters for {other:?}"),
            };
            ("unmerged", xy.to_string())
        } else {
            let xy = format!(
                "{}{}",
                change_letter(self.staged),
                change_letter(self.unstaged)
            );
            (
                if self.from.is_some() {
                    "renamed"
                } else {
                    "changed"
                },
                xy,
            )
        };
        let mut chars = xy.chars();
        let (x, y) = (chars.next().unwrap(), chars.next().unwrap());
        let score = self.score.map(|n| format!("{x}{n}"));
        json!({
            "kind": kind,
            "path": self.path,
            "from": self.from,
            "x": x.to_string(),
            "y": y.to_string(),
            "staged": self.staged.is_some(),
            "unstaged": self.unstaged.is_some(),
            "untracked": self.untracked,
            "unmerged": self.unmerged.is_some(),
            "score": score,
            "submodule": self.submodule.as_ref().map(|s| json!({
                "commitChanged": s.commit_changed,
                "modified": s.modified,
                "untracked": s.untracked,
            })),
        })
    }
}

impl J for GitDirs {
    fn j(&self) -> Value {
        json!({
            "workTree": self.work_tree.j(),
            "dotGit": self.dot_git.j(),
            "dotGitKind": match self.dot_git_kind {
                DotGitKind::Directory => "directory",
                DotGitKind::File => "file",
            },
            "gitDir": self.git_dir.j(),
            "gitDirExists": self.git_dir_exists,
            "commonDir": self.common_dir.j(),
            "commonDirSource": match self.common_dir_source {
                CommonDirSource::Itself => "self",
                CommonDirSource::Commondir => "commondir",
                CommonDirSource::Inferred => "inferred",
            },
            "linked": self.linked,
            "backLink": self.back_link.j(),
            "backLinkMatches": self.back_link_matches,
            "mainCheckout": self.main_checkout.j(),
        })
    }
}

impl J for AheadBehind {
    fn j(&self) -> Value {
        json!({ "ahead": self.ahead, "behind": self.behind })
    }
}
impl J for CachedCheckout {
    fn j(&self) -> Value {
        json!({ "sha": self.sha, "cloned": self.cloned })
    }
}
impl J for CatFileEntry {
    fn j(&self) -> Value {
        match self {
            CatFileEntry::Text { sha, size, bytes } => {
                json!({ "kind": "text", "sha": sha, "size": size, "bytes": bytes_json(bytes) })
            }
            CatFileEntry::Binary { sha, size, bytes } => {
                json!({ "kind": "binary", "sha": sha, "size": size, "bytes": bytes_json(bytes) })
            }
            CatFileEntry::TooLarge { sha, size } => {
                json!({ "kind": "too-large", "sha": sha, "size": size })
            }
            CatFileEntry::NotBlob {
                object_type,
                sha,
                size,
            } => {
                json!({ "kind": "not-blob", "type": object_type, "sha": sha, "size": size })
            }
            CatFileEntry::Missing => json!({ "kind": "missing" }),
            other => panic!("no kind for {other:?}"),
        }
    }
}
impl J for AttrValue {
    fn j(&self) -> Value {
        json!({ "path": self.path, "attr": self.attr, "value": self.value })
    }
}
impl J for IgnoreMatch {
    fn j(&self) -> Value {
        json!({ "source": self.source, "line": self.line, "pattern": self.pattern, "path": self.path })
    }
}
impl J for CherryEntry {
    fn j(&self) -> Value {
        json!({ "sha": self.sha, "equivalent": self.equivalent })
    }
}
impl J for ConfigEntry {
    fn j(&self) -> Value {
        json!({ "key": self.key, "value": self.value })
    }
}
impl J for DiffCheckResult {
    fn j(&self) -> Value {
        json!({ "ok": self.ok, "output": self.output })
    }
}
impl J for DiffEntry {
    fn j(&self) -> Value {
        let mut out = json!({ "status": self.status, "path": self.path.j() });
        if let Some(from) = &self.from {
            out["from"] = from.j();
        }
        out
    }
}
impl J for NumstatEntry {
    fn j(&self) -> Value {
        json!({ "path": self.path.j(), "linesAdded": self.lines_added, "linesDeleted": self.lines_deleted })
    }
}
impl J for TaggedFile {
    fn j(&self) -> Value {
        json!({ "tag": self.tag.to_string(), "path": self.path })
    }
}
impl J for UnmergedEntry {
    fn j(&self) -> Value {
        json!({ "mode": self.mode, "sha": self.sha, "stage": self.stage, "path": self.path })
    }
}
impl J for TreeEntry {
    fn j(&self) -> Value {
        json!({
            "mode": self.mode,
            "type": self.object_type.as_str(),
            "sha": self.sha,
            "sizeBytes": self.size_bytes,
            "path": self.path,
        })
    }
}
fn conflict_json(c: &IntegrationConflict) -> Value {
    let mut out = json!({ "status": "conflict", "conflicts": c.conflicts });
    if !c.rerere_replayed.is_empty() {
        out["rerereReplayed"] = json!(c.rerere_replayed);
    }
    out
}
impl J for MergeOutcome {
    fn j(&self) -> Value {
        match self {
            MergeOutcome::Clean {
                fast_forward,
                already_up_to_date,
            } => json!({
                "status": "clean",
                "fastForward": fast_forward,
                "alreadyUpToDate": already_up_to_date,
            }),
            MergeOutcome::Conflict(c) => conflict_json(c),
        }
    }
}
impl J for RebaseOutcome {
    fn j(&self) -> Value {
        match self {
            RebaseOutcome::Clean { already_up_to_date } => {
                json!({ "status": "clean", "alreadyUpToDate": already_up_to_date })
            }
            RebaseOutcome::Conflict(c) => conflict_json(c),
        }
    }
}
impl J for MergeTreeOutcome {
    fn j(&self) -> Value {
        match self {
            MergeTreeOutcome::Clean { tree } => json!({ "status": "clean", "tree": tree }),
            MergeTreeOutcome::Conflict { tree, conflicts } => {
                json!({ "status": "conflict", "tree": tree, "conflicts": conflicts })
            }
        }
    }
}
impl J for PushReport {
    fn j(&self) -> Value {
        json!({ "refs": self.refs.j(), "stderr": self.stderr })
    }
}
impl J for PushRefResult {
    fn j(&self) -> Value {
        let mut out = json!({
            "src": self.src,
            "dst": self.dst,
            "summary": self.summary,
            "rawReason": self.raw_reason,
            "flag": self.flag.as_char().to_string(),
        });
        if self.flag == PushFlag::Rejected {
            out["rejection"] = json!(self.rejection.map(PushRejection::as_str));
            out["detail"] = json!(self.detail);
        }
        out
    }
}
impl J for ReflogEntry {
    fn j(&self) -> Value {
        json!({ "sha": self.sha, "selector": self.selector, "message": self.message })
    }
}
impl J for RemoteUrls {
    fn j(&self) -> Value {
        json!({ "name": self.name, "fetchUrls": self.fetch_urls, "pushUrls": self.push_urls })
    }
}
impl J for RepoState {
    fn j(&self) -> Value {
        json!({
            "merging": self.merging,
            "rebasing": self.rebasing,
            "applyingMailbox": self.applying_mailbox,
            "cherryPicking": self.cherry_picking,
            "reverting": self.reverting,
            "bisecting": self.bisecting,
            "detached": self.detached,
        })
    }
}
impl J for StatusEntry {
    fn j(&self) -> Value {
        json!({ "x": self.x.to_string(), "y": self.y.to_string(), "path": self.path })
    }
}
impl J for IndexSubmodule {
    fn j(&self) -> Value {
        json!({ "path": self.path, "commit": self.commit })
    }
}
impl J for Upstream {
    fn j(&self) -> Value {
        json!({ "remote": self.remote, "merge": self.merge })
    }
}
impl J for PrunedWorktree {
    fn j(&self) -> Value {
        json!({ "name": self.name, "reason": self.reason })
    }
}
impl J for Worktree {
    fn j(&self) -> Value {
        json!({
            "path": self.path.j(),
            "head": self.head,
            "branch": self.branch,
            "detached": self.detached,
            "bare": self.bare,
            "locked": self.locked,
            "lockReason": self.lock_reason,
        })
    }
}
