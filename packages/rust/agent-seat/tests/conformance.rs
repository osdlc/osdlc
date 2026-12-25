//! Runs the agent-seat conformance suite, `packages/conformance/agent-seat/`:
//! one JSON file per section (`packages/conformance/agent-seat/host_tmux.json`
//! and so on), each holding cases of `{ name, input, expect }` or
//! `{ name, input, error }`. The TypeScript `@osdlc/agent-seat` package is the
//! family's reference: its generator writes every `expect` and `error`
//! (`pnpm --filter @osdlc/agent-seat conformance:write`). Do not edit one
//! here. A case added on either side goes in the suite.
//!
//! A host case drives a host whose commands go to a scripted runner: each
//! command is recorded, and answered by the first unused scripted answer
//! with the same binary label and argv (and stdin holding `inputIncludes`),
//! else by the last such answer again, else by a spawn failure. Files are
//! written under a fresh runtime directory, and paths of this machine in a
//! result are written as placeholders (`$RUNTIME`, `$TMP`, `$CWD`, `$HOME`,
//! `$UID`). The clock and the sleeps are fake; codex rollout names are read
//! in UTC, as the reference runs.
//!
//! The suite's sections must be exactly the ones this test runs, and a case
//! key this test does not know fails it. Numbers compare by value, so `2` and
//! `2.0` are equal.

use std::collections::{BTreeMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use agent_seat::codex::{
    ROLLOUT_CREATED_MARGIN_MS, RolloutCandidate, SessionIdWait, Sleep, codex_sessions_dir,
    find_codex_session_id_in, newest_rollout_session_id_since, parse_rollout_meta,
    rollout_created_ms_in, rollout_day_dirs_in, rollout_name_time_ms_in, walk_rollout_files,
};
use agent_seat::harness::SESSION_ID_WAIT_MS;
use agent_seat::hosts::cmux::{self, CmuxOptions, make_cmux_host};
use agent_seat::hosts::herdr::{self, HerdrOptions, HerdrPane, PaneCommand, make_herdr_host};
use agent_seat::hosts::herdr_app::{
    self, HC_SESSION_LABEL, HcCoreState, HerdrAppOptions, hc_core_state, hc_socket_candidates,
    make_herdr_app_host,
};
use agent_seat::hosts::jetbrains::{
    self, JetbrainsEndpoint, JetbrainsOptions, make_jetbrains_host, parse_registry_entry,
};
use agent_seat::hosts::orca::{self, OrcaOptions, make_orca_host, resolve_orca_handle};
use agent_seat::hosts::otty::{self, OttyOptions, OttyPick, make_otty_host};
use agent_seat::hosts::registry::{RegistryTrustOptions, deepest_containing, read_host_registry};
use agent_seat::hosts::session_panes::{
    bound_pane, recall_session_pane, remember_session_pane, remembered_session_panes,
    session_of_pane,
};
use agent_seat::hosts::terminal::{TerminalOptions, make_terminal_host};
use agent_seat::hosts::tmux::{self, TmuxOptions, make_tmux_host};
use agent_seat::hosts::vscode::{VscodeOptions, make_vscode_host};
use agent_seat::hosts::vscode_client::{
    PING_TIMEOUT_MS, SharedTransport, VscodeReply, VscodeWindow, live_windows, parse_reply,
    window_for_cwd,
};
use agent_seat::hosts::wezterm::{self, WeztermOptions, make_wezterm_host};
use agent_seat::hosts::window::{
    self, TERMINAL_APP_PATH, WindowOpener, WindowOptions, make_window_host,
};
use agent_seat::hosts::window_wait::window_wait_command;
use agent_seat::{
    Binary, ClaudeLaunchFlags, CommandRequest, EnvOverrides, FindQuery, HOST_NAMES, HOST_PARTS,
    Host, HostError, HostName, HostPart, HostPartMissing, HostRegistryOptions, HostStateOptions,
    JETBRAINS_PROTOCOL, JetbrainsSettings, ListHarnessProcessesOptions, ModelChoice, Platform,
    Platforms, ReadPath, SESSION_ID_ENV, SendRequest, SessionRequest, WAIT_TIMEOUT_EXIT,
    check_focus, command_argv, command_line, ensure_workspace, env_prefix_line, harness_argv,
    harness_native_send, harness_or_null, has_part, host_can_wait, host_registry,
    host_registry_dir, list_harness_processes, part, require_part, session_id_slug,
    supports_platform, try_focus, validate_harness, with_env,
};
use command_seam::{
    CommandResult, CommandRunner, EnvMode, RunOptions, SpawnProblem, StopReason, StreamRunner,
};
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{Map, Value, json};

/// The suite's directory. A path, not an `include_str!`: the suite is one
/// file per section and the test finds the files itself, so a section it
/// does not run fails it.
fn suite_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../conformance/agent-seat")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SuiteFile {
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
    #[serde(default, deserialize_with = "present")]
    expect: Option<Value>,
    error: Option<ErrorCase>,
    platforms: Option<Vec<String>>,
    skip: Option<BTreeMap<String, String>>,
}

/// An `expect` that is there, `null` included.
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ErrorCase {
    kind: String,
    message: Option<String>,
}

/// An error as a case writes it: a kind and a message.
type Failure = (String, String);

/// What a case gives: a value, or an error kind and message.
type Outcome = Result<Value, Failure>;

fn host_error(e: HostError) -> Failure {
    (e.kind.as_str().to_string(), e.message)
}

fn missing(e: HostPartMissing) -> Failure {
    ("host_part_missing".to_string(), e.to_string())
}

fn to_json<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("serializable")
}

fn from<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|e| panic!("cannot read {value}: {e}"))
}

/// `value`, or the type's default when it is `null`.
fn from_or_default<T: serde::de::DeserializeOwned + Default>(value: &Value) -> T {
    if value.is_null() {
        T::default()
    } else {
        from(value)
    }
}

fn arg(args: &[Value], i: usize) -> &Value {
    args.get(i).unwrap_or(&Value::Null)
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_else(|| panic!("not a string: {v}"))
}

fn opt_text(v: &Value) -> Option<&str> {
    v.as_str()
}

fn platform(v: &Value) -> Platform {
    Platform::from_name(text(v))
}

fn path_text(p: &Path) -> Value {
    Value::String(p.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------- the case's world

/// One scripted answer: a command line and what it gives.
#[derive(Deserialize, Clone, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Answer {
    bin: Option<String>,
    #[serde(default)]
    argv: Vec<String>,
    input_includes: Option<String>,
    exit_code: Option<i32>,
    stdout: Option<String>,
    stderr: Option<String>,
    /// The run never exited: `timeout`, `spawn` or `signal`.
    stop: Option<String>,
    error: Option<String>,
    /// For the VS Code transport: the window's raw reply.
    reply: Option<Value>,
}

/// Most commands one case may run; past it every command fails, so a loop ends.
const CALL_CAP: usize = 200;

#[derive(Default)]
struct Log {
    calls: Vec<Value>,
    used: HashSet<usize>,
    sleeps: Vec<u64>,
    notices: Vec<String>,
    skips: Vec<String>,
    deadlines: u32,
    clock: i64,
}

/// A case's runtime directory, scripted answers, fake clock and records.
struct World {
    runtime: PathBuf,
    _dir: tempfile::TempDir,
    script: Vec<Answer>,
    log: Mutex<Log>,
}

type W = Arc<World>;

impl World {
    /// The world of `input`, its strings' placeholders made real, its files written.
    fn new(input: &Value) -> (W, Value) {
        let dir = tempfile::Builder::new()
            .prefix("agent-seat-conf-")
            .tempdir()
            .expect("a temporary directory");
        let runtime = fs::canonicalize(dir.path()).expect("a real path");
        let ex = expand(input, &runtime);
        let script: Vec<Answer> = from_or_default(ex.get("script").unwrap_or(&Value::Null));
        let clock = ex.get("now").and_then(Value::as_i64).unwrap_or(1_000_000);
        let world = Arc::new(World {
            runtime,
            _dir: dir,
            script,
            log: Mutex::new(Log {
                clock,
                ..Log::default()
            }),
        });
        world.write_files(
            ex.get("files")
                .and_then(Value::as_array)
                .map_or(&[], Vec::as_slice),
            ex.get("dirModes")
                .and_then(Value::as_array)
                .map_or(&[], Vec::as_slice),
        );
        (world, ex)
    }

    fn log(&self) -> std::sync::MutexGuard<'_, Log> {
        self.log.lock().expect("the log")
    }

    /// The answer for a command: the first unused match, else the last match again.
    fn answer(&self, bin: &str, argv: &[String], input: Option<&str>) -> Option<Answer> {
        let mut log = self.log();
        let mut last = None;
        for (i, a) in self.script.iter().enumerate() {
            if a.bin.as_deref().is_some_and(|b| b != bin) || a.argv != argv {
                continue;
            }
            if a.input_includes
                .as_deref()
                .is_some_and(|inc| !input.unwrap_or_default().contains(inc))
            {
                continue;
            }
            if log.used.insert(i) {
                return Some(a.clone());
            }
            last = Some(i);
        }
        last.map(|i| self.script[i].clone())
    }

    fn record(&self, call: Value) -> bool {
        let mut log = self.log();
        if log.calls.len() >= CALL_CAP {
            return false;
        }
        log.calls.push(call);
        true
    }

    fn runner(self: &Arc<Self>, bin: &str) -> Arc<dyn CommandRunner> {
        Arc::new(ScriptRunner {
            world: self.clone(),
            bin: bin.to_string(),
        })
    }

    fn sleep(self: &Arc<Self>) -> Sleep {
        let w = self.clone();
        Arc::new(move |ms| {
            let mut log = w.log();
            log.sleeps.push(ms);
            log.clock += i64::try_from(ms).expect("a pause in range");
        })
    }

    fn now(self: &Arc<Self>) -> Arc<dyn Fn() -> i64 + Send + Sync> {
        let w = self.clone();
        Arc::new(move || w.log().clock)
    }

    fn transport(self: &Arc<Self>) -> SharedTransport {
        let w = self.clone();
        Arc::new(
            move |win: &VscodeWindow, body: &Map<String, Value>, timeout: Option<u64>| {
                let op = match body.get("op") {
                    Some(Value::String(s)) => s.clone(),
                    Some(v) => v.to_string(),
                    None => "undefined".to_string(),
                };
                let argv = vec![win.pid.to_string(), op];
                let mut call = json!({ "bin": "vscode", "argv": argv, "body": body });
                if let Some(t) = timeout {
                    call["timeoutMs"] = t.into();
                }
                let a = if w.record(call) {
                    w.answer("vscode", &argv, None)
                } else {
                    None
                };
                match a {
                    None => VscodeReply::Err(format!(
                        "scripted transport: no answer for: {}",
                        argv.join(" ")
                    )),
                    Some(a) => parse_reply(&a.reply.unwrap_or(Value::Null).to_string()),
                }
            },
        )
    }

    /// Puts the case's files in the runtime directory: mode 0644 unless the case
    /// sets one, folders 0755 unless `dirModes` sets one.
    fn write_files(&self, files: &[Value], dir_modes: &[Value]) {
        for f in files {
            let path = self.runtime.join(text(&f["path"]));
            fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
            let body = match f.get("text") {
                Some(t) => text(t).to_string(),
                None => format!(
                    "{}\n",
                    serde_json::to_string_pretty(f.get("json").unwrap_or(&Value::Null))
                        .expect("serializable")
                ),
            };
            fs::write(&path, body).expect("written");
            set_mode(
                &path,
                f.get("mode").and_then(Value::as_str).unwrap_or("644"),
            );
            if let Some(ago) = f.get("mtimeAgoMs").and_then(Value::as_u64) {
                let at = SystemTime::now() - Duration::from_millis(ago);
                fs::File::options()
                    .write(true)
                    .open(&path)
                    .and_then(|file| file.set_modified(at))
                    .expect("an mtime");
            }
        }
        set_folder_modes(&self.runtime);
        for d in dir_modes {
            set_mode(&self.runtime.join(text(&d["path"])), text(&d["mode"]));
        }
    }

    /// Every file under the runtime directory, by relative path, parsed when it is JSON.
    fn files(&self) -> Value {
        fn walk(root: &Path, dir: &Path, out: &mut Map<String, Value>) {
            let mut names: Vec<PathBuf> = fs::read_dir(dir)
                .expect("a folder")
                .map(|e| e.expect("an entry").path())
                .collect();
            names.sort();
            for path in names {
                if path.is_dir() {
                    walk(root, &path, out);
                } else {
                    let body = fs::read_to_string(&path).expect("readable");
                    let value = serde_json::from_str::<Value>(&body).unwrap_or(Value::String(body));
                    let rel = path
                        .strip_prefix(root)
                        .expect("under the root")
                        .to_string_lossy()
                        .replace('\\', "/");
                    out.insert(rel, value);
                }
            }
        }
        let mut out = Map::new();
        walk(&self.runtime, &self.runtime, &mut out);
        Value::Object(out)
    }

    /// `value` with this machine's paths written as placeholders.
    fn normalize(&self, value: Value) -> Value {
        let tmp = std::env::temp_dir()
            .to_string_lossy()
            .trim_end_matches(['/', '\\'])
            .to_string();
        let cwd = std::env::current_dir()
            .expect("a working directory")
            .to_string_lossy()
            .into_owned();
        let home = home().to_string_lossy().into_owned();
        let swaps = [
            (self.runtime.to_string_lossy().into_owned(), "$RUNTIME"),
            (tmp, "$TMP"),
            (cwd, "$CWD"),
            (home, "$HOME"),
        ];
        let uid = uid_of(&self.runtime);
        let fix = |s: &str| -> String {
            let mut out = s.to_string();
            for (from, to) in &swaps {
                if !from.is_empty() && from != "/" {
                    out = out.replace(from.as_str(), to);
                }
            }
            if let Some(uid) = uid {
                out = out
                    .replace(&format!("/run/user/{uid}/"), "/run/user/$UID/")
                    .replace(&format!("owned by uid {uid},"), "owned by uid $UID,");
            }
            out
        };
        map_strings(value, &fix)
    }

    fn normalize_failure(&self, (kind, message): Failure) -> Failure {
        let v = self.normalize(Value::String(message));
        (kind, v.as_str().expect("a string").to_string())
    }

    /// The records a case shows besides its value: sleeps, notices, deadlines.
    fn extras(&self, out: &mut Map<String, Value>) {
        let log = self.log();
        if !log.sleeps.is_empty() {
            out.insert("sleeps".into(), to_json(&log.sleeps));
        }
        if !log.notices.is_empty() {
            out.insert("notices".into(), to_json(&log.notices));
        }
        if log.deadlines > 0 {
            out.insert("deadlines".into(), log.deadlines.into());
        }
    }

    fn calls(&self) -> Value {
        Value::Array(self.log().calls.clone())
    }
}

/// `value` with every string, and every object key, passed through `fix`.
fn map_strings(value: Value, fix: &dyn Fn(&str) -> String) -> Value {
    match value {
        Value::String(s) => Value::String(fix(&s)),
        Value::Array(a) => Value::Array(a.into_iter().map(|v| map_strings(v, fix)).collect()),
        Value::Object(o) => Value::Object(
            o.into_iter()
                .map(|(k, v)| (fix(&k), map_strings(v, fix)))
                .collect(),
        ),
        v => v,
    }
}

/// `value` with `$RUNTIME` and `$HOME` in its strings made real.
fn expand(value: &Value, runtime: &Path) -> Value {
    let runtime = runtime.to_string_lossy().into_owned();
    let home = home().to_string_lossy().into_owned();
    map_strings(value.clone(), &|s| {
        s.replace("$RUNTIME", &runtime).replace("$HOME", &home)
    })
}

fn home() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

#[cfg(unix)]
fn uid_of(path: &Path) -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|m| m.uid())
}

#[cfg(not(unix))]
fn uid_of(_: &Path) -> Option<u32> {
    None
}

#[cfg(unix)]
fn set_mode(path: &Path, octal: &str) {
    use std::os::unix::fs::PermissionsExt;
    let mode = u32::from_str_radix(octal, 8).expect("an octal mode");
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).expect("a mode");
}

#[cfg(not(unix))]
fn set_mode(_: &Path, _: &str) {}

fn set_folder_modes(dir: &Path) {
    for entry in fs::read_dir(dir).expect("a folder") {
        let path = entry.expect("an entry").path();
        if path.is_dir() {
            set_mode(&path, "755");
            set_folder_modes(&path);
        }
    }
}

/// What kind of failed spawn an error text describes, as the TypeScript
/// runner's `classifyFailure` reads it: a working-directory error first (its
/// text also says `ENOENT`), then a missing binary, then one that cannot run.
fn spawn_problem(error: &str) -> SpawnProblem {
    let word = |w: &str| {
        error
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .any(|x| x == w)
    };
    if error.contains(": cwd ") {
        SpawnProblem::BadCwd
    } else if word("ENOENT") || error.contains("Executable not found in $PATH") {
        SpawnProblem::NotFound
    } else if word("EACCES") || word("EPERM") || word("ENOEXEC") {
        SpawnProblem::NotExecutable
    } else {
        SpawnProblem::Other
    }
}

/// A scripted answer as a command result.
fn result_of(a: Option<&Answer>, unanswered: &str) -> CommandResult {
    let Some(a) = a else {
        return CommandResult::stopped(StopReason::Spawn(SpawnProblem::Other))
            .stop_details(None, Some(unanswered.to_string()));
    };
    let stdout = a.stdout.clone().unwrap_or_default();
    let stderr = a.stderr.clone().unwrap_or_default();
    if let Some(stop) = &a.stop {
        let reason = match stop.as_str() {
            "timeout" => StopReason::Timeout,
            "spawn" => StopReason::Spawn(spawn_problem(a.error.as_deref().unwrap_or_default())),
            "signal" => StopReason::Signal,
            other => panic!("no stop {other}"),
        };
        return CommandResult::stopped(reason)
            .stdout(stdout)
            .stderr(stderr)
            .stop_details(
                None,
                Some(
                    a.error
                        .clone()
                        .unwrap_or_else(|| format!("scripted {stop}")),
                ),
            );
    }
    CommandResult::exited(a.exit_code.unwrap_or(0))
        .stdout(stdout)
        .stderr(stderr)
}

/// A command result written in a case (`{exitCode, stdout, stderr, stop, error}`).
fn result_from(spec: &Value) -> CommandResult {
    result_of(Some(&from::<Answer>(spec)), "")
}

fn lossy(args: &[OsString]) -> Vec<String> {
    args.iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

/// A run's environment as the record shows it: sorted names, `null` for an unset.
fn env_record(env: &EnvMode) -> Option<Value> {
    let pairs: BTreeMap<String, Value> = match env {
        EnvMode::Inherit => return None,
        EnvMode::Extend(m) => m
            .iter()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.as_ref()
                        .map_or(Value::Null, |v| v.to_string_lossy().into_owned().into()),
                )
            })
            .collect(),
        EnvMode::Replace(m) => m
            .iter()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.to_string_lossy().into_owned().into(),
                )
            })
            .collect(),
    };
    Some(to_json(&pairs))
}

/// Runs a host's commands against the world's script, recording each.
struct ScriptRunner {
    world: W,
    bin: String,
}

impl CommandRunner for ScriptRunner {
    fn binary(&self) -> Option<&OsStr> {
        Some(OsStr::new(&self.bin))
    }

    fn run(&self, args: &[OsString], opts: &RunOptions) -> CommandResult {
        let argv = lossy(args);
        let input = opts
            .input
            .as_ref()
            .map(|b| String::from_utf8_lossy(b).into_owned());
        let mut call = Map::new();
        call.insert("bin".into(), self.bin.clone().into());
        call.insert("argv".into(), to_json(&argv));
        if let Some(i) = &input {
            call.insert("input".into(), i.clone().into());
        }
        if let Some(env) = env_record(&opts.env) {
            call.insert("env".into(), env);
        }
        if let Some(cwd) = &opts.cwd {
            call.insert("cwd".into(), path_text(cwd));
        }
        if let Some(t) = opts.timeout {
            call.insert(
                "timeoutMs".into(),
                u64::try_from(t.as_millis()).expect("a timeout").into(),
            );
        }
        let a = if self.world.record(Value::Object(call)) {
            self.world.answer(&self.bin, &argv, input.as_deref())
        } else {
            None
        };
        result_of(
            a.as_ref(),
            &format!(
                "scripted runner: no answer for: {} {}",
                self.bin,
                argv.join(" ")
            ),
        )
    }
}

/// The terminal host's live runner, scripted.
struct ScriptStream {
    world: W,
    bin: String,
}

impl StreamRunner for ScriptStream {
    fn binary(&self) -> Option<&OsStr> {
        Some(OsStr::new(&self.bin))
    }

    fn run(&self, args: &[OsString], opts: &RunOptions) -> CommandResult {
        let argv = lossy(args);
        let mut call = Map::new();
        call.insert("bin".into(), self.bin.clone().into());
        call.insert("argv".into(), to_json(&argv));
        if let Some(env) = env_record(&opts.env) {
            call.insert("env".into(), env);
        }
        if let Some(cwd) = &opts.cwd {
            call.insert("cwd".into(), path_text(cwd));
        }
        let a = if self.world.record(Value::Object(call)) {
            self.world.answer(&self.bin, &argv, None)
        } else {
            None
        };
        result_of(
            a.as_ref(),
            &format!(
                "scripted runner: no answer for: {} {}",
                self.bin,
                argv.join(" ")
            ),
        )
    }
}

/// A caller's own window opener: its argv, then the shell command.
struct CaseOpener {
    available: bool,
    prefix: Vec<String>,
}

impl WindowOpener for CaseOpener {
    fn available(&self) -> bool {
        self.available
    }

    fn argv(&self, shell_command: &str, _: &CommandRequest) -> Vec<String> {
        let mut argv = self.prefix.clone();
        argv.push(shell_command.to_string());
        argv
    }
}

// ---------------------------------------------------------------- hosts

fn probe(value: bool) -> agent_seat::hosts::Probe {
    Arc::new(move || value)
}

/// Builds the host a host case drives, its runners wired to the case's world.
fn build_host(name: &str, opts: &Value, w: &W) -> Box<dyn Host> {
    let available = opts.get("available").and_then(Value::as_bool).map(probe);
    let state = HostStateOptions {
        runtime_dir: Some(w.runtime.clone()),
        registry_dir: None,
    };
    let session = opts
        .get("session")
        .and_then(Value::as_str)
        .map(str::to_string);
    match name {
        "terminal" => {
            let world = w.clone();
            Box::new(make_terminal_host(TerminalOptions {
                stream_runner: Some(Arc::new(move |bin: &str| -> Box<dyn StreamRunner> {
                    Box::new(ScriptStream {
                        world: world.clone(),
                        bin: bin.to_string(),
                    })
                })),
            }))
        }
        "tmux" => Box::new(make_tmux_host(TmuxOptions {
            runner: Some(w.runner("tmux")),
            available,
            inside: Some(probe(opts.get("inside") == Some(&Value::Bool(true)))),
            sleep: Some(w.sleep()),
            now: Some(w.now()),
        })),
        "wezterm" => Box::new(make_wezterm_host(WeztermOptions {
            runner: Some(w.runner("wezterm")),
            available,
            platform: Some(Platform::from_name(
                opts.get("platform")
                    .and_then(Value::as_str)
                    .unwrap_or("linux"),
            )),
            local_host: Some(
                opts.get("localHost")
                    .and_then(Value::as_str)
                    .unwrap_or("devbox")
                    .to_string(),
            ),
            state,
        })),
        "cmux" => Box::new(make_cmux_host(CmuxOptions {
            binary: opts.get("binary").map(|b| b.as_str().map(str::to_string)),
            runner: Some(w.runner("cmux")),
            available,
        })),
        "otty" => Box::new(make_otty_host(OttyOptions {
            runner: Some(w.runner("otty")),
            available,
        })),
        "herdr" => Box::new(make_herdr_host(HerdrOptions {
            runner: Some(w.runner("herdr")),
            available,
            session,
            state,
        })),
        "herdr-app" => {
            let core: HcCoreState = from(
                opts.get("coreState")
                    .unwrap_or(&Value::String("running".into())),
            );
            Box::new(make_herdr_app_host(HerdrAppOptions {
                runner: Some(w.runner("hc")),
                app_runner: Some(w.runner("herdr-app")),
                available,
                app_available: Some(probe(opts.get("appAvailable") == Some(&Value::Bool(true)))),
                session,
                core_state: Some(Arc::new(move || core)),
                sleep: Some(w.sleep()),
            }))
        }
        "orca" => Box::new(make_orca_host(OrcaOptions {
            binary: Some(match opts.get("binary") {
                Some(b) => b.as_str().map(str::to_string),
                None => Some("orca".to_string()),
            }),
            runner: Some(w.runner("orca")),
            repo_root: opts
                .get("repoRoot")
                .and_then(Value::as_str)
                .map(str::to_string),
            state,
        })),
        "vscode" => Box::new(make_vscode_host(VscodeOptions {
            available,
            windows: opts.get("windows").map(|ws| {
                let windows: Vec<VscodeWindow> = from(ws);
                let source: agent_seat::hosts::vscode::WindowsSource =
                    Arc::new(move || windows.clone());
                source
            }),
            transport: Some(w.transport()),
            state,
        })),
        "jetbrains" => {
            let alive: Option<Vec<i64>> = opts.get("alive").map(from);
            let roots: BTreeMap<String, Option<String>> =
                from_or_default(opts.get("gitRoot").unwrap_or(&Value::Null));
            Box::new(make_jetbrains_host(JetbrainsOptions {
                available,
                runner: Some(w.runner("curl")),
                pid_alive: Some(Arc::new(move |pid| {
                    alive.as_ref().is_none_or(|a| a.contains(&pid))
                })),
                now: Some(w.now()),
                settings: from_or_default::<JetbrainsSettings>(
                    opts.get("settings").unwrap_or(&Value::Null),
                ),
                git_root: Some(Arc::new(move |cwd: &str| roots.get(cwd).cloned().flatten())),
                state,
            }))
        }
        "window" => {
            let o = opts
                .get("opener")
                .cloned()
                .unwrap_or(json!({ "kind": "terminal-app" }));
            let custom = o["kind"] != "terminal-app";
            let prefix: Vec<String> = from_or_default(o.get("argv").unwrap_or(&Value::Null));
            let bin = prefix
                .first()
                .cloned()
                .unwrap_or_else(|| "osascript".into());
            let opener: Option<Arc<dyn WindowOpener>> = custom.then(|| {
                let opener: Arc<dyn WindowOpener> = Arc::new(CaseOpener {
                    available: o.get("available") == Some(&Value::Bool(true)),
                    prefix: prefix.clone(),
                });
                opener
            });
            let platforms = opts.get("platforms").map(|p| match p {
                Value::String(s) if s == "all" => Platforms::All,
                p => Platforms::Only(
                    from::<Vec<String>>(p)
                        .iter()
                        .map(|n| Platform::from_name(n))
                        .collect(),
                ),
            });
            Box::new(make_window_host(WindowOptions {
                runner: Some(w.runner(&bin)),
                opener,
                platforms,
                ..Default::default()
            }))
        }
        other => panic!("no host {other}"),
    }
}

/// A wait's deadline callback, counted in the world, when the case asks for one.
fn with_deadline(raw: &Value, wait: Option<&mut agent_seat::WaitRequest>, w: &W) {
    let counted = raw
        .get("wait")
        .and_then(|x| x.get("onDeadline"))
        .is_some_and(|d| d == &Value::Bool(true));
    if let (true, Some(wait)) = (counted, wait) {
        let world = w.clone();
        wait.on_deadline = Some(Arc::new(move || world.log().deadlines += 1));
    }
}

fn command_request(raw: &Value, w: &W) -> CommandRequest {
    let mut req: CommandRequest = from(raw);
    with_deadline(raw, req.wait.as_mut(), w);
    req
}

fn session_request(raw: &Value, w: &W) -> SessionRequest {
    let mut req: SessionRequest = from(raw);
    with_deadline(raw, req.wait.as_mut(), w);
    req
}

/// Runs one step of a host case: a part of the host, with its arguments.
fn step(host: &dyn Host, s: &Value, w: &W) -> Outcome {
    let args = s.get("args").cloned().unwrap_or(json!({}));
    let query = || from::<FindQuery>(&args);
    match text(&s["part"]) {
        "available" => Ok(host.available().into()),
        "session" => {
            let p = require_part::<part::Session>(host).map_err(missing)?;
            p.session(&session_request(&args, w))
                .map(|v| to_json(&v))
                .map_err(host_error)
        }
        "terminal" => {
            let p = require_part::<part::Terminal>(host).map_err(missing)?;
            p.terminal(&command_request(&args, w))
                .map(Value::from)
                .map_err(host_error)
        }
        "send" => {
            let p = require_part::<part::Send>(host).map_err(missing)?;
            Ok(to_json(&p.send(&from::<SendRequest>(&args))))
        }
        "list" => {
            let p = require_part::<part::List>(host).map_err(missing)?;
            Ok(to_json(&p.list()))
        }
        "openWorkspace" => {
            let p = require_part::<part::OpenWorkspace>(host).map_err(missing)?;
            let world = w.clone();
            p.open_workspace(text(&args["cwd"]), &mut |line| {
                world.log().notices.push(line.to_string());
            })
            .map(|v| to_json(&v))
            .map_err(host_error)
        }
        "find" => {
            let p = require_part::<part::Find>(host).map_err(missing)?;
            Ok(to_json(&p.find(&query())))
        }
        "focus" => {
            let p = require_part::<part::Focus>(host).map_err(missing)?;
            Ok(p.focus(&query()).into())
        }
        "focusResult" => {
            let p = require_part::<part::FocusResult>(host).map_err(missing)?;
            Ok(focus_json(p.focus_result(&query())))
        }
        "canFocus" => {
            let p = require_part::<part::CanFocus>(host).map_err(missing)?;
            Ok(focus_json(p.can_focus(&query())))
        }
        "tryFocus" => Ok(focus_json(try_focus(host, &query()))),
        "checkFocus" => Ok(focus_json(check_focus(host, &query()))),
        "capture" => {
            let p = require_part::<part::Capture>(host).map_err(missing)?;
            Ok(to_json(&p.capture(&query())))
        }
        "close" => {
            let p = require_part::<part::Close>(host).map_err(missing)?;
            Ok(p.close(&query()).into())
        }
        "interrupt" => {
            let p = require_part::<part::Interrupt>(host).map_err(missing)?;
            Ok(p.interrupt(&query()).into())
        }
        "progress" => {
            let p = require_part::<part::Progress>(host).map_err(missing)?;
            Ok(p.progress(&query(), &from(&args)).into())
        }
        "retitle" => {
            let p = require_part::<part::Retitle>(host).map_err(missing)?;
            Ok(p.retitle(&query(), text(&args["title"])).into())
        }
        other => panic!("no part {other}"),
    }
}

/// A focus result as the TypeScript `Result` writes it.
fn focus_json(r: agent_seat::FocusResult) -> Value {
    match r {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "error": to_json(&e) }),
    }
}

fn host_case(name: &str, input: &Value) -> Outcome {
    let (w, ex) = World::new(input);
    let host = build_host(name, ex.get("options").unwrap_or(&json!({})), &w);
    let mut steps = Vec::new();
    for s in ex
        .get("steps")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        steps.push(match step(host.as_ref(), s, &w) {
            Ok(v) => json!({ "value": v }),
            Err((kind, message)) => json!({ "error": { "kind": kind, "message": message } }),
        });
    }
    let mut out = Map::new();
    out.insert("steps".into(), Value::Array(steps));
    out.insert("calls".into(), w.calls());
    out.insert("files".into(), w.files());
    w.extras(&mut out);
    Ok(w.normalize(Value::Object(out)))
}

// ---------------------------------------------------------------- functions

/// Runs `{fn, args}` with `f`, with the case's files in a runtime directory.
fn fn_case(input: &Value, f: impl FnOnce(&str, &[Value], &W) -> Outcome) -> Outcome {
    let (w, ex) = World::new(input);
    let args = ex
        .get("args")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let value = f(text(&ex["fn"]), &args, &w).map_err(|e| w.normalize_failure(e))?;
    let mut extra = Map::new();
    if ex.get("files").is_some() || ex.get("showFiles") == Some(&Value::Bool(true)) {
        extra.insert("files".into(), w.files());
    }
    {
        let log = w.log();
        if !log.skips.is_empty() {
            extra.insert("skipped".into(), to_json(&log.skips));
        }
        if !log.sleeps.is_empty() {
            extra.insert("sleeps".into(), to_json(&log.sleeps));
        }
    }
    let out = if extra.is_empty() {
        value
    } else {
        let mut o = Map::new();
        o.insert("value".into(), value);
        o.extend(extra);
        Value::Object(o)
    };
    Ok(w.normalize(out))
}

fn env_of(v: &Value) -> Option<EnvOverrides> {
    (!v.is_null()).then(|| from(v))
}

fn harness_fn(name: &str, a: &[Value], _: &W) -> Outcome {
    match name {
        "harnessArgv" => {
            let binary: Binary = from(arg(a, 1));
            let flags: ClaudeLaunchFlags = from_or_default(arg(a, 3));
            let choice: ModelChoice = from_or_default(arg(a, 4));
            let injected: Vec<String> = from_or_default(arg(a, 5));
            harness_argv(
                text(arg(a, 0)),
                &binary,
                text(arg(a, 2)),
                &flags,
                &choice,
                &injected,
            )
            .map(|v| to_json(&v))
            .map_err(host_error)
        }
        "harnessOrNull" => Ok(to_json(&harness_or_null(opt_text(arg(a, 0))))),
        "validateHarness" => {
            let h = text(arg(a, 0));
            validate_harness(h)
                .map(|()| Value::from(h))
                .map_err(|e| ("invalid_harness".to_string(), e.to_string()))
        }
        "withEnv" => with_env(
            &from::<Vec<String>>(arg(a, 0)),
            env_of(arg(a, 1)).as_ref(),
            &platform(arg(a, 2)),
        )
        .map(|v| to_json(&v))
        .map_err(host_error),
        "envPrefixLine" => env_prefix_line(
            &from::<Vec<String>>(arg(a, 0)),
            env_of(arg(a, 1)).as_ref(),
            &platform(arg(a, 2)),
        )
        .map(Value::from)
        .map_err(host_error),
        "commandArgv" => command_argv(&from(arg(a, 0)), &platform(arg(a, 1)))
            .map(|v| to_json(&v))
            .map_err(host_error),
        "commandLine" => command_line(&from(arg(a, 0)), &platform(arg(a, 1)))
            .map(Value::from)
            .map_err(host_error),
        "sessionIdSlug" => {
            let chars = arg(a, 1)
                .as_u64()
                .map_or(8, |n| usize::try_from(n).expect("small"));
            Ok(session_id_slug(text(arg(a, 0)), chars).into())
        }
        other => panic!("no function {other}"),
    }
}

fn name_fn(name: &str, a: &[Value], _: &W) -> Outcome {
    let s = |i| text(arg(a, i));
    Ok(match name {
        "tmuxSessionName" => tmux::tmux_session_name(s(0)).into(),
        "tmuxIdSessionName" => tmux::tmux_id_session_name(s(0)).into(),
        "tmuxRunSessionName" => tmux::tmux_run_session_name(s(0), opt_text(arg(a, 1))).into(),
        "ottyTag" => otty::otty_tag(s(0), opt_text(arg(a, 1))).into(),
        "cmuxSessionMarker" => cmux::cmux_session_marker(s(0)).into(),
        "hcSpaceId" => herdr_app::hc_space_id(s(0)).into(),
        "hostRegistryDir" => path_text(&host_registry_dir(Path::new(s(0)), s(1))),
        other => panic!("no function {other}"),
    })
}

fn argv_fn(name: &str, a: &[Value], _: &W) -> Outcome {
    let s = |i| text(arg(a, i));
    let o = |i| opt_text(arg(a, i));
    let req = |i| from::<CommandRequest>(arg(a, i));
    let id = |i| arg(a, i).as_f64().expect("a pane id");
    let limit = |i| arg(a, i).as_i64();
    let ok = |v: Vec<String>| Ok(to_json(&v));
    let res = |r: Result<Vec<String>, HostError>| r.map(|v| to_json(&v)).map_err(host_error);
    match name {
        "tmuxCreateArgv" => res(tmux::tmux_create_argv(&req(0))),
        "tmuxPaneStatusArgv" => ok(tmux::tmux_pane_status_argv(s(0))),
        "tmuxLoadBufferArgv" => ok(tmux::tmux_load_buffer_argv(s(0))),
        "tmuxPasteBufferArgv" => ok(tmux::tmux_paste_buffer_argv(s(0))),
        "tmuxSendEnterArgv" => ok(tmux::tmux_send_enter_argv(s(0))),
        "tmuxHasSessionArgv" => ok(tmux::tmux_has_session_argv(s(0))),
        "tmuxPaneArgv" => ok(tmux::tmux_pane_argv(s(0))),
        "tmuxLivePaneArgv" => ok(tmux::tmux_live_pane_argv(s(0))),
        "tmuxAttachArgv" => ok(tmux::tmux_attach_argv(s(0))),
        "tmuxSwitchClientArgv" => ok(tmux::tmux_switch_client_argv(s(0))),
        "tmuxListSessionsArgv" => ok(tmux::tmux_list_sessions_argv()),
        "tmuxListAllArgv" => ok(tmux::tmux_list_all_argv()),
        "tmuxCapturePaneArgv" => ok(tmux::tmux_capture_pane_argv(s(0))),
        "tmuxKillSessionArgv" => ok(tmux::tmux_kill_session_argv(s(0))),
        "tmuxInterruptArgv" => ok(tmux::tmux_interrupt_argv(s(0))),
        "tmuxRenameWindowArgv" => ok(tmux::tmux_rename_window_argv(s(0), s(1))),
        "weztermSpawnArgv" => res(wezterm::wezterm_spawn_argv(
            &req(0),
            arg(a, 1) == &Value::Bool(true),
        )),
        "weztermListArgv" => ok(wezterm::wezterm_list_argv()),
        "weztermSendTextArgv" => ok(wezterm::wezterm_send_text_argv(
            id(0),
            arg(a, 1) == &Value::Bool(true),
            o(2),
        )),
        "weztermActivateArgv" => ok(wezterm::wezterm_activate_argv(id(0))),
        "weztermGetTextArgv" => ok(wezterm::wezterm_get_text_argv(id(0))),
        "weztermKillPaneArgv" => ok(wezterm::wezterm_kill_pane_argv(id(0))),
        "cmuxCreateArgv" => res(cmux::cmux_create_argv(&req(0))),
        "cmuxSessionsArgv" => ok(cmux::cmux_sessions_argv(s(0))),
        "cmuxWorkspaceListArgv" => ok(cmux::cmux_workspace_list_argv()),
        "cmuxSendArgv" => ok(cmux::cmux_send_argv(s(0), s(1))),
        "cmuxSendEnterArgv" => ok(cmux::cmux_send_enter_argv(s(0))),
        "cmuxFocusArgv" => ok(cmux::cmux_focus_argv(s(0))),
        "cmuxSetProgressArgv" => ok(cmux::cmux_set_progress_argv(
            s(0),
            arg(a, 1).as_f64().expect("a fraction"),
            arg(a, 2).as_str(),
        )),
        "cmuxCloseArgv" => ok(cmux::cmux_close_argv(s(0))),
        "cmuxReadScreenArgv" => ok(cmux::cmux_read_screen_argv(s(0))),
        "ottyCreateArgv" => res(otty::otty_create_argv(&req(0))),
        "ottyListArgv" => ok(otty::otty_list_argv()),
        "ottySendArgv" => ok(otty::otty_send_argv(s(0), s(1))),
        "ottyFocusArgv" => ok(otty::otty_focus_argv(s(0))),
        "ottyCaptureArgv" => ok(otty::otty_capture_argv(s(0))),
        "ottyCloseArgv" => ok(otty::otty_close_argv(s(0))),
        "herdrWorkspaceCreateArgv" => ok(herdr::herdr_workspace_create_argv(&req(0), o(1))),
        "herdrPaneRunArgv" => {
            let words: Option<Vec<String>> = arg(a, 1).is_array().then(|| from(arg(a, 1)));
            let command = match &words {
                Some(w) => PaneCommand::Argv(w),
                None => PaneCommand::Line(s(1)),
            };
            res(herdr::herdr_pane_run_argv(s(0), command, o(2)))
        }
        "herdrPaneListArgv" => ok(herdr::herdr_pane_list_argv(o(0))),
        "herdrAgentPromptArgv" => ok(herdr::herdr_agent_prompt_argv(s(0), s(1), o(2))),
        "herdrWorkspaceFocusArgv" => ok(herdr::herdr_workspace_focus_argv(s(0), o(1))),
        "herdrTabFocusArgv" => ok(herdr::herdr_tab_focus_argv(s(0), o(1))),
        "herdrPaneCloseArgv" => ok(herdr::herdr_pane_close_argv(s(0), o(1))),
        "herdrPaneReadArgv" => ok(herdr::herdr_pane_read_argv(s(0), o(1))),
        "hcRunArgv" => res(herdr_app::hc_run_argv(&req(0), o(1))),
        "hcConnectArgv" => ok(herdr_app::hc_connect_argv()),
        "hcListRequest" => Ok(herdr_app::hc_list_request().into()),
        "hcSendArgv" => ok(herdr_app::hc_send_argv(s(0), s(1))),
        "hcReadArgv" => ok(herdr_app::hc_read_argv(s(0))),
        "hcKillArgv" => ok(herdr_app::hc_kill_argv(s(0))),
        "hcRmArgv" => ok(herdr_app::hc_rm_argv(s(0))),
        "hcInterruptArgv" => ok(herdr_app::hc_interrupt_argv(s(0))),
        "herdrAppLsArgv" => ok(herdr_app::herdr_app_ls_argv()),
        "herdrAppDoArgv" => {
            let pairs: Vec<(String, Value)> = from(arg(a, 1));
            ok(herdr_app::herdr_app_do_argv(
                s(0),
                pairs.iter().map(|(k, v)| (k.as_str(), v.clone())),
            ))
        }
        "orcaCreateArgv" => res(orca::orca_create_argv(&req(0))),
        "orcaSendArgv" => ok(orca::orca_send_argv(
            s(0),
            s(1),
            arg(a, 2).as_u64().and_then(|w| u32::try_from(w).ok()),
        )),
        "orcaSwitchArgv" => ok(orca::orca_switch_argv(s(0))),
        "orcaCloseArgv" => ok(orca::orca_close_argv(
            s(0),
            arg(a, 1).as_bool() == Some(true),
        )),
        "orcaInterruptArgv" => ok(orca::orca_interrupt_argv(s(0))),
        "orcaRenameArgv" => ok(orca::orca_rename_argv(s(0), s(1))),
        "orcaFindArgv" => ok(orca::orca_find_argv(&from(arg(a, 0)), limit(1))),
        "orcaListArgv" => ok(orca::orca_list_argv(limit(0))),
        "terminalAppArgv" => ok(window::terminal_app_argv(s(0), arg(a, 1).as_bool())),
        "windowWaitCommand" => Ok(window_wait_command(s(0), Path::new(s(1))).into()),
        "windowShellCommand" => window::window_shell_command(&req(0))
            .map(Value::from)
            .map_err(host_error),
        "curlRequest" => {
            let ide: JetbrainsEndpoint = from(arg(a, 0));
            let body = arg(a, 2);
            Ok(to_json(&jetbrains::curl_request(
                &ide,
                s(1),
                (!body.is_null()).then_some(body),
                arg(a, 3).as_f64(),
            )))
        }
        other => panic!("no function {other}"),
    }
}

fn parse_fn(name: &str, a: &[Value], _: &W) -> Outcome {
    let s = |i| text(arg(a, i));
    let p = |i| platform(arg(a, i));
    Ok(match name {
        "parseTmuxSessions" => to_json(&tmux::parse_tmux_sessions(s(0))),
        "parseSpawnedPane" => to_json(&wezterm::parse_spawned_pane(s(0))),
        "normalizePath" => wezterm::normalize_path(s(0), &p(1)).into(),
        "weztermCwdPath" => to_json(&wezterm::wezterm_cwd_path(s(0), &p(1), s(2))),
        "parseWeztermRows" => to_json(&wezterm::parse_wezterm_rows(s(0), &p(1), s(2))),
        "parseWeztermList" => to_json(&wezterm::parse_wezterm_list(s(0), s(1), &p(2), s(3))),
        "cmuxTextIsUnsafe" => cmux::cmux_text_is_unsafe(s(0)).into(),
        "parseCmuxSessions" => to_json(&cmux::parse_cmux_sessions(s(0), s(1))),
        "parseCmuxWorkspaces" => to_json(&cmux::parse_cmux_workspaces(s(0), s(1))),
        "parseOttyPanes" => {
            let o = arg(a, 2);
            let flag = |k: &str| o.get(k) == Some(&Value::Bool(true));
            let pick = OttyPick {
                tagged_only: flag("taggedOnly"),
                agent_only: flag("agentOnly"),
                session_id: o
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                id_only: flag("idOnly"),
            };
            to_json(&otty::parse_otty_panes(s(0), s(1), &pick))
        }
        "parseHerdrPanes" => to_json(&herdr::parse_herdr_panes(s(0))),
        "parseHerdrRootPane" => to_json(&herdr::parse_herdr_root_pane(s(0))),
        "herdrPanesAt" => to_json(&herdr::herdr_panes_at(
            &from::<Vec<HerdrPane>>(arg(a, 0)),
            s(1),
        )),
        "herdrErrorCode" => to_json(&herdr::herdr_error_code(s(0), s(1))),
        "herdrPromptReceipt" => to_json(&herdr::herdr_prompt_receipt(&result_from(arg(a, 0)))),
        "parseHcRunAddress" => to_json(&herdr_app::parse_hc_run_address(s(0))),
        "parseHcTerminals" => to_json(&herdr_app::parse_hc_terminals(s(0))),
        "hcSendReceipt" => to_json(&herdr_app::hc_send_receipt(&result_from(arg(a, 0)))),
        "parseHerdrAppSpaces" => to_json(&herdr_app::parse_herdr_app_spaces(s(0))),
        "parseOrcaCreatedHandle" => to_json(&orca::parse_orca_created_handle(s(0))),
        "parseOrcaSendResponse" => to_json(&orca::parse_orca_send_response(s(0))),
        "isOrcaHandleStale" => orca::is_orca_handle_stale(s(0)).into(),
        "parseOrcaFindResponse" => to_json(&orca::parse_orca_find_response(s(0), s(1))),
        "parseOrcaTerminalList" => to_json(&orca::parse_orca_terminal_list(s(0))),
        "parseOrcaTruncatedTotal" => to_json(&orca::parse_orca_truncated_total(s(0))),
        "parseReply" => match parse_reply(s(0)) {
            VscodeReply::Ok(result) => json!({ "ok": true, "result": result }),
            VscodeReply::Err(error) => json!({ "ok": false, "error": error }),
        },
        "parseRegistryEntry" => to_json(&parse_registry_entry(arg(a, 0))),
        other => panic!("no function {other}"),
    })
}

fn sorted_paths(paths: Vec<PathBuf>) -> Value {
    let mut out: Vec<String> = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    out.sort();
    to_json(&out)
}

fn codex_fn(name: &str, a: &[Value], w: &W) -> Outcome {
    let s = |i| text(arg(a, i));
    let int = |i| arg(a, i).as_i64().expect("an integer");
    let utc = TimeZone::UTC;
    Ok(match name {
        "codexSessionsDir" => path_text(&codex_sessions_dir(opt_text(arg(a, 0)).map(Path::new))),
        "parseRolloutMeta" => to_json(&parse_rollout_meta(s(0))),
        "rolloutNameTimeMs" => to_json(&rollout_name_time_ms_in(Path::new(s(0)), &utc)),
        "rolloutCreatedMs" => rollout_created_ms_in(
            Path::new(s(0)),
            arg(a, 1).as_f64().expect("a number"),
            arg(a, 2).as_f64().expect("a number"),
            &utc,
        )
        .into(),
        "newestRolloutSessionIdSince" => to_json(&newest_rollout_session_id_since(
            &from::<Vec<RolloutCandidate>>(arg(a, 0)),
            int(1),
            s(2),
        )),
        "rolloutDayDirs" => {
            let dirs = rollout_day_dirs_in(Path::new(s(0)), int(1), int(2), &utc);
            to_json(
                &dirs
                    .iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect::<Vec<_>>(),
            )
        }
        "walkRolloutFiles" => sorted_paths(walk_rollout_files(Path::new(s(0)))),
        "findCodexSessionId" => {
            let o = arg(a, 2);
            let wait = SessionIdWait {
                wait_ms: Some(o.get("waitMs").and_then(Value::as_u64).unwrap_or(0)),
                poll_ms: o.get("pollMs").and_then(Value::as_u64),
                sleep: Some(w.sleep()),
                now: Some(w.now()),
                codex_home: o
                    .get("codexHome")
                    .and_then(Value::as_str)
                    .map(PathBuf::from),
            };
            let files: Option<Vec<PathBuf>> = o.get("files").map(from);
            let list = files.map(|f| move || f.clone());
            to_json(&find_codex_session_id_in(
                int(0),
                s(1),
                &wait,
                list.as_ref().map(|l| l as &dyn Fn() -> Vec<PathBuf>),
                &utc,
            ))
        }
        other => panic!("no function {other}"),
    })
}

/// The registry trust options of a case: `uid` when it names one (null skips
/// the check), skips reported to the world.
fn trust(o: &Value, w: &W) -> RegistryTrustOptions {
    let world = w.clone();
    RegistryTrustOptions {
        uid: o.get("uid").map(|u| {
            u.as_u64()
                .map(|n| u32::try_from(n).expect("a uid in range"))
        }),
        on_skip: Some(Arc::new(move |reason: &str| {
            world.log().skips.push(reason.to_string());
        })),
    }
}

fn alive_of(o: &Value) -> impl Fn(i64) -> bool + use<> {
    let alive: Option<Vec<i64>> = o.get("alive").map(from);
    move |pid| alive.as_ref().is_none_or(|a| a.contains(&pid))
}

/// A candidate of `deepestContaining`, as the case writes it.
struct Candidate {
    folders: Vec<String>,
    started_at: String,
    raw: Value,
}

fn registry_fn(name: &str, a: &[Value], w: &W) -> Outcome {
    let s = |i| text(arg(a, i));
    Ok(match name {
        "readHostRegistry" => {
            let o = arg(a, 1);
            let entries = read_host_registry(
                Path::new(s(0)),
                |raw| {
                    raw.get("pid")
                        .filter(|p| p.is_number())
                        .map(|_| raw.clone())
                },
                |raw| raw["pid"].as_f64().map_or(0, |p| p as i64),
                alive_of(o),
                &trust(o, w),
            );
            Value::Array(entries)
        }
        "deepestContaining" => {
            let raw: Vec<Value> = from(arg(a, 1));
            let candidates: Vec<Candidate> = raw
                .into_iter()
                .map(|c| Candidate {
                    folders: from(&c["folders"]),
                    started_at: text(&c["startedAt"]).to_string(),
                    raw: c,
                })
                .collect();
            deepest_containing(s(0), &candidates, |c| &c.folders, |c| &c.started_at)
                .map_or(Value::Null, |c| c.raw.clone())
        }
        "liveWindows" => {
            let o = arg(a, 1);
            let alive = alive_of(o);
            to_json(&live_windows(Path::new(s(0)), Some(&alive), &trust(o, w)))
        }
        "windowForCwd" => {
            let windows: Vec<VscodeWindow> = from(arg(a, 0));
            to_json(&window_for_cwd(&windows, s(1)))
        }
        other => panic!("no function {other}"),
    })
}

fn pane_fn(name: &str, a: &[Value], _: &W) -> Outcome {
    let dir = Path::new(text(arg(a, 0)));
    let s = |i| text(arg(a, i));
    Ok(match name {
        "recallSessionPane" => to_json(&recall_session_pane(dir, s(1))),
        "rememberedSessionPanes" => to_json(&remembered_session_panes(dir)),
        "rememberSessionPane" => {
            remember_session_pane(dir, s(1), s(2), s(3));
            Value::Null
        }
        "boundPane" => to_json(&bound_pane(dir, opt_text(arg(a, 1)))),
        "sessionOfPane" => {
            let cwd = s(2);
            to_json(&session_of_pane(
                &remembered_session_panes(dir),
                s(1),
                |r| r.cwd == cwd,
            ))
        }
        other => panic!("no function {other}"),
    })
}

fn socket_fn(name: &str, a: &[Value], _: &W) -> Outcome {
    let env: BTreeMap<String, String> = from(arg(a, 1));
    Ok(match name {
        "hcSocketCandidates" => to_json(&hc_socket_candidates(opt_text(arg(a, 0)), &env).map(
            |paths| {
                paths
                    .iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
            },
        )),
        "hcCoreState" => to_json(&hc_core_state(
            opt_text(arg(a, 0)),
            &env,
            &platform(arg(a, 2)),
        )),
        other => panic!("no function {other}"),
    })
}

// ---------------------------------------------------------------- the other sections

fn constants(input: &Value) -> Outcome {
    Ok(match text(&input["name"]) {
        "HOST_NAMES" => to_json(&HOST_NAMES.map(HostName::as_str)),
        "SESSION_ID_ENV" => SESSION_ID_ENV.into(),
        "WAIT_TIMEOUT_EXIT" => WAIT_TIMEOUT_EXIT.into(),
        "HC_SESSION_LABEL" => HC_SESSION_LABEL.into(),
        "JETBRAINS_PROTOCOL" => JETBRAINS_PROTOCOL.into(),
        "ORCA_BUNDLED_CLI" => orca::ORCA_BUNDLED_CLI.into(),
        "TERMINAL_APP_PATH" => TERMINAL_APP_PATH.into(),
        "TMUX_SESSION_ID_OPTION" => tmux::TMUX_SESSION_ID_OPTION.into(),
        "ROLLOUT_CREATED_MARGIN_MS" => ROLLOUT_CREATED_MARGIN_MS.into(),
        "SESSION_ID_WAIT_MS" => SESSION_ID_WAIT_MS.into(),
        "PING_TIMEOUT_MS" => PING_TIMEOUT_MS.into(),
        other => panic!("no constant {other}"),
    })
}

/// Node's platform names, for a host's per-platform hints.
const NODE_PLATFORMS: [&str; 11] = [
    "aix", "android", "cygwin", "darwin", "freebsd", "haiku", "linux", "netbsd", "openbsd",
    "sunos", "win32",
];

/// A built-in host's name, platforms, ack, hint and parts; or a part asked of it.
fn contract(input: &Value) -> Outcome {
    let registry = host_registry(HostRegistryOptions::new(std::env::temp_dir()));
    let name: HostName = from(&input["host"]);
    let host = registry.get(name);
    if let Some(p) = input.get("part") {
        let part: HostPart = from(p);
        return if has_part(host, part) {
            Ok(true.into())
        } else {
            Err(missing(HostPartMissing { host: name, part }))
        };
    }
    if let Some(p) = input.get("platform") {
        return Ok(supports_platform(host, &platform(p)).into());
    }
    let platforms = match host.platforms() {
        Platforms::All => Value::from("all"),
        Platforms::Only(list) => to_json(&list.iter().map(Platform::as_str).collect::<Vec<_>>()),
    };
    let hints: Map<String, Value> = NODE_PLATFORMS
        .iter()
        .filter_map(|p| {
            host.platform_hint(&Platform::from_name(p))
                .map(|h| ((*p).to_string(), h.into()))
        })
        .collect();
    let parts: Vec<&str> = HOST_PARTS
        .iter()
        .filter(|p| has_part(host, **p))
        .map(|p| p.as_str())
        .collect();
    Ok(json!({
        "name": name.as_str(),
        "platforms": platforms,
        "acksSend": host.acks_send(),
        "canWait": host_can_wait(name),
        "platformHint": hints,
        "paneEnv": host.pane_env(),
        "parts": parts,
    }))
}

/// `wrapper_session` with a recording terminal, and codex files under the runtime directory.
fn wrapper(input: &Value) -> Outcome {
    let (w, ex) = World::new(input);
    let exit_code = ex
        .get("exitCode")
        .and_then(Value::as_i64)
        .map_or(0, |c| i32::try_from(c).expect("an exit code"));
    let fail = ex.get("terminalError").and_then(Value::as_str);
    let mut seen = Vec::new();
    let wait = SessionIdWait {
        wait_ms: ex.get("waitMs").and_then(Value::as_u64),
        poll_ms: None,
        sleep: Some(w.sleep()),
        now: Some(w.now()),
        codex_home: Some(w.runtime.join("codex")),
    };
    let req: SessionRequest = from(&ex["req"]);
    let result = agent_seat::wrapper_session(
        &mut |r| {
            seen.push(to_json(r));
            match fail {
                Some(m) => Err(HostError::new(agent_seat::HostErrorKind::LaunchFailed, m)),
                None => Ok(exit_code),
            }
        },
        &req,
        &wait,
        ex.get("hostWaited") == Some(&Value::Bool(true)),
    )
    .map_err(host_error)?;
    let mut out = Map::new();
    out.insert("result".into(), to_json(&result));
    out.insert("terminal".into(), Value::Array(seen));
    let sleeps = w.log().sleeps.clone();
    if !sleeps.is_empty() {
        out.insert("sleeps".into(), to_json(&sleeps));
    }
    Ok(w.normalize(Value::Object(out)))
}

fn native_send(input: &Value) -> Outcome {
    let (w, ex) = World::new(input);
    let result = harness_native_send(
        text(&ex["harness"]),
        text(&ex["sessionId"]),
        text(&ex["text"]),
        Some(w.runner("codex")),
    );
    Ok(w.normalize(json!({ "result": result, "calls": w.calls() })))
}

/// `ensure_workspace` on a built-in host driven as in a host case.
fn open_workspace(input: &Value) -> Outcome {
    let (w, ex) = World::new(input);
    let host = build_host(
        text(&ex["host"]),
        ex.get("options").unwrap_or(&json!({})),
        &w,
    );
    let mut notices = Vec::new();
    let error = match ensure_workspace(
        host.as_ref(),
        text(&ex["cwd"]),
        ex.get("enabled") == Some(&Value::Bool(true)),
        &mut |line| notices.push(line.to_string()),
    ) {
        Ok(()) => Value::Null,
        Err(e) => json!({ "kind": e.kind.as_str(), "message": e.message }),
    };
    Ok(w.normalize(json!({ "error": error, "calls": w.calls(), "notices": notices })))
}

/// `resolve_orca_handle` over a scripted `orca terminal list`.
fn orca_handle(input: &Value) -> Outcome {
    let (w, ex) = World::new(input);
    let runner = w.runner("orca");
    let handle = resolve_orca_handle(
        runner.as_ref(),
        text(&ex["cwd"]),
        ex.get("bound").and_then(Value::as_str),
        ex.get("harness").and_then(Value::as_str),
    );
    Ok(w.normalize(json!({ "handle": handle, "calls": w.calls() })))
}

/// A case's file reads: `path` to text.
fn read_of(v: Option<&Value>) -> ReadPath {
    let map: BTreeMap<String, String> = from_or_default(v.unwrap_or(&Value::Null));
    Arc::new(move |p: &str| map.get(p).cloned())
}

/// `list_harness_processes` over a scripted `ps` and `lsof`, the case's
/// `texts` and `links` as the files it reads, and `hosts` built as a host case
/// builds them, on the same script.
fn harness_processes(input: &Value) -> Outcome {
    let (w, ex) = World::new(input);
    let hosts: Vec<Box<dyn Host>> = ex
        .get("hosts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|h| build_host(text(&h["name"]), h.get("options").unwrap_or(&json!({})), &w))
        .collect();
    let refs: Vec<&dyn Host> = hosts.iter().map(|h| &**h).collect();
    let listing = list_harness_processes(
        &refs,
        &ListHarnessProcessesOptions {
            env_keys: ex.get("envKeys").map(from_or_default),
            timeout_ms: None,
            platform: Some(Platform::from_name(
                ex.get("platform")
                    .and_then(Value::as_str)
                    .unwrap_or("darwin"),
            )),
            ps: Some(w.runner("ps")),
            lsof: Some(w.runner("lsof")),
            read_text: Some(read_of(ex.get("texts"))),
            read_link: Some(read_of(ex.get("links"))),
            home: Some(
                ex.get("home")
                    .and_then(Value::as_str)
                    .unwrap_or("/home/me")
                    .to_string(),
            ),
            env: Some(from_or_default(ex.get("env").unwrap_or(&Value::Null))),
        },
    );
    Ok(w.normalize(json!({ "listing": to_json(&listing), "calls": w.calls() })))
}

const HOST_SECTIONS: [(&str, &str); 11] = [
    ("host_terminal", "terminal"),
    ("host_tmux", "tmux"),
    ("host_wezterm", "wezterm"),
    ("host_cmux", "cmux"),
    ("host_otty", "otty"),
    ("host_herdr", "herdr"),
    ("host_herdr_app", "herdr-app"),
    ("host_orca", "orca"),
    ("host_vscode", "vscode"),
    ("host_jetbrains", "jetbrains"),
    ("host_window", "window"),
];

/// Runs one case of a section.
fn run(section: &str, input: &Value) -> Outcome {
    if let Some((_, host)) = HOST_SECTIONS.iter().find(|(s, _)| *s == section) {
        return host_case(host, input);
    }
    match section {
        "constants" => constants(input),
        "contract" => contract(input),
        "harness" => fn_case(input, harness_fn),
        "names" => fn_case(input, name_fn),
        "argv" => fn_case(input, argv_fn),
        "parse" => fn_case(input, parse_fn),
        "codex" => fn_case(input, codex_fn),
        "registry" => fn_case(input, registry_fn),
        "session_panes" => fn_case(input, pane_fn),
        "hc_socket" => fn_case(input, socket_fn),
        "wrapper_session" => wrapper(input),
        "native_send" => native_send(input),
        "open_workspace" => open_workspace(input),
        "resolve_orca_handle" => orca_handle(input),
        "list_harness_processes" => harness_processes(input),
        other => panic!("no runner for section {other}"),
    }
}

const SECTIONS: &[&str] = &[
    "argv",
    "codex",
    "constants",
    "contract",
    "harness",
    "hc_socket",
    "host_cmux",
    "host_herdr",
    "host_herdr_app",
    "host_jetbrains",
    "host_orca",
    "host_otty",
    "host_terminal",
    "host_tmux",
    "host_vscode",
    "host_wezterm",
    "host_window",
    "list_harness_processes",
    "names",
    "native_send",
    "open_workspace",
    "parse",
    "registry",
    "resolve_orca_handle",
    "session_panes",
    "wrapper_session",
];

/// JSON equality with numbers compared by value.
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

/// The first place two values differ, as a path, for the failure report.
fn first_difference(a: &Value, b: &Value, path: &str) -> String {
    match (a, b) {
        (Value::Array(x), Value::Array(y)) if x.len() == y.len() => {
            for (i, (x, y)) in x.iter().zip(y).enumerate() {
                if !same(x, y) {
                    return first_difference(x, y, &format!("{path}[{i}]"));
                }
            }
            String::new()
        }
        (Value::Object(x), Value::Object(y)) => {
            for (k, v) in x {
                match y.get(k) {
                    None => return format!("{path}.{k}: only in rust: {v}"),
                    Some(w) if !same(v, w) => {
                        return first_difference(v, w, &format!("{path}.{k}"));
                    }
                    _ => {}
                }
            }
            for (k, w) in y {
                if !x.contains_key(k) {
                    return format!("{path}.{k}: only in expect: {w}");
                }
            }
            String::new()
        }
        _ => format!("{path}: rust {a} vs expect {b}"),
    }
}

#[test]
fn conformance_suite() {
    let mut files: Vec<PathBuf> = fs::read_dir(suite_dir())
        .expect("the suite directory")
        .map(|e| e.expect("an entry").path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    let names: Vec<String> = files
        .iter()
        .map(|p| {
            p.file_stem()
                .expect("a stem")
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(
        names, SECTIONS,
        "the suite's sections are the ones this test runs"
    );

    let platform = if cfg!(windows) { "windows" } else { "unix" };
    let mut failures = Vec::new();
    let mut ran = 0;
    for (path, name) in files.iter().zip(&names) {
        let suite: SuiteFile =
            serde_json::from_str(&fs::read_to_string(path).expect("readable")).expect("a suite");
        assert_eq!(
            (suite.family.as_str(), suite.reference.as_str()),
            ("agent-seat", "ts")
        );
        assert_eq!(
            suite.sections.keys().collect::<Vec<_>>(),
            [name],
            "{name}.json holds one section, named {name}"
        );
        for case in &suite.sections[name].cases {
            assert!(
                case.expect.is_some() != case.error.is_some(),
                "{name}: {}: an expect or an error",
                case.name
            );
            if case.skip.as_ref().is_some_and(|s| s.contains_key("rust"))
                || case
                    .platforms
                    .as_ref()
                    .is_some_and(|p| !p.iter().any(|p| p == platform))
            {
                continue;
            }
            ran += 1;
            let got = run(name, &case.input);
            let ok = match (&got, &case.expect, &case.error) {
                (Ok(got), Some(want), _) => same(got, want),
                (Err((kind, message)), _, Some(want)) => {
                    *kind == want.kind && want.message.as_ref().is_none_or(|m| m == message)
                }
                _ => false,
            };
            if !ok {
                let detail = match (&got, &case.expect) {
                    (Ok(g), Some(w)) => first_difference(g, w, ""),
                    _ => format!(
                        "rust {got:?} vs expect {:?} / {:?}",
                        case.expect.as_ref().map(ToString::to_string),
                        case.error.as_ref().map(|e| (&e.kind, &e.message))
                    ),
                };
                failures.push(format!("{name}: {}: {detail}", case.name));
            }
        }
    }
    assert!(ran > 0, "the suite ran no case");
    if !failures.is_empty() {
        panic!(
            "{} of {ran} cases failed:\n{}",
            failures.len(),
            failures
                .iter()
                .map(|s| s.chars().take(700).collect::<String>())
                .collect::<Vec<_>>()
                .join("\n")
        );
    }
}
