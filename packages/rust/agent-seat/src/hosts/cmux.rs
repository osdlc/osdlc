//! cmux: a new workspace on the cwd whose first terminal runs a command,
//! plus send, find, focus, capture, close and progress.
//!
//! A caller session id is bound through `--description`: the create carries
//! [`cmux_session_marker`], and a `find` with a session id keeps the
//! workspaces whose listed description (or name or title) holds it; with
//! none marked, or the list denied, it falls back to the cwd. It leaves out
//! workspaces marked for another session, which it can tell only when the
//! list is not denied. `close` and `progress` with a session id never
//! fall back.
//!
//! The control socket rejects callers not started inside cmux by default;
//! then send, focus and capture report "not accepted / false / none", and
//! `find` still answers from the hook store.

use std::collections::BTreeSet;
use std::path::Path;

use command_seam::{failure_text, ran};
use serde_json::Value;

use crate::contract::*;
use crate::harness::{command_line, harness_or_null, session_via_terminal};
use crate::hosts::{
    FocusReader, HostRead, Probe, Runner, delivery, focus_move, opts, quiet_run, resolve_runner,
    run, strs,
};
use crate::util::{js_num_str, non_empty, on_path, parse_json, real_resolve, session_id_slug};

const MARKER_PREFIX: &str = "agent-seat:";

/// The text a workspace's description carries to name the caller session
/// id it was opened for.
pub fn cmux_session_marker(session_id: &str) -> String {
    format!("{MARKER_PREFIX}{}", session_id_slug(session_id, 8))
}

/// Argv for `cmux workspace create`, never taking the person's view.
///
/// # Errors
/// The errors of [`command_line`].
pub fn cmux_create_argv(req: &CommandRequest) -> Result<Vec<String>, HostError> {
    let mut argv = strs(["workspace", "create", "--name"]);
    argv.push(req.title.clone());
    if let Some(id) = &req.session_id {
        argv.extend(["--description".into(), cmux_session_marker(id)]);
    }
    argv.extend(["--cwd".into(), req.cwd.clone(), "--command".into()]);
    argv.push(command_line(req, &Platform::current())?);
    argv.extend(strs(["--focus", "false"]));
    Ok(argv)
}

/// Argv for `cmux sessions list` (the hook store; no socket).
pub fn cmux_sessions_argv(cwd: &str) -> Vec<String> {
    vec![
        "sessions".into(),
        "list".into(),
        "--cwd".into(),
        cwd.into(),
        "--json".into(),
    ]
}

/// Argv for `cmux --json workspace list` (needs the socket).
pub fn cmux_workspace_list_argv() -> Vec<String> {
    strs(["--json", "workspace", "list"])
}

/// A `workspace/surface` handle as flags naming that terminal.
fn target_flags(handle: &str) -> Vec<String> {
    let mut parts = handle.split('/');
    let workspace = parts.next().unwrap_or("");
    let surface = parts.next();
    let mut flags = vec!["--workspace".to_string(), workspace.to_string()];
    if let Some(s) = surface.filter(|s| !s.is_empty()) {
        flags.extend(["--surface".to_string(), s.to_string()]);
    }
    flags
}

fn workspace_of(handle: &str) -> &str {
    handle.split('/').next().unwrap_or("")
}

/// Argv for `cmux send`, which types the text.
pub fn cmux_send_argv(handle: &str, text: &str) -> Vec<String> {
    let mut argv = vec!["send".to_string()];
    argv.extend(target_flags(handle));
    argv.extend(["--".to_string(), text.to_string()]);
    argv
}

/// Argv for the `send-key enter` that submits.
pub fn cmux_send_enter_argv(handle: &str) -> Vec<String> {
    let mut argv = vec!["send-key".to_string()];
    argv.extend(target_flags(handle));
    argv.extend(strs(["--", "enter"]));
    argv
}

/// Argv for `cmux workspace select`.
pub fn cmux_focus_argv(handle: &str) -> Vec<String> {
    vec![
        "workspace".into(),
        "select".into(),
        workspace_of(handle).into(),
    ]
}

/// Argv for `cmux workspace close`: closes the whole workspace.
pub fn cmux_close_argv(handle: &str) -> Vec<String> {
    vec![
        "workspace".into(),
        "close".into(),
        workspace_of(handle).into(),
    ]
}

/// Argv for `cmux set-progress`: the bar on the workspace's row in the
/// sidebar. `fraction` is held to 0-1 and written with at most four decimals.
pub fn cmux_set_progress_argv(handle: &str, fraction: f64, label: Option<&str>) -> Vec<String> {
    let held = (fraction.clamp(0.0, 1.0) * 10_000.0).round() / 10_000.0;
    let mut argv = vec!["set-progress".to_string(), js_num_str(held)];
    if let Some(label) = label.filter(|l| !l.is_empty()) {
        argv.extend(["--label".to_string(), label.to_string()]);
    }
    argv.extend(["--workspace".to_string(), workspace_of(handle).to_string()]);
    argv
}

/// Argv for `cmux read-screen`.
pub fn cmux_read_screen_argv(handle: &str) -> Vec<String> {
    let mut argv = vec!["read-screen".to_string()];
    argv.extend(target_flags(handle));
    argv
}

/// Whether `text` would be typed as a key press: a real newline, or a
/// backslash-n/-r/-t sequence, which `cmux send` turns into Enter or Tab.
pub fn cmux_text_is_unsafe(text: &str) -> bool {
    text.contains(['\r', '\n'])
        || text
            .as_bytes()
            .windows(2)
            .any(|w| w[0] == b'\\' && matches!(w[1], b'n' | b'r' | b't'))
}

/// Parses `cmux sessions list --json`: `{sessions: [{agent, cwd,
/// workspace_id, surface_id, ...}]}`, the rows at `cwd`.
pub fn parse_cmux_sessions(stdout: &str, cwd: &str) -> Vec<FoundSession> {
    let want = real_resolve(cwd);
    let parsed = parse_json(stdout);
    let Some(rows) = parsed
        .as_ref()
        .and_then(|p| p.as_object())
        .and_then(|o| o.get("sessions"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for row in rows {
        if !row.is_object() {
            continue;
        }
        let Some(row_cwd) = non_empty(row.get("cwd")).or_else(|| non_empty(row.get("launch_cwd")))
        else {
            continue;
        };
        if real_resolve(row_cwd) != want {
            continue;
        }
        let Some(workspace) = non_empty(row.get("workspace_id")) else {
            continue;
        };
        let surface = non_empty(row.get("surface_id"));
        found.push(FoundSession {
            cwd: cwd.to_string(),
            harness: harness_or_null(row.get("agent").and_then(Value::as_str)),
            alive: true,
            last_output_at: None,
            handle: Some(Some(match surface {
                Some(s) => format!("{workspace}/{s}"),
                None => workspace.to_string(),
            })),
            session_id: None,
            ..Default::default()
        });
    }
    found
}

/// The rows of a workspace listing: an array, or `{workspaces}`.
fn workspace_rows(parsed: Option<&Value>) -> Option<&Vec<Value>> {
    let p = parsed?;
    p.as_array()
        .or_else(|| p.as_object()?.get("workspaces")?.as_array())
}

fn row_cwd(row: &Value) -> Option<&str> {
    non_empty(row.get("cwd")).or_else(|| non_empty(row.get("current_directory")))
}

/// A listed workspace at the cwd carrying a marker: its keys (`ref`, `id`)
/// and whether the marker is the queried session's.
struct MarkedWorkspace {
    keys: Vec<String>,
    own: bool,
}

fn marked_workspaces(stdout: &str, cwd: &str, session_id: &str) -> Vec<MarkedWorkspace> {
    let want = real_resolve(cwd);
    let marker = cmux_session_marker(session_id);
    let parsed = parse_json(stdout);
    let Some(rows) = workspace_rows(parsed.as_ref()) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for row in rows {
        if !row.is_object() {
            continue;
        }
        let Some(c) = row_cwd(row) else { continue };
        if real_resolve(c) != want {
            continue;
        }
        let text = ["description", "name", "title"]
            .iter()
            .map(|k| non_empty(row.get(*k)).unwrap_or(""))
            .collect::<Vec<_>>()
            .join("\n");
        if !text.contains(MARKER_PREFIX) {
            continue;
        }
        let keys = ["ref", "id"]
            .iter()
            .filter_map(|k| non_empty(row.get(*k)).map(String::from))
            .collect();
        found.push(MarkedWorkspace {
            keys,
            own: text.contains(&marker),
        });
    }
    found
}

/// Parses `cmux --json workspace list`: the workspaces at `cwd`.
pub fn parse_cmux_workspaces(stdout: &str, cwd: &str) -> Vec<FoundSession> {
    let want = real_resolve(cwd);
    let parsed = parse_json(stdout);
    let Some(rows) = workspace_rows(parsed.as_ref()) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for row in rows {
        if !row.is_object() {
            continue;
        }
        let r#ref = non_empty(row.get("ref")).or_else(|| non_empty(row.get("id")));
        let (Some(c), Some(r#ref)) = (row_cwd(row), r#ref) else {
            continue;
        };
        if real_resolve(c) != want {
            continue;
        }
        found.push(bare_found(cwd, r#ref));
    }
    found
}

fn bare_found(cwd: &str, handle: &str) -> FoundSession {
    FoundSession {
        cwd: cwd.to_string(),
        harness: None,
        alive: true,
        last_output_at: None,
        handle: Some(Some(handle.to_string())),
        session_id: None,
        ..Default::default()
    }
}

/// What [`make_cmux_host`] takes.
#[derive(Clone, Default)]
pub struct CmuxOptions {
    /// The `cmux` binary: `None` is `cmux` on `PATH`; `Some(None)` makes the
    /// host unavailable and every part a no-op.
    pub binary: Option<Option<String>>,
    /// Runs `cmux`.
    pub runner: Option<Runner>,
    /// Replaces the availability check.
    pub available: Option<Probe>,
}

/// The cmux host; see the module doc.
pub struct CmuxHost {
    opts: CmuxOptions,
}

/// The cmux host: drives the cmux app through its CLI. darwin only. Keeps
/// no state of its own.
pub fn make_cmux_host(opts: CmuxOptions) -> CmuxHost {
    CmuxHost { opts }
}

impl CmuxHost {
    fn bin(&self) -> Option<String> {
        match &self.opts.binary {
            None => Some("cmux".into()),
            Some(b) => b.clone(),
        }
    }

    fn runner(&self) -> Option<Runner> {
        self.bin()
            .map(|b| resolve_runner(&b, self.opts.runner.as_ref()))
    }

    fn handle_of(f: &FoundSession) -> &str {
        f.handle.as_ref().and_then(|h| h.as_deref()).unwrap_or("")
    }
}

impl Host for CmuxHost {
    fn name(&self) -> HostName {
        HostName::Cmux
    }
    fn platforms(&self) -> Platforms {
        Platforms::Only(vec![Platform::Darwin])
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        if let Some(b) = &self.opts.binary {
            return b.is_some();
        }
        supports_platform(self, &Platform::current()) && on_path("cmux")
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
    fn capture_part(&self) -> Option<&dyn CapturePart> {
        Some(self)
    }
    fn close_part(&self) -> Option<&dyn ClosePart> {
        Some(self)
    }
    fn progress_part(&self) -> Option<&dyn ProgressPart> {
        Some(self)
    }
}

impl TerminalPart for CmuxHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let Some(runner) = self.runner() else {
            return Err(HostError::new(
                HostErrorKind::NotInstalled,
                "cmux binary is not configured",
            ));
        };
        let res = run(&*runner, &cmux_create_argv(req)?, &opts(&req.cwd, 60_000));
        if !ran(&res) {
            return Err(HostError::launch(format!(
                "cmux workspace create failed: {}",
                failure_text(&res)
            )));
        }
        Ok(0)
    }
}

impl SessionPart for CmuxHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Cmux, req)
    }
}

impl FindPart for CmuxHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let Some(runner) = self.runner() else {
            return Vec::new();
        };
        self.locate(query, true, &HostRead::Quiet(&*runner))
    }
}

impl CmuxHost {
    /// The sessions at `query.cwd`, as `find` reports them: saved hook-store
    /// rows first, then the workspaces cmux lists. Without `cwd_fallback`, a
    /// query with a session id gives only the workspace marked with that id.
    /// `read` runs the cmux commands.
    fn locate(
        &self,
        query: &FindQuery,
        cwd_fallback: bool,
        read: &HostRead<'_>,
    ) -> Vec<FoundSession> {
        let cwd = Path::new(&query.cwd);
        let run_quiet = |argv: &[String]| read.read(argv, &opts(cwd, 10_000));
        let from_store = run_quiet(&cmux_sessions_argv(&query.cwd))
            .map(|s| parse_cmux_sessions(&s, &query.cwd))
            .unwrap_or_default();
        // The workspace list needs the socket; denied, it reads as nothing.
        let mut listed: Option<Option<String>> = None;
        let mut list = || -> Option<String> {
            listed
                .get_or_insert_with(|| run_quiet(&cmux_workspace_list_argv()))
                .clone()
        };
        let mut rows = from_store.clone();
        let mut others: BTreeSet<String> = BTreeSet::new();
        if let Some(session_id) = &query.session_id {
            let marked = list()
                .map(|t| marked_workspaces(&t, &query.cwd, session_id))
                .unwrap_or_default();
            let in_keys = |f: &FoundSession, own: bool| {
                let ws = workspace_of(Self::handle_of(f));
                marked
                    .iter()
                    .any(|m| m.own == own && m.keys.iter().any(|k| k == ws))
            };
            let own: Vec<FoundSession> = from_store
                .iter()
                .filter(|f| in_keys(f, true))
                .cloned()
                .collect();
            if !own.is_empty() {
                return own;
            }
            // A workspace opened for another session is never this one's fallback.
            others = marked
                .iter()
                .filter(|m| !m.own)
                .flat_map(|m| m.keys.clone())
                .collect();
            rows = from_store
                .iter()
                .filter(|f| !in_keys(f, false))
                .cloned()
                .collect();
            if let Some(bound) = marked.iter().find(|m| m.own) {
                return bound
                    .keys
                    .first()
                    .map(|k| vec![bare_found(&query.cwd, k)])
                    .unwrap_or_default();
            }
            if !cwd_fallback {
                return Vec::new();
            }
        }
        if !rows.is_empty() {
            return rows;
        }
        list()
            .map(|all| {
                parse_cmux_workspaces(&all, &query.cwd)
                    .into_iter()
                    .filter(|f| !others.contains(Self::handle_of(f)))
                    .collect()
            })
            .unwrap_or_default()
    }
}

impl SendPart for CmuxHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        // No delivery confirmation exists.
        if cmux_text_is_unsafe(&req.text) {
            return SendReceipt::REFUSED;
        }
        // Only a workspace whose saved session names an agent, of the
        // request's harness when given, and only when exactly one is left.
        let agents: Vec<FoundSession> = self
            .find(&req.query())
            .into_iter()
            .filter(|s| s.harness.is_some() && (req.harness.is_none() || s.harness == req.harness))
            .collect();
        let handle = match agents.as_slice() {
            [one] => one.handle.clone().flatten(),
            _ => None,
        };
        let (Some(handle), Some(runner)) = (handle, self.runner()) else {
            return SendReceipt::REFUSED;
        };
        let typed = run(
            &*runner,
            &cmux_send_argv(&handle, &req.text),
            &opts(&req.cwd, 15_000),
        );
        if !ran(&typed) {
            return delivery(&typed);
        }
        let enter = run(
            &*runner,
            &cmux_send_enter_argv(&handle),
            &opts(&req.cwd, 15_000),
        );
        // The text is already in the input box if Enter failed.
        if ran(&enter) {
            SendReceipt::SENT
        } else {
            SendReceipt::UNCERTAIN
        }
    }
}

impl FocusAttempt for CmuxHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        let Some(runner) = self.runner() else {
            return Err(FocusFailure::new(
                FocusFailureKind::HostUnavailable,
                "The cmux command was not found.",
            ));
        };
        let run_opts = opts(&query.cwd, 10_000);
        // Bringing a workspace forward needs the socket, and the workspace
        // list is the call that shows whether it answers: a row saved in the
        // hook store proves nothing about it.
        let lookup = FocusReader::new("cmux", runner.clone());
        if lookup
            .read(&cmux_workspace_list_argv(), &run_opts)
            .is_none()
        {
            return Err(lookup.failure_or("cmux gave no workspace list."));
        }
        // The same lookup `find` does, reusing the list just read.
        let found = self.locate(query, true, &HostRead::Focus(&lookup));
        let Some(handle) = found.first().and_then(|f| f.handle.clone().flatten()) else {
            return Err(FocusFailure::no_session(query, None));
        };
        if !act {
            return Ok(());
        }
        focus_move("cmux", &*runner, &cmux_focus_argv(&handle), &run_opts)
    }
}

impl CapturePart for CmuxHost {
    fn capture(&self, query: &FindQuery) -> Option<String> {
        let handle = self.find(query).first()?.handle.clone().flatten()?;
        quiet_run(
            &*self.runner()?,
            &cmux_read_screen_argv(&handle),
            &opts(&query.cwd, 10_000),
        )
    }
}

impl CmuxHost {
    /// Runs `argv` on the one workspace of the session, for the parts that
    /// must not reach another: of the sessions found that `accept` takes,
    /// when they are all in one workspace. With a session id, only the
    /// workspace marked with it.
    fn on_one_workspace(
        &self,
        query: &FindQuery,
        accept: impl Fn(&FoundSession) -> bool,
        argv: impl Fn(&str) -> Vec<String>,
    ) -> bool {
        let Some(runner) = self.runner() else {
            return false;
        };
        let workspaces: BTreeSet<String> = self
            .locate(query, false, &HostRead::Quiet(&*runner))
            .iter()
            .filter(|s| accept(s) && !Self::handle_of(s).is_empty())
            .map(|s| workspace_of(Self::handle_of(s)).to_string())
            .collect();
        let (1, Some(workspace)) = (workspaces.len(), workspaces.first()) else {
            return false;
        };
        quiet_run(&*runner, &argv(workspace), &opts(&query.cwd, 10_000)).is_some()
    }
}

impl ClosePart for CmuxHost {
    fn close(&self, query: &FindQuery) -> bool {
        // Only a workspace whose saved session names an agent: one found by
        // cwd alone may be one the person opened.
        self.on_one_workspace(query, |s| s.harness.is_some(), cmux_close_argv)
    }
}

impl ProgressPart for CmuxHost {
    fn progress(&self, query: &FindQuery, progress: &SessionProgress) -> bool {
        // A workspace with no agent will do: the bar changes nothing in it,
        // and the caller may have opened it for a plain command.
        !progress.fraction.is_nan()
            && self.on_one_workspace(
                query,
                |_| true,
                |w| cmux_set_progress_argv(w, progress.fraction, progress.label.as_deref()),
            )
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU32, Ordering};

    use command_seam::{CommandResult, CommandRunner, RunOptions, StopReason};

    use super::*;

    struct Counting(AtomicU32);

    impl CommandRunner for Counting {
        fn run(&self, _: &[OsString], _: &RunOptions) -> CommandResult {
            self.0.fetch_add(1, Ordering::Relaxed);
            CommandResult::stopped(StopReason::Timeout)
        }
    }

    // The shared cases are JSON, which holds neither number.
    #[test]
    fn a_fraction_that_is_no_number_asks_cmux_nothing() {
        let runner = Arc::new(Counting(AtomicU32::new(0)));
        let host = make_cmux_host(CmuxOptions {
            runner: Some(runner.clone()),
            ..Default::default()
        });
        let progress = SessionProgress {
            fraction: f64::NAN,
            ..Default::default()
        };
        assert!(!host.progress(&FindQuery::at("/w"), &progress));
        assert_eq!(runner.0.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn a_negative_zero_is_written_as_zero() {
        assert_eq!(cmux_set_progress_argv("W1/S1", -0.0, None)[1], "0");
        assert_eq!(cmux_set_progress_argv("W1/S1", -0.00001, None)[1], "0");
    }
}
