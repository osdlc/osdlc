//! JetBrains IDEs: a terminal tab in the IDE window that has the project
//! open, driven through a companion plugin.
//!
//! The plugin serves `/api/sdlc/...` on the IDE's built-in web server and
//! registers each running IDE at `<runtime dir>/hosts/jetbrains/<pid>.json`
//! with its port and a per-IDE bearer token. This host reads those files
//! (skipping, on POSIX, any another user owns or can write), picks the IDE
//! whose open project contains the cwd, and calls it over loopback HTTP
//! through `curl` on the command seam. When no IDE has a project containing
//! the cwd, the optional `open_workspace` part asks an IDE to open the git
//! root of the cwd as a project; the other parts never open one themselves.
//!
//! Wire format (JSON; every call carries `Authorization: Bearer <token>`):
//! - `GET  /api/sdlc/ping`           -> `{protocol, pid, product, projects[]}`
//! - `POST /api/sdlc/project/open`   `{path}` -> `{ok, project}` or `{ok: false, error}`
//! - `POST /api/sdlc/terminal/open`  `{cwd, title, argv}` -> `{ok}`
//! - `POST /api/sdlc/terminal/send`  `{cwd, text}` -> `{accepted}`
//! - `POST /api/sdlc/terminal/list`  `{cwd}` -> `{terminals: [{id, title, cwd, alive}]}`
//! - `POST /api/sdlc/terminal/focus` `{cwd}` -> `{ok}`
//!
//! Errors are `{ok: false, error}` with an HTTP status; 504 means the IDE
//! began the work but did not finish, so a `send` answered 504 is accepted
//! and uncertain. An IDE speaking another protocol, or whose ping answers
//! with another pid (a stale registry file), is skipped with a stated
//! reason.
//!
//! Needs the companion JetBrains plugin, which is not published yet.

use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::codex::Clock;
use crate::contract::*;
use crate::harness::{command_argv, session_via_terminal};
use crate::hosts::registry::{
    HostStateOptions, RegistryTrustOptions, deepest_containing, read_host_registry, registry_dir_of,
};
use crate::hosts::{Probe, Runner, cut_short, opts, resolve_runner, run, stdout};
use crate::util::{
    as_integer, home_dir, is_within, js_len, js_num_str, js_string, js_to_number, now_ms,
    parse_json, pid_alive, real_resolve, tmpdir, which,
};

/// What one registry file holds: how to reach one running IDE.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JetbrainsEndpoint {
    /// The IDE's process id.
    pub pid: i64,
    /// Its built-in web server's port.
    pub port: u16,
    /// The per-IDE bearer token.
    pub token: String,
    /// The wire protocol the plugin speaks; `None` in files written before
    /// it existed.
    pub protocol: Option<f64>,
    /// ISO start time of the IDE process; empty when not recorded.
    pub started_at: String,
}

/// The wire protocol this host speaks.
pub const JETBRAINS_PROTOCOL: i64 = 2;

/// The JetBrains host's settings.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct JetbrainsSettings {
    /// Which IDE opens a workspace when several run: matched
    /// case-insensitively and exactly against the product name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ide: Option<String>,
}

/// How long the plugin may take to open a project (s).
const OPEN_PROJECT_TIMEOUT_SEC: f64 = 70.0;

/// A ping's time limit (s).
const PING_TIMEOUT_SEC: f64 = 1.5;

/// A call's default time limit (s).
const CALL_TIMEOUT_SEC: f64 = 10.0;

/// How long the host reuses the list of answering IDEs.
const IDES_TTL_MS: i64 = 5_000;

/// Validates one parsed registry file; `None` when it is not a usable
/// endpoint.
pub fn parse_registry_entry(parsed: &Value) -> Option<JetbrainsEndpoint> {
    let obj = parsed.as_object()?;
    let pid = as_integer(obj.get("pid"))?;
    let port = as_integer(obj.get("port"))?;
    if !(1..=65535).contains(&port) {
        return None;
    }
    let token = obj.get("token")?.as_str().filter(|t| !t.is_empty())?;
    Some(JetbrainsEndpoint {
        pid,
        port: u16::try_from(port).ok()?,
        token: token.to_string(),
        protocol: obj.get("protocol").and_then(Value::as_f64),
        started_at: obj
            .get("startedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    })
}

/// curl's `--config` quoting.
fn curl_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The argv and stdin of one `curl` call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CurlRequest {
    /// The argv after `curl`.
    pub argv: Vec<String>,
    /// The config curl reads on stdin.
    pub input: String,
}

/// `curl` argv and stdin for one call. Token and body go in a config read
/// from stdin, so neither shows in the process list.
pub fn curl_request(
    ide: &JetbrainsEndpoint,
    path: &str,
    body: Option<&Value>,
    timeout_sec: Option<f64>,
) -> CurlRequest {
    let mut lines = vec![
        format!(
            "url = {}",
            curl_quote(&format!("http://127.0.0.1:{}{path}", ide.port))
        ),
        format!(
            "header = {}",
            curl_quote(&format!("Authorization: Bearer {}", ide.token))
        ),
    ];
    if let Some(b) = body {
        lines.push(format!(
            "header = {}",
            curl_quote("Content-Type: application/json")
        ));
        lines.push(format!("data-binary = {}", curl_quote(&b.to_string())));
    }
    CurlRequest {
        // `-q` skips `~/.curlrc`; `--noproxy '*'` keeps the token off any
        // proxy; `-w` appends the status after the body.
        argv: vec![
            "-q".into(),
            "--noproxy".into(),
            "*".into(),
            "-sS".into(),
            "-m".into(),
            js_num_str(timeout_sec.unwrap_or(CALL_TIMEOUT_SEC)),
            "-w".into(),
            "\n%{http_code}".into(),
            "-K".into(),
            "-".into(),
        ],
        input: lines.join("\n") + "\n",
    }
}

/// A parsed HTTP reply.
struct HttpReply {
    status: f64,
    body: Option<Value>,
}

/// One reachable IDE and the project roots it has open.
#[derive(Debug, Clone)]
struct Ide {
    endpoint: JetbrainsEndpoint,
    product: String,
    projects: Vec<String>,
}

#[derive(Clone)]
struct IdesCache {
    at: i64,
    ides: Vec<Ide>,
    problems: Vec<String>,
}

/// A pid check.
pub type PidAlive = Arc<dyn Fn(i64) -> bool + Send + Sync>;

/// A git top-level lookup.
pub type GitRoot = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// What [`make_jetbrains_host`] takes.
#[derive(Clone, Default)]
pub struct JetbrainsOptions {
    /// Replaces the availability check.
    pub available: Option<Probe>,
    /// Runs `curl`.
    pub runner: Option<Runner>,
    /// Replaces the pid check.
    pub pid_alive: Option<PidAlive>,
    /// The clock, in ms, for the answering-IDE cache.
    pub now: Option<Clock>,
    /// The host's settings; none means any IDE.
    pub settings: JetbrainsSettings,
    /// The git top-level of a cwd, or `None` outside a repository.
    pub git_root: Option<GitRoot>,
    /// Where the plugin registers its IDEs.
    pub state: HostStateOptions,
}

/// The JetBrains host; see the module doc.
pub struct JetbrainsHost {
    opts: JetbrainsOptions,
    cache: Mutex<Option<IdesCache>>,
}

/// The JetBrains host: opens terminal tabs in a running JetBrains IDE
/// through the companion plugin, reached over loopback HTTP with `curl` on
/// `PATH`. macOS only; available when an IDE with the plugin is running.
pub fn make_jetbrains_host(opts: JetbrainsOptions) -> JetbrainsHost {
    JetbrainsHost {
        opts,
        cache: Mutex::new(None),
    }
}

/// curl's exit statuses that do not say the request never went out: part of
/// a reply (18), its time limit passed (28), no reply (52), and a connection
/// lost while receiving (56).
const CURL_NO_WHOLE_REPLY: [i32; 4] = [18, 28, 52, 56];

/// Why a call has no reply to read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NoReply {
    /// No whole reply came: the IDE may have the request.
    Unknown,
    /// curl did not run, could not connect, or printed what is no reply.
    Failed,
}

/// An IDE found for a cwd.
struct Resolved {
    ide: Option<Ide>,
    root: Option<String>,
    ides: Vec<Ide>,
    problems: Vec<String>,
}

fn no_ide(cwd: &str, problems: &[String], why: &str) -> HostError {
    let skipped = if problems.is_empty() {
        String::new()
    } else {
        format!(" Skipped: {}.", problems.join("; "))
    };
    HostError::new(
        HostErrorKind::NoWorkspace,
        format!(
            "no running JetBrains IDE with the companion plugin has a project containing {cwd}. {why}{skipped}"
        ),
    )
}

/// Why an IDE call failed, and what that says about bringing a session
/// forward.
struct CallProblem {
    /// What went wrong, for a person.
    problem: String,
    /// `host-unavailable` when the IDE did not answer or refused the token,
    /// `unsupported` when its plugin has no such endpoint, `failed` when the
    /// endpoint answered with an error.
    kind: FocusFailureKind,
}

impl std::fmt::Display for CallProblem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.problem)
    }
}

impl From<CallProblem> for FocusFailure {
    /// What a failed IDE call says about bringing a session forward, the
    /// same for every endpoint.
    fn from(p: CallProblem) -> Self {
        FocusFailure::new(p.kind, format!("{}.", p.problem))
    }
}

fn value_is(v: Option<&Value>, n: i64) -> bool {
    v.and_then(Value::as_f64) == Some(n as f64)
}

impl JetbrainsHost {
    fn now(&self) -> i64 {
        self.opts.now.as_ref().map_or_else(now_ms, |f| f())
    }

    fn curl(&self) -> Option<Runner> {
        if let Some(r) = &self.opts.runner {
            return Some(r.clone());
        }
        which("curl").map(|_| resolve_runner("curl", None))
    }

    /// One call: the HTTP status and parsed body, or why there is no reply.
    fn call(
        &self,
        ide: &JetbrainsEndpoint,
        path: &str,
        body: Option<&Value>,
        timeout_sec: Option<f64>,
    ) -> Result<HttpReply, NoReply> {
        let runner = self.curl().ok_or(NoReply::Failed)?;
        let req = curl_request(ide, path, body, timeout_sec);
        let limit_ms = (timeout_sec.unwrap_or(CALL_TIMEOUT_SEC) + 5.0) * 1000.0;
        let cwd = std::env::current_dir().unwrap_or_else(|_| tmpdir());
        let res = run(
            &*runner,
            &req.argv,
            &opts(cwd, limit_ms as u64).input(req.input),
        );
        if cut_short(&res)
            || res
                .exit_code()
                .is_some_and(|code| CURL_NO_WHOLE_REPLY.contains(&code))
        {
            return Err(NoReply::Unknown);
        }
        if res.exit_code() != Some(0) {
            return Err(NoReply::Failed);
        }
        let out = stdout(&res);
        let cut = out.rfind('\n').ok_or(NoReply::Failed)?;
        let status = js_to_number(&out[cut + 1..]);
        if !status.is_finite() || status.fract() != 0.0 {
            return Err(NoReply::Failed);
        }
        Ok(HttpReply {
            status,
            body: parse_json(&out[..cut]),
        })
    }

    /// The body of a 2xx reply, or why the call failed: the IDE did not
    /// answer or refused the token, its plugin has no such endpoint, or the
    /// endpoint answered with an error.
    fn call_checked(
        &self,
        ide: &JetbrainsEndpoint,
        path: &str,
        body: Option<&Value>,
        timeout_sec: Option<f64>,
    ) -> Result<Map<String, Value>, CallProblem> {
        let fail = |kind, problem| Err(CallProblem { problem, kind });
        let Ok(res) = self.call(ide, path, body, timeout_sec) else {
            return fail(
                FocusFailureKind::HostUnavailable,
                format!("IDE pid {} did not answer on port {}", ide.pid, ide.port),
            );
        };
        if res.status == 401.0 {
            return fail(
                FocusFailureKind::HostUnavailable,
                format!(
                    "IDE pid {} rejected the token (stale registry file?)",
                    ide.pid
                ),
            );
        }
        if res.status == 404.0 {
            return fail(
                FocusFailureKind::Unsupported,
                format!(
                    "plugin endpoint {path} missing in IDE pid {} (old plugin?)",
                    ide.pid
                ),
            );
        }
        match res.body {
            Some(Value::Object(obj)) if (200.0..300.0).contains(&res.status) => Ok(obj),
            other => {
                let detail = match &other {
                    Some(Value::Object(o)) => match o.get("error") {
                        None | Some(Value::Null) => String::new(),
                        Some(v) => js_string(v),
                    },
                    _ => String::new(),
                };
                fail(
                    FocusFailureKind::Failed,
                    format!(
                        "host call {path} failed (HTTP {}) {detail}",
                        js_num_str(res.status)
                    )
                    .trim()
                    .to_string(),
                )
            }
        }
    }

    /// The terminals the IDE lists at `cwd`, or why the call failed.
    fn listed(
        &self,
        ide: &JetbrainsEndpoint,
        cwd: &str,
    ) -> Result<Vec<Map<String, Value>>, CallProblem> {
        let body = self.call_checked(
            ide,
            "/api/sdlc/terminal/list",
            Some(&json!({ "cwd": cwd })),
            None,
        )?;
        Ok(match body.get("terminals") {
            Some(Value::Array(terminals)) => terminals
                .iter()
                .filter_map(Value::as_object)
                .cloned()
                .collect(),
            _ => Vec::new(),
        })
    }

    /// Every registered IDE whose process is alive and which answers
    /// `ping`, and why the rest were skipped.
    fn running_ides(&self) -> IdesCache {
        if let Some(c) = self.cache.lock().ok().and_then(|g| g.clone())
            && self.now() - c.at < IDES_TTL_MS
        {
            return c;
        }
        let dir = registry_dir_of("jetbrains", &self.opts.state);
        let problems = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = problems.clone();
        let trust = RegistryTrustOptions {
            uid: None,
            on_skip: Some(Arc::new(move |reason: &str| {
                if let Ok(mut p) = sink.lock() {
                    p.push(reason.to_string());
                }
            })),
        };
        let endpoints = read_host_registry(
            &dir,
            parse_registry_entry,
            |e| e.pid,
            |pid| {
                self.opts
                    .pid_alive
                    .as_ref()
                    .map_or_else(|| pid_alive(pid), |f| f(pid))
            },
            &trust,
        );
        let mut problems = problems.lock().map(|p| p.clone()).unwrap_or_default();
        let mut ides = Vec::new();
        for endpoint in endpoints {
            if endpoint.protocol != Some(JETBRAINS_PROTOCOL as f64) {
                problems.push(format!(
                    "IDE pid {} speaks plugin protocol {}, not {JETBRAINS_PROTOCOL}",
                    endpoint.pid,
                    endpoint
                        .protocol
                        .map_or_else(|| "none".to_string(), js_num_str)
                ));
                continue;
            }
            let pong = match self.call_checked(
                &endpoint,
                "/api/sdlc/ping",
                None,
                Some(PING_TIMEOUT_SEC),
            ) {
                Ok(b) => b,
                Err(problem) => {
                    problems.push(problem.problem);
                    continue;
                }
            };
            if !value_is(pong.get("protocol"), JETBRAINS_PROTOCOL) {
                problems.push(format!(
                    "IDE pid {} answered ping with protocol {}",
                    endpoint.pid,
                    pong.get("protocol")
                        .map_or_else(|| "undefined".to_string(), js_string)
                ));
                continue;
            }
            if !value_is(pong.get("pid"), endpoint.pid) {
                let as_pid = pong
                    .get("pid")
                    .map(|p| format!(" as pid {}", js_string(p)))
                    .unwrap_or_default();
                problems.push(format!(
                    "IDE pid {}'s registry file is stale: port {} answered{as_pid}",
                    endpoint.pid, endpoint.port
                ));
                continue;
            }
            let projects = pong
                .get("projects")
                .and_then(Value::as_array)
                .map(|ps| {
                    ps.iter()
                        .filter_map(|p| p.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            ides.push(Ide {
                product: pong
                    .get("product")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                projects,
                endpoint,
            });
        }
        let cache = IdesCache {
            at: self.now(),
            ides,
            problems,
        };
        if let Ok(mut g) = self.cache.lock() {
            *g = Some(cache.clone());
        }
        cache
    }

    /// The IDE and project root of the deepest open project containing
    /// `cwd`; every reachable IDE; why others were skipped.
    fn resolve_ide(&self, cwd: &str) -> Resolved {
        let IdesCache { ides, problems, .. } = self.running_ides();
        let ide = deepest_containing(
            cwd,
            &ides,
            |i| i.projects.as_slice(),
            |i| i.endpoint.started_at.as_str(),
        )
        .cloned();
        let mut root: Option<String> = None;
        for base in ide.iter().flat_map(|i| &i.projects) {
            if !is_within(cwd, base) {
                continue;
            }
            let real = real_resolve(base);
            if root.as_ref().is_none_or(|r| js_len(&real) > js_len(r)) {
                root = Some(real);
            }
        }
        Resolved {
            ide,
            root,
            ides,
            problems,
        }
    }

    /// Which reachable IDE should open a workspace: the only one, else the
    /// one the settings name.
    fn pick_ide(&self, cwd: &str, ides: Vec<Ide>, problems: &[String]) -> Result<Ide, HostError> {
        if ides.is_empty() {
            return Err(no_ide(
                cwd,
                problems,
                "No IDE is reachable to open it in; start one with the companion plugin.",
            ));
        }
        if ides.len() == 1 {
            return Ok(ides.into_iter().next().expect("one IDE"));
        }
        let list = ides
            .iter()
            .map(|i| {
                let product = if i.product.is_empty() {
                    "unknown"
                } else {
                    &i.product
                };
                format!("{product} (pid {})", i.endpoint.pid)
            })
            .collect::<Vec<_>>()
            .join(", ");
        let Some(pref) = &self.opts.settings.ide else {
            return Err(no_ide(
                cwd,
                problems,
                &format!(
                    "Several IDEs are running ({list}); set JetbrainsSettings.ide (makeJetbrainsHost's settings, hostRegistry's jetbrains option) to the product name of the one to use."
                ),
            ));
        };
        // Exact, not substring.
        let want = pref.to_lowercase();
        let mut hits: Vec<Ide> = ides
            .into_iter()
            .filter(|i| !i.product.is_empty() && i.product.to_lowercase() == want)
            .collect();
        if hits.len() != 1 {
            let named = if hits.is_empty() {
                "none"
            } else {
                "more than one"
            };
            return Err(no_ide(
                cwd,
                problems,
                &format!(
                    "JetbrainsSettings.ide \"{pref}\" names {named} of the running IDEs ({list}); it must equal a product name, ignoring case."
                ),
            ));
        }
        Ok(hits.remove(0))
    }

    /// The folder to open for `cwd`: its git top-level, else `cwd` itself
    /// when git fails, `cwd` is outside a repository, or the top-level is
    /// the home directory or filesystem root.
    fn workspace_root(&self, cwd: &str) -> String {
        let top = match &self.opts.git_root {
            Some(f) => f(cwd),
            None => typed_git::Git::new(cwd)
                .top_level()
                .ok()
                .flatten()
                .map(|t| t.to_string_lossy().into_owned()),
        };
        let Some(top) = top else {
            return cwd.to_string();
        };
        let real = real_resolve(&top);
        let root = Path::new(&real)
            .ancestors()
            .last()
            .map(|r| r.to_string_lossy().into_owned())
            .unwrap_or_default();
        if real == real_resolve(&home_dir().to_string_lossy()) || real == root {
            cwd.to_string()
        } else {
            top
        }
    }

    /// The IDE holding a project that contains `cwd`.
    fn ide_for(&self, cwd: &str) -> Result<Ide, HostError> {
        let found = self.resolve_ide(cwd);
        found.ide.ok_or_else(|| {
            no_ide(
                cwd,
                &found.problems,
                "Open that folder as a project in the IDE, or launch with workspace opening on (`ensureWorkspace`).",
            )
        })
    }
}

impl Host for JetbrainsHost {
    fn name(&self) -> HostName {
        HostName::Jetbrains
    }
    fn platforms(&self) -> Platforms {
        Platforms::Only(vec![Platform::Darwin])
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        if !supports_platform(self, &Platform::current()) {
            return false;
        }
        !self.running_ides().ides.is_empty()
    }
    fn session_part(&self) -> Option<&dyn SessionPart> {
        Some(self)
    }
    fn terminal_part(&self) -> Option<&dyn TerminalPart> {
        Some(self)
    }
    fn send_part(&self) -> Option<&dyn SendPart> {
        Some(self)
    }
    fn find_part(&self) -> Option<&dyn FindPart> {
        Some(self)
    }
    fn focus_part(&self) -> Option<&dyn FocusPart> {
        Some(self)
    }
    fn focus_result_part(&self) -> Option<&dyn FocusResultPart> {
        Some(self)
    }
    fn can_focus_part(&self) -> Option<&dyn CanFocusPart> {
        Some(self)
    }
    fn open_workspace_part(&self) -> Option<&dyn OpenWorkspacePart> {
        Some(self)
    }
}

impl OpenWorkspacePart for JetbrainsHost {
    fn open_workspace(
        &self,
        cwd: &str,
        notice: &mut dyn FnMut(&str),
    ) -> Result<OpenedWorkspace, HostError> {
        let found = self.resolve_ide(cwd);
        if found.ide.is_some()
            && let Some(root) = found.root
        {
            return Ok(OpenedWorkspace {
                root,
                opened: false,
            });
        }
        let ide = self.pick_ide(cwd, found.ides, &found.problems)?;
        let path = self.workspace_root(cwd);
        let product = if ide.product.is_empty() {
            "the JetBrains IDE"
        } else {
            &ide.product
        };
        notice(&format!(
            "opening {path} in {product}… (approve the trust prompt in the IDE if it asks; waiting up to a minute)"
        ));
        let body = self
            .call_checked(
                &ide.endpoint,
                "/api/sdlc/project/open",
                Some(&json!({ "path": path })),
                Some(OPEN_PROJECT_TIMEOUT_SEC),
            )
            .map_err(|problem| {
                HostError::launch(format!("JetBrains could not open {path}: {problem}"))
            })?;
        if body.get("ok") != Some(&Value::Bool(true)) {
            let error = match body.get("error") {
                None | Some(Value::Null) => "unknown error".to_string(),
                Some(v) => js_string(v),
            };
            return Err(HostError::new(
                HostErrorKind::LaunchFailed,
                format!("JetBrains could not open {path}: {error}"),
            ));
        }
        // The IDE now has one more project open.
        if let Ok(mut g) = self.cache.lock() {
            *g = None;
        }
        let root = body
            .get("project")
            .and_then(Value::as_str)
            .map_or(path, String::from);
        Ok(OpenedWorkspace { root, opened: true })
    }
}

impl TerminalPart for JetbrainsHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let ide = self.ide_for(&req.cwd)?;
        let argv = command_argv(req, &Platform::current())?;
        let body = self
            .call_checked(
                &ide.endpoint,
                "/api/sdlc/terminal/open",
                Some(&json!({ "cwd": req.cwd, "title": req.title, "argv": argv })),
                None,
            )
            .map_err(|problem| {
                HostError::launch(format!(
                    "JetBrains terminal open failed for {}: {problem}",
                    req.cwd
                ))
            })?;
        if body.get("ok") != Some(&Value::Bool(true)) {
            let said = body
                .get("error")
                .and_then(Value::as_str)
                .map(|e| format!(": {e}"))
                .unwrap_or_default();
            return Err(HostError::new(
                HostErrorKind::LaunchFailed,
                format!("JetBrains terminal open failed for {}{said}", req.cwd),
            ));
        }
        Ok(0)
    }
}

impl SessionPart for JetbrainsHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Jetbrains, req)
    }
}

impl SendPart for JetbrainsHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        let Some(ide) = self.resolve_ide(&req.cwd).ide else {
            return SendReceipt::REFUSED;
        };
        let res = self.call(
            &ide.endpoint,
            "/api/sdlc/terminal/send",
            Some(&json!({ "cwd": req.cwd, "text": req.text })),
            None,
        );
        let res = match res {
            Ok(res) => res,
            // The IDE may still type a text it has not answered for.
            Err(NoReply::Unknown) => return SendReceipt::UNCERTAIN,
            Err(NoReply::Failed) => return SendReceipt::REFUSED,
        };
        // 504: the UI thread began typing, so the text may land.
        if res.status == 504.0 {
            return SendReceipt::UNCERTAIN;
        }
        let ok = (200.0..300.0).contains(&res.status);
        SendReceipt::sent_if(
            ok && res
                .body
                .as_ref()
                .and_then(|b| b.as_object())
                .is_some_and(|b| b.get("accepted") == Some(&Value::Bool(true))),
        )
    }
}

impl FindPart for JetbrainsHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let Some(ide) = self.resolve_ide(&query.cwd).ide else {
            return Vec::new();
        };
        let Ok(terminals) = self.listed(&ide.endpoint, &query.cwd) else {
            return Vec::new();
        };
        terminals
            .iter()
            .map(|t| FoundSession {
                cwd: t
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map_or_else(|| query.cwd.clone(), String::from),
                harness: None,
                alive: t.get("alive") == Some(&Value::Bool(true)),
                last_output_at: None,
                handle: Some(t.get("id").and_then(Value::as_str).map(String::from)),
                session_id: None,
                ..Default::default()
            })
            .collect()
    }
}

impl FocusAttempt for JetbrainsHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        let Resolved { ide, problems, .. } = self.resolve_ide(&query.cwd);
        let Some(ide) = ide else {
            return Err(FocusFailure::new(
                FocusFailureKind::HostUnavailable,
                format!(
                    "No running JetBrains IDE has a project containing {}.",
                    query.cwd
                ),
            )
            .with_detail(Some(problems.join("\n"))));
        };
        if !act {
            let terminals = self.listed(&ide.endpoint, &query.cwd)?;
            return if terminals.is_empty() {
                Err(FocusFailure::no_session(query, None))
            } else {
                Ok(())
            };
        }
        let body = self.call_checked(
            &ide.endpoint,
            "/api/sdlc/terminal/focus",
            Some(&json!({ "cwd": query.cwd })),
            None,
        )?;
        if body.get("ok") == Some(&Value::Bool(true)) {
            Ok(())
        } else {
            Err(FocusFailure::no_session(query, None))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_workspace_root_is_the_git_top_level_or_the_cwd_outside_a_repository() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        let sub = repo.join("src");
        std::fs::create_dir_all(&sub).unwrap();
        typed_git::Git::new(&repo)
            .raw_checked(["init", "--quiet"])
            .unwrap();
        let host = make_jetbrains_host(JetbrainsOptions::default());

        let root = host.workspace_root(&sub.to_string_lossy());
        assert_eq!(real_resolve(&root), real_resolve(&repo.to_string_lossy()));

        let plain = dir.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let plain = plain.to_string_lossy();
        assert_eq!(host.workspace_root(&plain), plain);
    }
}
