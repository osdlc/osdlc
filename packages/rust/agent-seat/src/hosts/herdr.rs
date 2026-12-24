//! herdr: a workspace on the cwd running a command in its root pane, found
//! again by listing panes and matching their cwd.
//!
//! herdr is a server (a unix socket per named session) that the `herdr` CLI
//! talks to. This host never starts one: with no server, `session` and
//! `terminal` fail with a clear error and `send`, `find`, `focus` and
//! `capture` report "nothing there". herdr itself honours `HERDR_SESSION`;
//! the `session` option is the explicit equivalent (`--session <name>`
//! ahead of every subcommand).
//!
//! Every id is opaque and read from a JSON response, never derived. A session
//! launched with a caller session id has its root pane id remembered
//! ([`session_panes`](super::session_panes)), and later requests for it
//! target that pane, or none when herdr no longer lists it. The cwd picks the
//! pane for a request without a remembered one, except `close`: with a
//! session id it closes the remembered pane or nothing.

use std::path::PathBuf;

use command_seam::{CommandResult, CommandShell, command_string, failure_text, ran};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contract::*;
use crate::harness::{command_line, harness_or_null, session_via_terminal};
use crate::hosts::registry::{HostStateOptions, registry_dir_of};
use crate::hosts::session_panes::{
    RememberedPane, SessionPane, recall_session_pane, remember_session_pane,
    remembered_session_panes, session_of_pane,
};
use crate::hosts::{
    FocusReader, HostRead, Probe, Runner, cut_short, focus_move, opts, quiet_run, resolve_runner,
    run, stderr, stdout,
};
use crate::util::{on_path, parse_json, same_path, str_of, tmpdir};

/// Milliseconds `agent prompt --wait` may wait for the agent to react.
pub const HERDR_PROMPT_TIMEOUT_MS: u64 = 30_000;

/// Lines of recent output `capture` asks for.
pub const HERDR_CAPTURE_LINES: u32 = 200;

/// One pane of `herdr pane list`, reduced to what the host reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HerdrPane {
    /// The pane id (`w1:p1`).
    pub pane_id: String,
    /// The tab id (`w1:t1`).
    pub tab_id: String,
    /// The workspace id (`w1`).
    pub workspace_id: String,
    /// The pane's cwd.
    pub cwd: String,
    /// The foreground process's cwd (the pane's when not reported).
    pub foreground_cwd: String,
    /// The agent kind herdr recognised in the pane, or `None` for a plain shell.
    pub agent: Option<String>,
    /// The agent's status.
    pub agent_status: Option<String>,
}

fn with_session(session: Option<&str>, rest: &[&str]) -> Vec<String> {
    let mut argv = Vec::new();
    if let Some(s) = session {
        argv.extend(["--session".to_string(), s.to_string()]);
    }
    argv.extend(rest.iter().map(|w| (*w).to_string()));
    argv
}

/// Argv for `herdr workspace create`; `--no-focus` keeps the person's own
/// pane in front.
pub fn herdr_workspace_create_argv(req: &CommandRequest, session: Option<&str>) -> Vec<String> {
    with_session(
        session,
        &[
            "workspace",
            "create",
            "--cwd",
            &req.cwd,
            "--label",
            &req.title,
            "--no-focus",
        ],
    )
}

/// The command `herdr pane run` types: an argv to quote for the shell, or a
/// line that already is one.
#[derive(Debug, Clone, Copy)]
pub enum PaneCommand<'a> {
    /// An argv, quoted here.
    Argv(&'a [String]),
    /// A shell line, as is.
    Line(&'a str),
}

/// Argv for `herdr pane run <pane> <command>`, which sends the text and
/// Enter in one call.
///
/// # Errors
/// [`HostErrorKind::EmptyArgv`] for an empty argv.
pub fn herdr_pane_run_argv(
    pane_id: &str,
    command: PaneCommand<'_>,
    session: Option<&str>,
) -> Result<Vec<String>, HostError> {
    let line = match command {
        PaneCommand::Line(l) => l.to_string(),
        PaneCommand::Argv(argv) => command_string(argv, CommandShell::native(), None)
            .map_err(|_| HostError::new(HostErrorKind::EmptyArgv, "argv must not be empty"))?,
    };
    Ok(with_session(session, &["pane", "run", pane_id, &line]))
}

/// Argv for `herdr pane list`.
pub fn herdr_pane_list_argv(session: Option<&str>) -> Vec<String> {
    with_session(session, &["pane", "list"])
}

/// Argv for `herdr agent prompt`, returning as soon as the agent reacts.
/// `text` is a bare positional, so text starting with `-` would read as a
/// flag; `send` refuses such text without running anything.
pub fn herdr_agent_prompt_argv(pane_id: &str, text: &str, session: Option<&str>) -> Vec<String> {
    let timeout = HERDR_PROMPT_TIMEOUT_MS.to_string();
    with_session(
        session,
        &[
            "agent",
            "prompt",
            pane_id,
            text,
            "--wait",
            "--until",
            "working",
            "--until",
            "blocked",
            "--timeout",
            &timeout,
        ],
    )
}

/// Argv for `herdr workspace focus`.
pub fn herdr_workspace_focus_argv(workspace_id: &str, session: Option<&str>) -> Vec<String> {
    with_session(session, &["workspace", "focus", workspace_id])
}

/// Argv for `herdr tab focus`.
pub fn herdr_tab_focus_argv(tab_id: &str, session: Option<&str>) -> Vec<String> {
    with_session(session, &["tab", "focus", tab_id])
}

/// Argv for `herdr pane close`: closes the pane and what runs in it.
pub fn herdr_pane_close_argv(pane_id: &str, session: Option<&str>) -> Vec<String> {
    with_session(session, &["pane", "close", pane_id])
}

/// Argv for `herdr pane read`.
pub fn herdr_pane_read_argv(pane_id: &str, session: Option<&str>) -> Vec<String> {
    let lines = HERDR_CAPTURE_LINES.to_string();
    with_session(session, &["pane", "read", pane_id, "--lines", &lines])
}

/// The `error.code` of a failed herdr CLI call; errors arrive as JSON on
/// stderr (and, on some paths, stdout).
pub fn herdr_error_code(stdout: &str, stderr: &str) -> Option<String> {
    for text in [stderr, stdout] {
        let parsed = parse_json(text);
        let code = parsed
            .as_ref()
            .and_then(Value::as_object)
            .and_then(|o| o.get("error"))
            .and_then(Value::as_object)
            .and_then(|e| e.get("code"))
            .and_then(Value::as_str);
        if let Some(c) = code {
            return Some(c.to_string());
        }
    }
    None
}

fn error_code_of(res: &CommandResult) -> Option<String> {
    herdr_error_code(&stdout(res), &stderr(res))
}

/// Parses `herdr pane list`: `result.panes`. Unparseable output is empty.
pub fn parse_herdr_panes(stdout: &str) -> Vec<HerdrPane> {
    herdr_panes_or_none(stdout).unwrap_or_default()
}

fn result_of(stdout: &str) -> Option<Value> {
    let mut parsed = parse_json(stdout)?;
    parsed.as_object_mut()?.remove("result")
}

fn herdr_panes_or_none(stdout: &str) -> Option<Vec<HerdrPane>> {
    let result = result_of(stdout)?;
    let panes = result.as_object()?.get("panes")?.as_array()?;
    let mut out = Vec::new();
    for pane in panes {
        let Some(p) = pane.as_object() else { continue };
        let s = |k: &str| str_of(p.get(k)).map(String::from);
        let (Some(pane_id), Some(tab_id), Some(workspace_id), Some(cwd)) =
            (s("pane_id"), s("tab_id"), s("workspace_id"), s("cwd"))
        else {
            continue;
        };
        out.push(HerdrPane {
            foreground_cwd: s("foreground_cwd").unwrap_or_else(|| cwd.clone()),
            pane_id,
            tab_id,
            workspace_id,
            cwd,
            agent: s("agent"),
            agent_status: s("agent_status"),
        });
    }
    Some(out)
}

/// The root pane id of `herdr workspace create`: `result.root_pane.pane_id`.
pub fn parse_herdr_root_pane(stdout: &str) -> Option<String> {
    let result = result_of(stdout)?;
    let root = result.as_object()?.get("root_pane")?.as_object()?;
    str_of(root.get("pane_id")).map(String::from)
}

/// Whether the pane is at `cwd`, as its own cwd or its foreground
/// process's, comparing real paths.
fn pane_at(p: &HerdrPane, cwd: &str) -> bool {
    same_path(&p.cwd, cwd) || same_path(&p.foreground_cwd, cwd)
}

/// The panes at `cwd`, agent panes first.
pub fn herdr_panes_at(panes: &[HerdrPane], cwd: &str) -> Vec<HerdrPane> {
    let here: Vec<&HerdrPane> = panes.iter().filter(|p| pane_at(p, cwd)).collect();
    here.iter()
        .filter(|p| p.agent.is_some())
        .chain(here.iter().filter(|p| p.agent.is_none()))
        .map(|p| (*p).clone())
        .collect()
}

/// An `agent prompt` result as a receipt: exit 0 is acked; `timeout` and
/// `agent_prompt_stalled`, and a call stopped before it exited, are uncertain;
/// any other error sent nothing.
pub fn herdr_prompt_receipt(res: &CommandResult) -> SendReceipt {
    if ran(res) {
        return SendReceipt::ACKED;
    }
    if cut_short(res) {
        return SendReceipt::UNCERTAIN;
    }
    match error_code_of(res).as_deref() {
        Some("timeout" | "agent_prompt_stalled") => SendReceipt::UNCERTAIN,
        _ => SendReceipt::REFUSED,
    }
}

/// What [`make_herdr_host`] takes.
#[derive(Clone, Default)]
pub struct HerdrOptions {
    /// Runs `herdr`.
    pub runner: Option<Runner>,
    /// Replaces the availability check.
    pub available: Option<Probe>,
    /// A named herdr session; default herdr's own choice.
    pub session: Option<String>,
    /// Where the host keeps its files.
    pub state: HostStateOptions,
}

/// The herdr host; see the module doc.
pub struct HerdrHost {
    opts: HerdrOptions,
    registry_dir: PathBuf,
}

/// The herdr host: drives panes in herdr through `herdr` on `PATH`. macOS
/// and Linux. Remembers the root pane id of each session under its state
/// directory.
pub fn make_herdr_host(opts: HerdrOptions) -> HerdrHost {
    HerdrHost {
        registry_dir: registry_dir_of("herdr", &opts.state),
        opts,
    }
}

impl HerdrHost {
    fn runner(&self) -> Runner {
        resolve_runner("herdr", self.opts.runner.as_ref())
    }

    fn session(&self) -> Option<&str> {
        self.opts.session.as_deref()
    }

    fn recall(&self, target: &FindQuery) -> Option<RememberedPane> {
        recall_session_pane(&self.registry_dir, target.session_id.as_deref()?)
    }

    /// The panes a request addresses: the remembered pane when there is one
    /// (none when herdr no longer lists it at the cwd it was opened in), else
    /// the panes at the cwd.
    fn live_panes(&self, target: &FindQuery, bound: Option<&RememberedPane>) -> Vec<HerdrPane> {
        let runner = self.runner();
        self.live_panes_or_none(target, bound, &HostRead::Quiet(&*runner))
            .unwrap_or_default()
    }

    /// [`HerdrHost::live_panes`], with `None` when herdr gave no pane list
    /// (not running, or the call failed).
    fn live_panes_or_none(
        &self,
        target: &FindQuery,
        bound: Option<&RememberedPane>,
        read: &HostRead<'_>,
    ) -> Option<Vec<HerdrPane>> {
        let out = read.read(
            &herdr_pane_list_argv(self.session()),
            &opts(&target.cwd, 10_000),
        )?;
        let panes = parse_herdr_panes(&out);
        Some(match bound {
            None => herdr_panes_at(&panes, &target.cwd),
            Some(b) => panes
                .into_iter()
                .filter(|p| p.pane_id == b.pane && pane_at(p, &b.cwd))
                .collect(),
        })
    }

    fn to_found(p: &HerdrPane, cwd: &str, remembered: &[SessionPane]) -> FoundSession {
        FoundSession {
            cwd: cwd.to_string(),
            harness: harness_or_null(p.agent.as_deref()),
            alive: p.agent.is_some(),
            last_output_at: None,
            handle: Some(Some(p.pane_id.clone())),
            session_id: Some(session_of_pane(remembered, &p.pane_id, |r| {
                pane_at(p, &r.cwd)
            })),
            ..Default::default()
        }
    }
}

impl Host for HerdrHost {
    fn name(&self) -> HostName {
        HostName::Herdr
    }
    fn platforms(&self) -> Platforms {
        Platforms::Only(vec![Platform::Darwin, Platform::Linux])
    }
    fn acks_send(&self) -> bool {
        true
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        supports_platform(self, &Platform::current()) && on_path("herdr")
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
    fn list_part(&self) -> Option<&dyn ListPart> {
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
    fn capture_part(&self) -> Option<&dyn CapturePart> {
        Some(self)
    }
    fn close_part(&self) -> Option<&dyn ClosePart> {
        Some(self)
    }
}

impl TerminalPart for HerdrHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let line = command_line(req, &Platform::current())?;
        let runner = self.runner();
        let create = run(
            &*runner,
            &herdr_workspace_create_argv(req, self.session()),
            &opts(&req.cwd, 60_000),
        );
        if !ran(&create) {
            if error_code_of(&create).as_deref() == Some("server_not_running") {
                return Err(HostError::new(
                    HostErrorKind::ServerNotRunning,
                    "herdr server is not running — start herdr first",
                ));
            }
            return Err(HostError::launch(format!(
                "herdr workspace create failed: {}",
                failure_text(&create)
            )));
        }
        let created = stdout(&create);
        let Some(pane_id) = parse_herdr_root_pane(&created) else {
            return Err(HostError::new(
                HostErrorKind::UnexpectedReply,
                format!(
                    "herdr workspace create returned no root pane: {}",
                    created.trim()
                ),
            ));
        };
        let launched = run(
            &*runner,
            &herdr_pane_run_argv(&pane_id, PaneCommand::Line(&line), self.session())?,
            &opts(&req.cwd, 60_000),
        );
        if !ran(&launched) {
            // Best effort: close the new workspace's only pane so a failed
            // launch leaves no empty workspace behind.
            let _ = quiet_run(
                &*runner,
                &herdr_pane_close_argv(&pane_id, self.session()),
                &opts(&req.cwd, 10_000),
            );
            return Err(HostError::launch(format!(
                "herdr pane run failed: {}",
                failure_text(&launched)
            )));
        }
        if let Some(id) = &req.session_id {
            remember_session_pane(&self.registry_dir, id, &pane_id, &req.cwd);
        }
        Ok(0)
    }
}

impl SessionPart for HerdrHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Herdr, req)
    }
}

impl SendPart for HerdrHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        // herdr would read the text as a flag and could exit 0.
        if req.text.starts_with('-') {
            return SendReceipt::REFUSED;
        }
        // Only a pane herdr recognises as an agent receives text; by cwd,
        // with a harness, only that harness's pane; and only when exactly one
        // pane is left. A bound pane is this session's own, so its agent name
        // is not checked.
        let query = req.query();
        let bound = self.recall(&query);
        let targets: Vec<HerdrPane> = self
            .live_panes(&query, bound.as_ref())
            .into_iter()
            .filter(|p| {
                p.agent.is_some()
                    && (bound.is_some()
                        || req.harness.is_none()
                        || harness_or_null(p.agent.as_deref()) == req.harness)
            })
            .collect();
        let [target] = targets.as_slice() else {
            return SendReceipt::REFUSED;
        };
        let res = run(
            &*self.runner(),
            &herdr_agent_prompt_argv(&target.pane_id, &req.text, self.session()),
            &opts(&req.cwd, HERDR_PROMPT_TIMEOUT_MS + 10_000),
        );
        herdr_prompt_receipt(&res)
    }
}

impl FindPart for HerdrHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let bound = self.recall(query);
        let panes = self.live_panes(query, bound.as_ref());
        if panes.is_empty() {
            return Vec::new();
        }
        // A pane found through the query's own record is that session's; only
        // a find by cwd reads the other records.
        let remembered = match (bound, &query.session_id) {
            (Some(b), Some(id)) => vec![SessionPane {
                session_id: id.clone(),
                pane: b.pane,
                cwd: b.cwd,
            }],
            _ => remembered_session_panes(&self.registry_dir),
        };
        panes
            .iter()
            .map(|p| Self::to_found(p, &query.cwd, &remembered))
            .collect()
    }
}

impl ListPart for HerdrHost {
    fn list(&self) -> SessionListing {
        // No server means no pane, a complete answer; any other failure may
        // hide panes.
        let res = run(
            &*self.runner(),
            &herdr_pane_list_argv(self.session()),
            &opts(tmpdir(), 10_000),
        );
        if !ran(&res) {
            return SessionListing::empty(
                error_code_of(&res).as_deref() == Some("server_not_running"),
            );
        }
        let Some(panes) = herdr_panes_or_none(&stdout(&res)) else {
            return SessionListing::empty(false);
        };
        let remembered = remembered_session_panes(&self.registry_dir);
        SessionListing {
            sessions: panes
                .iter()
                .map(|p| Self::to_found(p, &p.cwd, &remembered))
                .collect(),
            complete: true,
        }
    }
}

impl FocusAttempt for HerdrHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        // A herdr that is not running exits nonzero with
        // `server_not_running`: `host-unavailable`, with that text as the
        // detail.
        let runner = self.runner();
        let lookup = FocusReader::new("herdr", runner.clone());
        let bound = self.recall(query);
        let Some(panes) = self.live_panes_or_none(query, bound.as_ref(), &HostRead::Focus(&lookup))
        else {
            return Err(lookup.failure_or("herdr gave no pane list."));
        };
        let Some(target) = panes.into_iter().next() else {
            return Err(FocusFailure::no_session(query, None));
        };
        if !act {
            return Ok(());
        }
        let o = opts(&query.cwd, 10_000);
        focus_move(
            "herdr",
            &*runner,
            &herdr_workspace_focus_argv(&target.workspace_id, self.session()),
            &o,
        )?;
        focus_move(
            "herdr",
            &*runner,
            &herdr_tab_focus_argv(&target.tab_id, self.session()),
            &o,
        )
    }
}

impl CapturePart for HerdrHost {
    fn capture(&self, query: &FindQuery) -> Option<String> {
        let bound = self.recall(query);
        let target = self.live_panes(query, bound.as_ref()).into_iter().next()?;
        quiet_run(
            &*self.runner(),
            &herdr_pane_read_argv(&target.pane_id, self.session()),
            &opts(&query.cwd, 10_000),
        )
    }
}

impl ClosePart for HerdrHost {
    fn close(&self, query: &FindQuery) -> bool {
        // A session whose pane was never remembered is left open; without a
        // session id, close only when exactly one pane at the cwd runs an
        // agent.
        let target = if query.session_id.is_none() {
            let agents: Vec<HerdrPane> = self
                .live_panes(query, None)
                .into_iter()
                .filter(|p| p.agent.is_some())
                .collect();
            match <[HerdrPane; 1]>::try_from(agents) {
                Ok([one]) => Some(one),
                Err(_) => None,
            }
        } else {
            let Some(bound) = self.recall(query) else {
                return false;
            };
            self.live_panes(query, Some(&bound)).into_iter().next()
        };
        let Some(target) = target else {
            return false;
        };
        run(
            &*self.runner(),
            &herdr_pane_close_argv(&target.pane_id, self.session()),
            &opts(&query.cwd, 10_000),
        )
        .exit_code()
            == Some(0)
    }
}
