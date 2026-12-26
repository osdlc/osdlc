//! Runs the agent-observe conformance suite,
//! `packages/conformance/agent-observe/suite.json`.
//!
//! The suite holds the cases this crate and the TypeScript `@osdlc/observe`
//! package must agree on: same input, same result or the same error kind. The
//! TypeScript package is the family's reference: its generator writes every
//! `expect` and `error`. A case added on either side goes in the suite, never
//! in one package's own tests. The suite's sections must be exactly the ones
//! run here, and a case key or input key this test does not know fails it.
//!
//! Text the suite records (a JSON line, a file's bytes, `record.json`) is
//! compared byte for byte. Other results are compared as JSON values: object
//! keys in any order, numbers by value.
//!
//! An integration test, not a unit test, so it uses only the public API.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use agent_observe::hook::{
    HookHarness, is_permission_notification, normalize_hook, normalize_hook_text, raw_number,
    raw_string, raw_value,
};
use agent_observe::redact::{
    CATASTROPHIC_PROBLEM, RedactionRange, Redactions, Redactor, RedactorOptions,
    append_redacted_jsonl, merge_redactions, redact_pattern_problem,
};
use agent_observe::session::{
    AgentStatus, BackfillStatus, HeadlessExit, HostOpen, HostOpened, InteractiveRun,
    LifecycleEvent, LifecyclePorts, LooseVocabulary, ProbeError, ReconcilableRecord,
    ReconcileError, ReconcileEvidence, ReconcileOptions, ReconcileProbes, ScanOptions,
    SessionDoneOutcome, SessionEnvOptions, SessionEvent, SessionOutcome, SessionRecord,
    SessionRunState, SessionVocabulary, author_from_env, decide_reconcile, end_session,
    ended_as_lost, is_legal_transition, parse_ps_environment, parse_session_events,
    process_scan_supported, read_session_record_in, reconcile_sessions,
    record_session_event_applied_in, reduce_session_events, resolve_lineage, resolve_run,
    run_headless_session, run_interactive_session, run_state_for_status, scan_tagged_processes,
    session_env, tail_session_events,
};
use agent_observe::{
    AppendOptions, Correlation, LogEnvelope, LogSource, MachineProbe, OriginatorProbe, Platform,
    append_jsonl, correlation_from_env, derive_machine_id, machine_id_cache_path, new_sortable_id,
    parse_jsonl, read_jsonl_from, read_tag, resolve_machine_id, resolve_originator_with,
};
use command_seam::testing::fake_never_exited;
use command_seam::{CommandResult, CommandRunner, RunOptions, StopReason};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value, json};

/// Compiled in rather than read at runtime: a moved or deleted suite is a
/// build error, not a late panic.
const SUITE_JSON: &str = include_str!("../../../conformance/agent-observe/suite.json");

/// Every section, with the input keys it requires and the ones it allows.
const SECTIONS: &[(&str, &[&str], &[&str])] = &[
    ("author_from_env", &["env"], &[]),
    ("correlation_from_env", &["env"], &[]),
    ("ended_as_lost", &["state", "outcome"], &[]),
    (
        "envelope_line",
        &["ts", "kind", "writer", "source", "correlation", "fields"],
        &[],
    ),
    ("envelope_parse", &["line"], &[]),
    (
        "hook_normalize",
        &["harness"],
        &["payload", "text", "reads"],
    ),
    ("jsonl_append", &["before", "values"], &["sync"]),
    ("jsonl_parse", &["text"], &[]),
    ("jsonl_read_from", &["text", "offset"], &[]),
    ("legal_transition", &["from", "to"], &[]),
    (
        "lifecycle_end_session",
        &["states", "nows", "fallback", "at", "cause"],
        &[],
    ),
    (
        "lifecycle_headless",
        &["states", "nows", "spawn", "afterExit"],
        &[],
    ),
    (
        "lifecycle_interactive",
        &["states", "nows", "host", "waits", "preset", "open"],
        &[],
    ),
    ("machine_id_cache_path", &["env", "home"], &[]),
    (
        "machine_id_derive",
        &["platform", "files", "commands", "hostname"],
        &[],
    ),
    (
        "machine_id_resolve",
        &[
            "platform",
            "files",
            "commands",
            "hostname",
            "cache",
            "cacheBefore",
        ],
        &[],
    ),
    ("merge_redactions", &["into", "from"], &[]),
    ("permission_notification", &["type"], &[]),
    ("process_scan_supported", &["platform"], &[]),
    ("read_tag", &["env", "name"], &[]),
    (
        "reconcile_decide",
        &["process", "hostOpen", "quietMs", "graceMs"],
        &[],
    ),
    (
        "reconcile_run",
        &[
            "records", "nowMs", "graceMs", "dryRun", "machine", "backfill", "live",
        ],
        &[
            "hostOpen",
            "lastEvidence",
            "reread",
            "endThrows",
            "hasAdapter",
            "hasDigest",
            "digest",
        ],
    ),
    ("record_parse", &["vocabulary", "record"], &[]),
    (
        "redact",
        &["text"],
        &["env", "envNames", "extraPatterns", "lint"],
    ),
    (
        "redact_json",
        &["value"],
        &["env", "envNames", "extraPatterns", "lint"],
    ),
    ("redact_pattern_problem", &["regex"], &[]),
    (
        "redacted_line",
        &["line"],
        &["env", "envNames", "extraPatterns", "lint"],
    ),
    ("redactor_create", &["extraPatterns"], &[]),
    ("secret_rules", &["dotted"], &[]),
    ("reduce_events", &["vocabulary", "text"], &[]),
    (
        "resolve_lineage",
        &["id", "startedAt", "parents", "alivePids", "env"],
        &[],
    ),
    (
        "resolve_originator",
        &["gitUserName", "osUser", "hostname", "tz", "identity"],
        &[],
    ),
    (
        "resolve_run",
        &["fallbackSubject", "env"],
        &["run", "subject"],
    ),
    ("run_state_for_status", &["status"], &[]),
    ("scan_darwin", &["first"], &["second"]),
    ("scan_proc", &["entries"], &[]),
    ("scan_ps", &["withEnv", "withoutEnv"], &[]),
    ("session_dir", &["vocabulary", "steps"], &[]),
    (
        "session_env",
        &["id", "machine"],
        &["pin", "task", "projectRoot", "run", "subject", "author"],
    ),
    ("sortable_id", &["prefix", "now"], &[]),
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Suite {
    family: String,
    reference: String,
    #[serde(rename = "referenceVersion")]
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
    input: Map<String, Value>,
    expect: Option<Value>,
    error: Option<Value>,
    platforms: Option<Vec<String>>,
    skip: Option<BTreeMap<String, String>>,
}

fn suite() -> Suite {
    serde_json::from_str(SUITE_JSON).expect("the suite parses")
}

fn this_platform() -> &'static str {
    if cfg!(windows) { "windows" } else { "unix" }
}

// ── Reading inputs ───────────────────────────────────────────────────────

fn get<'a>(input: &'a Map<String, Value>, key: &str) -> &'a Value {
    input.get(key).unwrap_or(&Value::Null)
}

fn text(input: &Map<String, Value>, key: &str) -> String {
    get(input, key)
        .as_str()
        .unwrap_or_else(|| panic!("{key} is a string"))
        .to_string()
}

fn opt_text(input: &Map<String, Value>, key: &str) -> Option<String> {
    get(input, key).as_str().map(str::to_string)
}

fn int(input: &Map<String, Value>, key: &str) -> i64 {
    get(input, key)
        .as_i64()
        .unwrap_or_else(|| panic!("{key} is an integer"))
}

fn flag(input: &Map<String, Value>, key: &str) -> bool {
    get(input, key).as_bool() == Some(true)
}

fn from<T: for<'de> Deserialize<'de>>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("{value}: {e}"))
}

fn to<T: Serialize + ?Sized>(value: &T) -> Value {
    serde_json::to_value(value).expect("serialises")
}

fn env(value: &Value) -> BTreeMap<String, String> {
    if value.is_null() {
        BTreeMap::new()
    } else {
        from(value)
    }
}

fn strings(value: &Value) -> Vec<String> {
    if value.is_null() {
        Vec::new()
    } else {
        from(value)
    }
}

fn object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn temp_dir() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix("observe-conformance-")
        .tempdir()
        .expect("a temp dir")
}

fn read_or_null(path: &Path) -> Value {
    fs::read_to_string(path).map_or(Value::Null, Value::String)
}

// ── Comparing ────────────────────────────────────────────────────────────

/// JSON equality with numbers compared by value, as JavaScript has one number type.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

type Outcome = Result<Value, String>;

fn error(kind: &str) -> Outcome {
    Err(kind.to_string())
}

// ── Probes, runners and ports ────────────────────────────────────────────

struct Probe {
    platform: Platform,
    files: Map<String, Value>,
    commands: Map<String, Value>,
    hostname: String,
}

impl Probe {
    fn of(input: &Map<String, Value>) -> Self {
        Self {
            platform: Platform::from_node_name(&text(input, "platform")),
            files: object(get(input, "files")),
            commands: object(get(input, "commands")),
            hostname: text(input, "hostname"),
        }
    }
}

impl MachineProbe for Probe {
    fn platform(&self) -> Platform {
        self.platform
    }

    fn read_file(&self, path: &Path) -> Option<String> {
        let key = path.to_str()?.replace('\\', "/");
        self.files.get(&key)?.as_str().map(str::to_string)
    }

    fn run(&self, argv: &[&str]) -> Option<String> {
        self.commands
            .get(&argv.join(" "))?
            .as_str()
            .map(str::to_string)
    }

    fn hostname(&self) -> String {
        self.hostname.clone()
    }
}

struct Originators<'a>(&'a Map<String, Value>);

impl OriginatorProbe for Originators<'_> {
    fn git_user_name(&self, _cwd: &Path) -> Option<String> {
        opt_text(self.0, "gitUserName")
    }

    fn os_user(&self) -> Option<String> {
        opt_text(self.0, "osUser")
    }

    fn hostname(&self) -> String {
        text(self.0, "hostname")
    }

    fn tz(&self) -> String {
        text(self.0, "tz")
    }
}

/// A `ps` that answers `-E` with `first` and anything else with `second`.
struct FakePs {
    first: Value,
    second: Value,
    calls: Mutex<Vec<Vec<String>>>,
}

fn command_result(raw: &Value) -> CommandResult {
    if raw.is_null() {
        return CommandResult::exited(1);
    }
    let raw = object(raw);
    let stdout = opt_text(&raw, "stdout").unwrap_or_default();
    if flag(&raw, "neverExited") {
        return fake_never_exited(StopReason::Timeout).stdout(stdout);
    }
    let code = i32::try_from(int(&raw, "exitCode")).expect("an exit code");
    CommandResult::exited(code).stdout(stdout)
}

impl CommandRunner for FakePs {
    fn run(&self, args: &[OsString], _opts: &RunOptions) -> CommandResult {
        let argv: Vec<String> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let with_env = argv.iter().any(|a| a == "-E");
        self.calls.lock().expect("the call list").push(argv);
        command_result(if with_env { &self.first } else { &self.second })
    }
}

struct NoRunner;

impl CommandRunner for NoRunner {
    fn run(&self, _args: &[OsString], _opts: &RunOptions) -> CommandResult {
        panic!("the Linux scan runs nothing")
    }
}

/// Ports that answer from a case's `states` and `nows` and record what is emitted.
struct Ports {
    states: Vec<Option<SessionRunState>>,
    nows: Vec<String>,
    state_at: Cell<usize>,
    now_at: Cell<usize>,
    emitted: RefCell<Vec<Value>>,
    on_end: RefCell<Vec<Value>>,
}

impl Ports {
    fn of(input: &Map<String, Value>) -> Self {
        Self {
            states: from(get(input, "states")),
            nows: from(get(input, "nows")),
            state_at: Cell::new(0),
            now_at: Cell::new(0),
            emitted: RefCell::new(Vec::new()),
            on_end: RefCell::new(Vec::new()),
        }
    }

    fn push(&self, value: Value) {
        self.emitted.borrow_mut().push(value);
    }
}

fn next<'a, T>(items: &'a [T], at: &Cell<usize>) -> &'a T {
    let i = at.get();
    at.set(i + 1);
    &items[i.min(items.len() - 1)]
}

impl LifecyclePorts<String> for Ports {
    fn emit(&self, event: LifecycleEvent<String>, ts: Option<&str>) {
        let mut entry = Map::new();
        entry.insert("event".into(), to(&event));
        if let Some(ts) = ts {
            entry.insert("ts".into(), json!(ts));
        }
        self.push(Value::Object(entry));
    }

    fn state(&self) -> Option<SessionRunState> {
        if self.states.is_empty() {
            return None;
        }
        *next(&self.states, &self.state_at)
    }

    fn now(&self) -> String {
        next(&self.nows, &self.now_at).clone()
    }

    fn on_end(&self, outcome: SessionDoneOutcome, at: &str) {
        self.on_end
            .borrow_mut()
            .push(json!({ "outcome": outcome, "at": at }));
    }
}

/// A headless result as the case wrote it.
struct Exit(Value);

impl HeadlessExit for Exit {
    fn exit_code(&self) -> i64 {
        self.0["exitCode"].as_i64().expect("an exit code")
    }

    fn timed_out(&self) -> bool {
        self.0["timedOut"] == Value::Bool(true)
    }
}

struct Reconciler {
    records: Vec<ReconcilableRecord>,
    live: Option<Vec<String>>,
    host_open: Map<String, Value>,
    last_evidence: Map<String, Value>,
    reread: Map<String, Value>,
    end_throws: Vec<String>,
    has_adapter: Vec<String>,
    has_digest: Vec<String>,
    digest: Map<String, Value>,
    ended: RefCell<Vec<Value>>,
}

impl ReconcileProbes<ReconcilableRecord> for Reconciler {
    fn live_ids(&self) -> Option<HashSet<String>> {
        self.live.as_ref().map(|ids| ids.iter().cloned().collect())
    }

    fn host_open(&self, record: &ReconcilableRecord) -> Result<Option<bool>, ProbeError> {
        match self.host_open.get(&record.id) {
            Some(Value::String(s)) if s == "throw" => Err("the host probe failed".into()),
            Some(Value::Bool(b)) => Ok(Some(*b)),
            _ => Ok(None),
        }
    }

    fn last_evidence(&self, record: &ReconcilableRecord) -> i64 {
        self.last_evidence
            .get(&record.id)
            .and_then(Value::as_i64)
            .unwrap_or(0)
    }

    fn reread(&self, id: &str) -> Option<ReconcilableRecord> {
        match self.reread.get(id) {
            Some(Value::Null) => None,
            Some(fresh) => Some(from(fresh)),
            None => self.records.iter().find(|r| r.id == id).cloned(),
        }
    }

    fn end(&self, record: &ReconcilableRecord, ts: &str, cause: &str) -> Result<(), ProbeError> {
        if self.end_throws.contains(&record.id) {
            return Err("the end could not be written".into());
        }
        self.ended
            .borrow_mut()
            .push(json!({ "id": record.id, "ts": ts, "cause": cause }));
        Ok(())
    }

    fn has_adapter(&self, harness: &str) -> bool {
        self.has_adapter.iter().any(|h| h == harness)
    }

    fn has_digest(&self, record: &ReconcilableRecord) -> bool {
        self.has_digest.contains(&record.id)
    }

    fn digest(&self, record: &ReconcilableRecord) -> BackfillStatus {
        self.digest
            .get(&record.id)
            .map_or(BackfillStatus::Done, from)
    }
}

// ── The strict vocabulary ────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum StrictHarness {
    Alpha,
    Beta,
}

impl AsRef<str> for StrictHarness {
    fn as_ref(&self) -> &str {
        match self {
            Self::Alpha => "alpha",
            Self::Beta => "beta",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum StrictHost {
    Tmux,
    Wezterm,
}

impl AsRef<str> for StrictHost {
    fn as_ref(&self) -> &str {
        match self {
            Self::Tmux => "tmux",
            Self::Wezterm => "wezterm",
        }
    }
}

/// An optional field that may be absent but not `null`, as zod's `.optional()` reads it.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct StrictFlags {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    model: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    verbose: Option<bool>,
}

/// Harness `alpha` or `beta`, host `tmux` or `wezterm`, launch flags
/// `{model?: string, verbose?: boolean}`.
#[derive(Debug, Clone, PartialEq)]
struct Strict;

impl SessionVocabulary for Strict {
    type Harness = StrictHarness;
    type Host = StrictHost;
    type LaunchFlags = StrictFlags;
}

// ── Sections ─────────────────────────────────────────────────────────────

fn reduce_events<V: SessionVocabulary>(text: &str) -> Value {
    let events = parse_session_events::<V>(text);
    let reduction = reduce_session_events(&events);
    json!({
        "eventLines": events.iter().map(SessionEvent::to_json).collect::<Vec<_>>(),
        "record": reduction.record.as_ref().map(SessionRecord::to_json_pretty),
        "state": reduction.state,
        "outcome": reduction.outcome,
        "ignored": reduction
            .ignored
            .iter()
            .map(|i| json!({ "index": i.index, "reason": i.reason }))
            .collect::<Vec<_>>(),
    })
}

fn record_parse<V: SessionVocabulary>(record: &Value) -> Outcome {
    match SessionRecord::<V>::from_value(record) {
        Ok(record) => Ok(json!({ "record": record })),
        Err(_) => error("invalid_record"),
    }
}

fn session_dir<V: SessionVocabulary>(steps: &[Value]) -> Value {
    let dir = temp_dir();
    let dir = dir.path();
    let mut results = Vec::new();
    for step in steps {
        let step = object(step);
        if let Some(event) = step.get("event") {
            let mut stamped = object(event);
            stamped.insert("ts".into(), get(&step, "ts").clone());
            let Some(event) = SessionEvent::<V>::from_value(&Value::Object(stamped)) else {
                results.push(json!({ "error": "invalid_event" }));
                continue;
            };
            let applied = record_session_event_applied_in(dir, &event).expect("recorded");
            results.push(json!({
                "applied": applied.map(|a| a.applied),
                "recordJson": read_or_null(&dir.join("record.json")),
            }));
        } else if let Some(name) = step.get("write") {
            let path = dir.join(name.as_str().expect("a file name"));
            fs::write(path, text(&step, "text")).expect("written");
            results.push(json!({}));
        } else if let Some(name) = step.get("append") {
            let path = dir.join(name.as_str().expect("a file name"));
            let mut bytes = fs::read(&path).unwrap_or_default();
            bytes.extend_from_slice(text(&step, "text").as_bytes());
            fs::write(path, bytes).expect("appended");
            results.push(json!({}));
        } else if step.contains_key("read") {
            let record = read_session_record_in::<V>(dir).expect("read");
            results.push(json!({ "record": record }));
        } else if let Some(offset) = step.get("tail") {
            let offset = offset.as_u64().expect("an offset");
            let tail = tail_session_events::<V>(dir, offset).expect("tailed");
            results.push(json!({
                "events": tail.events.iter().map(SessionEvent::to_json).collect::<Vec<_>>(),
                "offset": tail.offset,
            }));
        } else {
            panic!("unknown step {step:?}");
        }
    }
    json!({ "steps": results, "eventsText": read_or_null(&dir.join("events.jsonl")) })
}

fn redactor(input: &Map<String, Value>) -> Redactor {
    let mut opts = RedactorOptions::default().env(env(get(input, "env")));
    for name in strings(get(input, "envNames")) {
        opts = opts.env_name(name);
    }
    for pattern in get(input, "extraPatterns").as_array().into_iter().flatten() {
        let pattern = object(pattern);
        opts = opts.extra_pattern(text(&pattern, "id"), text(&pattern, "regex"));
    }
    match input.get("lint") {
        Some(Value::String(s)) if s == "throw" => {
            opts = opts.secret_rules(|_: &str| Err("the rule set failed".into()));
        }
        Some(Value::Array(ranges)) => {
            let ranges: Vec<RedactionRange> = ranges
                .iter()
                .map(|r| {
                    let (start, end, rule): (usize, usize, String) = from(r);
                    RedactionRange::new(start, end, rule)
                })
                .collect();
            opts = opts.secret_rules(move |_: &str| Ok(ranges.clone()));
        }
        Some(_) => opts = opts.secret_rules(|_: &str| Ok(Vec::new())),
        None => {}
    }
    Redactor::new(opts).expect("a redactor")
}

fn lifecycle_headless(input: &Map<String, Value>) -> Value {
    let ports = Ports::of(input);
    let spawn = object(get(input, "spawn"));
    let fails_after = text(input, "afterExit") == "throw";
    let returned = run_headless_session(
        &ports,
        |on_spawn| {
            if let Some(pid) = get(&spawn, "pid").as_u64() {
                on_spawn(u32::try_from(pid).expect("a pid"));
            }
            match get(&spawn, "result") {
                Value::Null => Err("spawn".to_string()),
                result => Ok(Exit(result.clone())),
            }
        },
        |_, ended_at| {
            ports.push(json!({ "afterExit": ended_at }));
            if fails_after {
                Err("afterExit".to_string())
            } else {
                Ok(())
            }
        },
    );
    let returned = match returned {
        Ok(result) => json!({ "result": result.0 }),
        Err(e) => json!({ "error": e }),
    };
    json!({ "emitted": *ports.emitted.borrow(), "onEnd": *ports.on_end.borrow(), "returned": returned })
}

fn lifecycle_interactive(input: &Map<String, Value>) -> Value {
    let ports = Ports::of(input);
    let open = object(get(input, "open"));
    let mut run = InteractiveRun::new(text(input, "host"), flag(input, "waits"));
    if let Some(preset) = opt_text(input, "preset") {
        run = run.preset_conversation_id(preset);
    }
    let returned = run_interactive_session(
        &ports,
        &run,
        || {
            if flag(&open, "beforeLaunch") {
                ports.push(json!({ "marker": "beforeLaunch" }));
            }
            match get(&open, "result") {
                Value::Null => Err("open".to_string()),
                result => Ok(HostOpened {
                    exit_code: result["exitCode"].as_i64().expect("an exit code"),
                    conversation_id: result["conversationId"].as_str().map(str::to_string),
                }),
            }
        },
        |opened| ports.push(json!({ "marker": "afterAttach", "opened": opened })),
    );
    let returned = match returned {
        Ok(result) => json!({ "result": result }),
        Err(e) => json!({ "error": e }),
    };
    json!({ "emitted": *ports.emitted.borrow(), "onEnd": *ports.on_end.borrow(), "returned": returned })
}

fn reconcile_run(input: &Map<String, Value>) -> Outcome {
    let records: Vec<ReconcilableRecord> = from(get(input, "records"));
    let probes = Reconciler {
        records: records.clone(),
        live: from(get(input, "live")),
        host_open: object(get(input, "hostOpen")),
        last_evidence: object(get(input, "lastEvidence")),
        reread: object(get(input, "reread")),
        end_throws: strings(get(input, "endThrows")),
        has_adapter: strings(get(input, "hasAdapter")),
        has_digest: strings(get(input, "hasDigest")),
        digest: object(get(input, "digest")),
        ended: RefCell::new(Vec::new()),
    };
    let opts = ReconcileOptions::new(int(input, "nowMs"))
        .grace_ms(int(input, "graceMs"))
        .dry_run(flag(input, "dryRun"))
        .machine(text(input, "machine"))
        .backfill(flag(input, "backfill"));
    match reconcile_sessions(&records, &opts, &probes) {
        Ok(report) => Ok(json!({ "report": report, "ended": *probes.ended.borrow() })),
        Err(ReconcileError::End { .. }) => error("end_failed"),
        Err(e) => panic!("reconcile failed: {e}"),
    }
}

fn host_open(value: &Value) -> HostOpen {
    match value {
        Value::String(s) if s == "failed" => HostOpen::Failed,
        other => HostOpen::from(other.as_bool()),
    }
}

fn is_run_id(id: &str) -> bool {
    id.len() == 28
        && id.starts_with("r-")
        && id[2..]
            .bytes()
            .all(|b| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&b))
}

#[allow(clippy::too_many_lines, reason = "one arm per section")]
fn run(section: &str, input: &Map<String, Value>) -> Outcome {
    Ok(match section {
        "envelope_parse" => match LogEnvelope::from_value(get(input, "line")) {
            Ok(envelope) => json!({ "envelope": envelope, "json": envelope.to_json() }),
            Err(_) => return error("invalid_envelope"),
        },
        "envelope_line" => {
            let source: LogSource = from(get(input, "source"));
            let correlation: Correlation = from(get(input, "correlation"));
            let envelope = LogEnvelope::new(
                text(input, "ts"),
                text(input, "kind"),
                text(input, "writer"),
                source,
            )
            .with_correlation(&correlation);
            let line = envelope.line(object(get(input, "fields")));
            // Written through the JSONL writer, the one place a line becomes text.
            let dir = temp_dir();
            let path = dir.path().join("line.jsonl");
            append_jsonl(&path, &line, AppendOptions::default()).expect("appended");
            let written = fs::read_to_string(&path).expect("read back");
            json!({ "json": written.strip_suffix('\n').expect("one line") })
        }
        "correlation_from_env" => to(&correlation_from_env(&env(get(input, "env")))),
        "author_from_env" => json!({ "author": author_from_env(&env(get(input, "env"))) }),
        "read_tag" => json!({ "value": read_tag(&env(get(input, "env")), &text(input, "name")) }),
        "session_env" => {
            let mut opts =
                SessionEnvOptions::new(text(input, "id")).machine(text(input, "machine"));
            if let Some(v) = opt_text(input, "pin") {
                opts = opts.pin(v);
            }
            if let Some(v) = opt_text(input, "task") {
                opts = opts.task(v);
            }
            if let Some(v) = opt_text(input, "projectRoot") {
                opts = opts.project_root(v);
            }
            if let Some(v) = opt_text(input, "run") {
                opts = opts.run(v);
            }
            if let Some(v) = opt_text(input, "subject") {
                opts = opts.subject(v);
            }
            if let Some(v) = opt_text(input, "author") {
                opts = opts.author(v);
            }
            json!({ "env": session_env(&opts).0 })
        }
        "sortable_id" => {
            let prefix = text(input, "prefix");
            let now = get(input, "now").as_u64().expect("a time");
            let id = new_sortable_id(&prefix, Some(now));
            let random = &id[id.len() - 16..];
            json!({
                "head": &id[..prefix.len() + 10],
                "length": id.len(),
                "randomIsBase32": random
                    .bytes()
                    .all(|b| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&b)),
            })
        }
        "machine_id_derive" => json!({ "id": derive_machine_id(&Probe::of(input)) }),
        "machine_id_cache_path" => {
            let home = opt_text(input, "home").map(PathBuf::from);
            let path = machine_id_cache_path(&env(get(input, "env")), home);
            json!({ "path": path.map(|p| p.to_string_lossy().into_owned()) })
        }
        "machine_id_resolve" => {
            let dir = temp_dir();
            let path = dir.path().join("cache").join("machine-id");
            if let Some(before) = opt_text(input, "cacheBefore") {
                fs::create_dir_all(path.parent().expect("a parent")).expect("created");
                fs::write(&path, before).expect("written");
            }
            let cache = flag(input, "cache").then_some(path.as_path());
            let id = resolve_machine_id(&Probe::of(input), cache);
            json!({ "id": id, "cacheAfter": read_or_null(&path) })
        }
        "resolve_originator" => to(&resolve_originator_with(
            Path::new("/work"),
            &Originators(input),
            flag(input, "identity"),
        )),
        "jsonl_append" => {
            let dir = temp_dir();
            let path = dir.path().join("sub").join("log.jsonl");
            if let Some(before) = opt_text(input, "before") {
                fs::create_dir_all(path.parent().expect("a parent")).expect("created");
                fs::write(&path, before).expect("written");
            }
            let opts = match get(input, "sync").as_bool() {
                Some(sync) => AppendOptions::default().sync(sync),
                None => AppendOptions::default(),
            };
            for value in get(input, "values").as_array().expect("values") {
                append_jsonl(&path, value, opts).expect("appended");
            }
            json!({ "after": fs::read_to_string(&path).expect("read back") })
        }
        "jsonl_parse" => json!({ "values": parse_jsonl(&text(input, "text")) }),
        "jsonl_read_from" => {
            let dir = temp_dir();
            let path = dir.path().join("log.jsonl");
            if let Some(text) = opt_text(input, "text") {
                fs::write(&path, text).expect("written");
            }
            let offset = get(input, "offset").as_u64().expect("an offset");
            to(&read_jsonl_from(&path, offset).expect("read"))
        }
        "hook_normalize" => {
            let harness = HookHarness::from_id(&text(input, "harness")).expect("a harness");
            let envelope = match input.get("text") {
                Some(t) => normalize_hook_text(harness, t.as_str().expect("text")),
                None => normalize_hook(harness, get(input, "payload")),
            };
            let reads: Vec<Value> = get(input, "reads")
                .as_array()
                .into_iter()
                .flatten()
                .map(|read| {
                    let read = object(read);
                    let key = text(&read, "key");
                    match text(&read, "fn").as_str() {
                        "string" => json!(raw_string(&envelope, &key)),
                        "number" => json!(raw_number(&envelope, &key)),
                        _ => match raw_value(&envelope, &key) {
                            Some(value) => json!({ "present": true, "value": value }),
                            None => json!({ "present": false }),
                        },
                    }
                })
                .collect();
            json!({ "envelope": envelope, "reads": reads })
        }
        "permission_notification" => json!({
            "waits": is_permission_notification(get(input, "type").as_str()),
        }),
        "run_state_for_status" => {
            let status: AgentStatus = from(get(input, "status"));
            json!({ "state": run_state_for_status(status) })
        }
        "legal_transition" => json!({
            "legal": is_legal_transition(from(get(input, "from")), from(get(input, "to"))),
        }),
        "reduce_events" => match text(input, "vocabulary").as_str() {
            "loose" => reduce_events::<LooseVocabulary>(&text(input, "text")),
            _ => reduce_events::<Strict>(&text(input, "text")),
        },
        "record_parse" => {
            return match text(input, "vocabulary").as_str() {
                "loose" => record_parse::<LooseVocabulary>(get(input, "record")),
                _ => record_parse::<Strict>(get(input, "record")),
            };
        }
        "session_dir" => {
            let steps = get(input, "steps").as_array().expect("steps");
            match text(input, "vocabulary").as_str() {
                "loose" => session_dir::<LooseVocabulary>(steps),
                _ => session_dir::<Strict>(steps),
            }
        }
        "scan_ps" => json!({
            "found": parse_ps_environment(&text(input, "withEnv"), &text(input, "withoutEnv")),
        }),
        "scan_darwin" => {
            let ps = FakePs {
                first: get(input, "first").clone(),
                second: get(input, "second").clone(),
                calls: Mutex::new(Vec::new()),
            };
            let found =
                scan_tagged_processes(&ps, &ScanOptions::default().platform(Platform::MacOs));
            json!({ "found": found, "calls": *ps.calls.lock().expect("the call list") })
        }
        "scan_proc" => {
            let dir = temp_dir();
            for (name, environ) in object(get(input, "entries")) {
                let entry = dir.path().join(&name);
                fs::create_dir_all(&entry).expect("created");
                if let Some(environ) = environ.as_str() {
                    fs::write(entry.join("environ"), environ).expect("written");
                }
            }
            let opts = ScanOptions::default()
                .platform(Platform::Linux)
                .proc_dir(dir.path());
            let found = scan_tagged_processes(&NoRunner, &opts).map(|mut found| {
                found.sort_by_key(|p| p.pid);
                found
            });
            json!({ "found": found })
        }
        "process_scan_supported" => json!({
            "supported": process_scan_supported(Platform::from_node_name(&text(input, "platform"))),
        }),
        "reconcile_decide" => to(&decide_reconcile(&ReconcileEvidence {
            process: get(input, "process").as_bool(),
            host_open: host_open(get(input, "hostOpen")),
            quiet_ms: int(input, "quietMs"),
            grace_ms: int(input, "graceMs"),
        })),
        "reconcile_run" => return reconcile_run(input),
        "ended_as_lost" => {
            let outcome: Option<SessionOutcome> = from(get(input, "outcome"));
            json!({ "lost": ended_as_lost(from(get(input, "state")), outcome) })
        }
        "lifecycle_end_session" => {
            let ports = Ports::of(input);
            end_session(
                &ports,
                from(get(input, "fallback")),
                &text(input, "at"),
                &text(input, "cause"),
            );
            json!({ "emitted": *ports.emitted.borrow() })
        }
        "lifecycle_headless" => lifecycle_headless(input),
        "lifecycle_interactive" => lifecycle_interactive(input),
        "resolve_run" => {
            let given_run = opt_text(input, "run");
            let ctx = resolve_run(
                given_run.as_deref(),
                opt_text(input, "subject").as_deref(),
                opt_text(input, "fallbackSubject").as_deref(),
                &env(get(input, "env")),
            );
            let minted = given_run.is_none() && ctx.minted && is_run_id(&ctx.run);
            let mut out = object(&to(&ctx));
            if minted {
                out.insert("run".into(), json!("<new run id>"));
            }
            Value::Object(out)
        }
        "resolve_lineage" => {
            let parents = object(get(input, "parents"));
            let alive: Vec<i64> = from(get(input, "alivePids"));
            let parent = resolve_lineage(
                &text(input, "id"),
                &text(input, "startedAt"),
                |session| {
                    parents
                        .get(session)
                        .map(|ended| ended.as_str().map(str::to_string))
                },
                |pid| alive.contains(&i64::from(pid)),
                &env(get(input, "env")),
            );
            json!({ "parent": parent })
        }
        "redact" => to(&redactor(input).redact(&text(input, "text"))),
        "secret_rules" => {
            let text: String = text(input, "dotted").replace('\u{b7}', "");
            let opts = RedactorOptions::default().env(env(&json!({})));
            to(&Redactor::new(opts).expect("a redactor").redact(&text))
        }
        "redact_json" => to(&redactor(input).redact_json(get(input, "value"))),
        "redacted_line" => {
            let redactor = redactor(input);
            let dir = temp_dir();
            let path = dir.path().join("lines.jsonl");
            let redactions = append_redacted_jsonl(
                &path,
                get(input, "line"),
                &redactor,
                AppendOptions::default(),
            )
            .expect("appended");
            json!({ "text": fs::read_to_string(&path).expect("read back"), "redactions": redactions })
        }
        "redactor_create" => {
            let mut opts = RedactorOptions::default().env(Vec::<(String, String)>::new());
            for pattern in get(input, "extraPatterns").as_array().into_iter().flatten() {
                let pattern = object(pattern);
                opts = opts.extra_pattern(text(&pattern, "id"), text(&pattern, "regex"));
            }
            match Redactor::new(opts) {
                Ok(_) => json!({ "created": true }),
                Err(_) => return error("invalid_pattern"),
            }
        }
        "redact_pattern_problem" => {
            let problem = redact_pattern_problem(&text(input, "regex")).map(|p| {
                if p == CATASTROPHIC_PROBLEM {
                    "catastrophic"
                } else {
                    "invalid"
                }
            });
            json!({ "problem": problem })
        }
        "merge_redactions" => {
            let mut into = Redactions::new();
            for (rule, n) in object(get(input, "into")) {
                into.add(
                    &rule,
                    usize::try_from(n.as_u64().expect("a count")).expect("fits"),
                );
            }
            let mut add = Redactions::new();
            for (rule, n) in object(get(input, "from")) {
                add.add(
                    &rule,
                    usize::try_from(n.as_u64().expect("a count")).expect("fits"),
                );
            }
            merge_redactions(&mut into, &add);
            json!({ "result": into })
        }
        other => panic!("unknown section {other}"),
    })
}

// ── Tests ────────────────────────────────────────────────────────────────

#[test]
fn the_suite_is_the_agent_observe_suite_with_the_ts_package_as_reference() {
    let suite = suite();
    assert_eq!(
        (suite.family.as_str(), suite.reference.as_str()),
        ("agent-observe", "ts")
    );
}

#[test]
fn the_suite_has_exactly_the_sections_this_crate_runs() {
    let suite = suite();
    let names: Vec<&str> = suite.sections.keys().map(String::as_str).collect();
    let mut known: Vec<&str> = SECTIONS.iter().map(|(name, _, _)| *name).collect();
    known.sort_unstable();
    assert_eq!(names, known);
}

#[test]
fn every_case_input_has_the_keys_its_section_takes() {
    for (name, section) in &suite().sections {
        let (_, required, optional) = SECTIONS
            .iter()
            .find(|(s, _, _)| s == name)
            .expect("a known section");
        for case in &section.cases {
            for key in *required {
                assert!(
                    case.input.contains_key(*key),
                    "{name}: {}: no {key}",
                    case.name
                );
            }
            for key in case.input.keys() {
                assert!(
                    required.contains(&key.as_str()) || optional.contains(&key.as_str()),
                    "{name}: {}: unknown input key {key}",
                    case.name
                );
            }
        }
    }
}

#[test]
fn every_case_gives_what_the_reference_wrote() {
    let mut ran = 0;
    let mut failures = Vec::new();
    for (name, section) in &suite().sections {
        assert!(!section.cases.is_empty(), "{name}: no cases");
        for case in &section.cases {
            let want: Outcome = match (&case.expect, &case.error) {
                (Some(expect), None) => Ok(expect.clone()),
                (None, Some(error)) => {
                    Err(error["kind"].as_str().expect("an error kind").to_string())
                }
                _ => panic!("{name}: {}: a case has expect or error", case.name),
            };
            if let Some(skip) = case.skip.as_ref().and_then(|s| s.get("rust")) {
                assert!(
                    !skip.is_empty(),
                    "{name}: {}: a skip needs a reason",
                    case.name
                );
                continue;
            }
            if let Some(platforms) = &case.platforms
                && !platforms.iter().any(|p| p == this_platform())
            {
                continue;
            }
            let got = run(name, &case.input);
            let agrees = match (&got, &want) {
                (Ok(got), Ok(want)) => same(got, want),
                (Err(got), Err(want)) => got == want,
                _ => false,
            };
            if !agrees {
                failures.push(format!(
                    "{name}: {}\n  want {}\n  got  {}",
                    case.name,
                    show(&want),
                    show(&got)
                ));
            }
            ran += 1;
        }
    }
    assert!(
        failures.is_empty(),
        "{} cases differ:\n{}",
        failures.len(),
        failures.join("\n")
    );
    assert!(ran > 0);
}

fn show(outcome: &Outcome) -> String {
    match outcome {
        Ok(value) => value.to_string(),
        Err(kind) => format!("error {kind}"),
    }
}
