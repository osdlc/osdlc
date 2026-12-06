//! Orca (com.stablyai.orca): a terminal tab on the cwd running a command.
//!
//! Orca knows a worktree by path once its repository is registered, so an
//! unknown-worktree failure is retried after `orca repo add --path
//! <repo_root>`; any other failure, and a second one, is reported verbatim.
//!
//! `terminal create --json` returns the new terminal's handle, which is
//! remembered against the caller's session id
//! ([`session_panes`](super::session_panes)); a later request for that
//! session targets that terminal. A request without a remembered handle
//! targets the worktree's one live, writable agent terminal, and none when
//! there are several.

use std::path::{Path, PathBuf};

use command_seam::{CommandResult, CommandRunner, failure_text, ran};
use serde_json::Value;

use crate::contract::*;
use crate::harness::{command_line, harness_or_null, session_via_terminal};
use crate::hosts::registry::{HostStateOptions, registry_dir_of};
use crate::hosts::session_panes::{
    SessionPane, bound_pane, remember_session_pane, remembered_session_panes, session_of_pane,
};
use crate::hosts::{
    Runner, focus_failure, focus_move, never_exited, opts, resolve_runner, run, stderr, stdout,
    strs,
};
use crate::util::{as_integer, field, non_empty, on_path, parse_json, same_path, tmpdir};

/// The CLI the app bundle ships when `orca` is not on `PATH`.
pub const ORCA_BUNDLED_CLI: &str = "/Applications/Orca.app/Contents/Resources/bin/orca";

/// `orca` when it is on `PATH`, else the bundled CLI when it exists, else `None`.
pub fn orca_binary() -> Option<String> {
    if on_path("orca") {
        return Some("orca".into());
    }
    Path::new(ORCA_BUNDLED_CLI)
        .exists()
        .then(|| ORCA_BUNDLED_CLI.to_string())
}

/// Argv for `orca terminal create`. It never passes `--focus`: the host
/// focuses afterwards with `terminal switch`.
///
/// # Errors
/// The errors of [`command_line`].
pub fn orca_create_argv(req: &CommandRequest) -> Result<Vec<String>, HostError> {
    Ok(vec![
        "terminal".into(),
        "create".into(),
        "--worktree".into(),
        format!("path:{}", req.cwd),
        "--title".into(),
        req.title.clone(),
        "--command".into(),
        command_line(req, &Platform::current())?,
        "--json".into(),
    ])
}

/// The new terminal's handle in `orca terminal create --json`: the first
/// non-empty string of `result.terminal.handle`, `result.handle` and
/// `result.terminalId`.
pub fn parse_orca_created_handle(stdout: &str) -> Option<String> {
    let parsed = parse_json(stdout);
    let result = field(parsed.as_ref(), "result");
    [
        field(field(result, "terminal"), "handle"),
        field(result, "handle"),
        field(result, "terminalId"),
    ]
    .into_iter()
    .find_map(non_empty)
    .map(String::from)
}

/// Seconds `orca terminal send` waits for `turn_started`.
const ORCA_SEND_WAIT_SUBMIT_SECS: u32 = 10;

/// Argv for `orca terminal send`, waiting for the turn to start.
pub fn orca_send_argv(handle: &str, text: &str) -> Vec<String> {
    vec![
        "terminal".into(),
        "send".into(),
        "--terminal".into(),
        handle.into(),
        "--text".into(),
        text.into(),
        "--enter".into(),
        "--wait-submit".into(),
        ORCA_SEND_WAIT_SUBMIT_SECS.to_string(),
        "--json".into(),
    ]
}

/// Argv for `orca terminal switch`.
pub fn orca_switch_argv(handle: &str) -> Vec<String> {
    vec![
        "terminal".into(),
        "switch".into(),
        "--terminal".into(),
        handle.into(),
        "--json".into(),
    ]
}

/// Argv for `orca terminal close`: closes the terminal and what runs in it.
pub fn orca_close_argv(handle: &str) -> Vec<String> {
    vec![
        "terminal".into(),
        "close".into(),
        "--terminal".into(),
        handle.into(),
        "--json".into(),
    ]
}

/// Argv for `orca terminal send --interrupt`; the terminal stays open.
pub fn orca_interrupt_argv(handle: &str) -> Vec<String> {
    vec![
        "terminal".into(),
        "send".into(),
        "--terminal".into(),
        handle.into(),
        "--interrupt".into(),
        "--json".into(),
    ]
}

/// Parses `orca terminal send --json`. `accepted` alone only means the
/// input reached the terminal (uncertain); a `turn_started` stage confirms
/// the agent took it.
pub fn parse_orca_send_response(stdout: &str) -> SendReceipt {
    let parsed = parse_json(stdout);
    let send = field(field(parsed.as_ref(), "result"), "send");
    let accepted = field(send, "accepted") == Some(&Value::Bool(true));
    let stages = field(field(send, "prompt"), "stages").and_then(Value::as_array);
    let ack =
        accepted && stages.is_some_and(|s| s.iter().any(|v| v.as_str() == Some("turn_started")));
    match (accepted, ack) {
        (true, true) => SendReceipt::ACKED,
        (true, false) => SendReceipt::UNCERTAIN,
        _ => SendReceipt::REFUSED,
    }
}

/// True when Orca rejected a handle issued before its last restart.
pub fn is_orca_handle_stale(stdout: &str) -> bool {
    let parsed = parse_json(stdout);
    field(field(parsed.as_ref(), "error"), "code").and_then(Value::as_str)
        == Some("terminal_handle_stale")
}

/// True when Orca answered that no workspace matches the worktree selector:
/// it is running and holds no terminal for that folder.
fn is_orca_selector_not_found(stdout: &str) -> bool {
    let parsed = parse_json(stdout);
    non_empty(field(field(parsed.as_ref(), "error"), "code")) == Some("selector_not_found")
}

/// Argv for `orca terminal list --worktree path:<cwd> [--limit <n>] --json`.
pub fn orca_find_argv(query: &FindQuery, limit: Option<i64>) -> Vec<String> {
    let mut argv = strs(["terminal", "list", "--worktree"]);
    argv.push(format!("path:{}", query.cwd));
    if let Some(n) = limit {
        argv.extend(["--limit".into(), n.to_string()]);
    }
    argv.push("--json".into());
    argv
}

/// Argv for `orca terminal list [--limit <n>] --json`: every worktree's.
pub fn orca_list_argv(limit: Option<i64>) -> Vec<String> {
    let mut argv = strs(["terminal", "list"]);
    if let Some(n) = limit {
        argv.extend(["--limit".into(), n.to_string()]);
    }
    argv.push("--json".into());
    argv
}

/// The terminal entries: `result.terminals`, `terminals`, or a bare array.
fn response_array(parsed: Option<&Value>) -> Option<&Vec<Value>> {
    if let Some(Value::Array(a)) = parsed {
        return Some(a);
    }
    let terminals = match field(parsed, "terminals") {
        None | Some(Value::Null) => field(field(parsed, "result"), "terminals"),
        some => some,
    };
    terminals?.as_array()
}

/// Parses `orca terminal list --json` into found sessions, each at `cwd`
/// (`--worktree` already scoped the list). `alive` means an agent runs
/// there; `lastOutputAt` epoch milliseconds become an ISO timestamp.
pub fn parse_orca_find_response(stdout: &str, cwd: &str) -> Vec<FoundSession> {
    parse_terminals(stdout, Some(cwd))
        .into_iter()
        .map(|t| t.found)
        .collect()
}

struct OrcaTerminal {
    found: FoundSession,
    writable: bool,
}

impl OrcaTerminal {
    fn handle(&self) -> Option<&str> {
        self.found.handle.as_ref().and_then(|h| h.as_deref())
    }
}

fn parse_terminals(stdout: &str, cwd: Option<&str>) -> Vec<OrcaTerminal> {
    let parsed = parse_json(stdout);
    let Some(entries) = response_array(parsed.as_ref()) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries {
        let Some(e) = entry.as_object() else { continue };
        let identity = e.get("agentIdentity");
        found.push(OrcaTerminal {
            found: FoundSession {
                cwd: cwd
                    .map(String::from)
                    .or_else(|| non_empty(e.get("worktreePath")).map(String::from))
                    .unwrap_or_default(),
                harness: harness_or_null(identity.and_then(Value::as_str)),
                alive: !matches!(identity, None | Some(Value::Null)),
                last_output_at: iso_timestamp(e.get("lastOutputAt")),
                handle: Some(e.get("handle").and_then(Value::as_str).map(String::from)),
                session_id: None,
                // What the tab shows now: the program in it sets it, and Orca
                // puts the folder back when that program exits.
                title: Some(non_empty(e.get("title")).map(String::from)),
                ..Default::default()
            },
            writable: e.get("writable") == Some(&Value::Bool(true)),
        });
    }
    found
}

/// Days since 1970-01-01 to a proleptic Gregorian (year, month, day).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

/// Epoch milliseconds as `Date.prototype.toISOString` writes them, or `None`
/// outside the range a `Date` holds.
fn iso_from_ms(value: f64) -> Option<String> {
    let ms = value.trunc();
    if ms.abs() > 8.64e15 {
        return None;
    }
    let ms = ms as i64;
    let days = ms.div_euclid(86_400_000);
    let in_day = ms.rem_euclid(86_400_000);
    let (y, mo, d) = civil_from_days(days);
    let year = if (0..=9999).contains(&y) {
        format!("{y:04}")
    } else if y < 0 {
        format!("-{:06}", -y)
    } else {
        format!("+{y:06}")
    };
    Some(format!(
        "{year}-{mo:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        in_day / 3_600_000,
        in_day / 60_000 % 60,
        in_day / 1000 % 60,
        in_day % 1000
    ))
}

fn iso_timestamp(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()).and_then(iso_from_ms),
        _ => None,
    }
}

/// The `totalCount` of a reply marked `truncated: true`, when above the
/// page's length.
fn truncated_total(stdout: &str) -> Option<i64> {
    let parsed = parse_json(stdout);
    let result = field(parsed.as_ref(), "result");
    let total = as_integer(field(result, "totalCount"))?;
    let shown = response_array(parsed.as_ref()).map_or(0, Vec::len);
    (field(result, "truncated") == Some(&Value::Bool(true))
        && usize::try_from(total).is_ok_and(|t| t > shown))
    .then_some(total)
}

/// Every terminal of the worktree (`cwd`), or of every worktree (`None`),
/// with whether the listing is whole. A truncated first page is listed again
/// with `--limit` of `totalCount`; when that fails, the first page stands.
fn list_orca(runner: &dyn CommandRunner, cwd: Option<&str>) -> (Vec<OrcaTerminal>, bool) {
    let listing = list_orca_or_failed(runner, cwd);
    (listing.terminals, listing.complete)
}

/// What [`list_orca_or_failed`] lists.
struct OrcaListing {
    terminals: Vec<OrcaTerminal>,
    complete: bool,
    /// The result of a first listing that failed.
    failed: Option<CommandResult>,
}

/// [`list_orca`], with the result of a first listing that failed.
fn list_orca_or_failed(runner: &dyn CommandRunner, cwd: Option<&str>) -> OrcaListing {
    let argv = |limit: Option<i64>| match cwd {
        None => orca_list_argv(limit),
        Some(c) => orca_find_argv(&FindQuery::at(c), limit),
    };
    let dir = cwd.map_or_else(tmpdir, PathBuf::from);
    let o = opts(&dir, 30_000);
    let mut res = run(runner, &argv(None), &o);
    if !ran(&res) {
        return OrcaListing {
            terminals: Vec::new(),
            complete: false,
            failed: Some(res),
        };
    }
    let first = stdout(&res);
    let mut complete = response_array(parse_json(&first).as_ref()).is_some();
    if let Some(total) = truncated_total(&first) {
        let full = run(runner, &argv(Some(total)), &o);
        if ran(&full) && truncated_total(&stdout(&full)).is_none() {
            res = full;
        } else {
            complete = false;
        }
    }
    OrcaListing {
        terminals: parse_terminals(&stdout(&res), cwd),
        complete,
        failed: None,
    }
}

/// Listed terminals as results, each with the session it was opened for.
fn orca_found(
    terminals: Vec<OrcaTerminal>,
    remembered: impl FnOnce() -> Vec<SessionPane>,
) -> Vec<FoundSession> {
    if terminals.is_empty() {
        return Vec::new();
    }
    let remembered = remembered();
    terminals
        .into_iter()
        .map(|t| {
            let session_id = t
                .handle()
                .and_then(|h| session_of_pane(&remembered, h, |r| same_path(&r.cwd, &t.found.cwd)));
            FoundSession {
                session_id: Some(session_id),
                ..t.found
            }
        })
        .collect()
}

/// The handle of the terminal for `cwd` to act on: the bound one if Orca
/// still lists it writable, else (with no bound handle) the one live,
/// writable agent terminal (of `harness` when given); `None` when there are
/// none or several.
pub fn resolve_orca_handle(
    runner: &dyn CommandRunner,
    cwd: &str,
    bound: Option<&str>,
    harness: Option<&str>,
) -> Option<String> {
    let (terminals, _) = list_orca(runner, Some(cwd));
    pick_orca_handle(&terminals, bound, harness).ok()
}

/// Why [`pick_orca_handle`] picked no terminal.
enum NoOrcaHandle {
    /// The bound terminal is no longer listed writable.
    BoundGone,
    /// This many terminals could take the text, and that is not one.
    Agents(usize),
}

/// [`resolve_orca_handle`] among terminals already listed, with why none was
/// picked.
fn pick_orca_handle(
    terminals: &[OrcaTerminal],
    bound: Option<&str>,
    harness: Option<&str>,
) -> Result<String, NoOrcaHandle> {
    if let Some(b) = bound {
        return if terminals
            .iter()
            .any(|t| t.handle() == Some(b) && t.writable)
        {
            Ok(b.to_string())
        } else {
            Err(NoOrcaHandle::BoundGone)
        };
    }
    let matches: Vec<&OrcaTerminal> = terminals
        .iter()
        .filter(|t| {
            t.found.alive
                && t.writable
                && t.handle().is_some_and(|h| !h.is_empty())
                && (harness.is_none() || t.found.harness.as_deref() == harness)
        })
        .collect();
    match matches.as_slice() {
        [one] => one
            .handle()
            .map(String::from)
            .ok_or(NoOrcaHandle::Agents(1)),
        _ => Err(NoOrcaHandle::Agents(matches.len())),
    }
}

/// Whether a failed create mentions a worktree.
fn is_unknown_worktree(out: &str, err: &str) -> bool {
    out.to_ascii_lowercase().contains("worktree") || err.to_ascii_lowercase().contains("worktree")
}

/// What [`make_orca_host`] takes.
#[derive(Clone, Default)]
pub struct OrcaOptions {
    /// The CLI: `None` is [`orca_binary`]; `Some(None)` makes the host
    /// unavailable.
    pub binary: Option<Option<String>>,
    /// Runs the CLI.
    pub runner: Option<Runner>,
    /// Registered on an unknown-worktree miss, then the create is retried once.
    pub repo_root: Option<String>,
    /// Where the host keeps its files.
    pub state: HostStateOptions,
}

/// The Orca host; see the module doc.
pub struct OrcaHost {
    opts: OrcaOptions,
    registry_dir: PathBuf,
}

/// The Orca host: opens terminal tabs in Orca through its CLI. macOS only.
/// Remembers the terminal handle of each session under its state directory.
pub fn make_orca_host(opts: OrcaOptions) -> OrcaHost {
    OrcaHost {
        registry_dir: registry_dir_of("orca", &opts.state),
        opts,
    }
}

impl OrcaHost {
    fn binary(&self) -> Option<String> {
        match &self.opts.binary {
            None => orca_binary(),
            Some(b) => b.clone(),
        }
    }

    fn runner(&self) -> Option<Runner> {
        self.binary()
            .map(|b| resolve_runner(&b, self.opts.runner.as_ref()))
    }

    fn bound_handle(&self, target: &FindQuery) -> Option<String> {
        bound_pane(&self.registry_dir, target.session_id.as_deref())
    }

    /// Close and interrupt: a session whose terminal was never remembered is
    /// left alone.
    fn run_on_bound_terminal(&self, query: &FindQuery, argv: fn(&str) -> Vec<String>) -> bool {
        let Some(runner) = self.runner() else {
            return false;
        };
        let bound = self.bound_handle(query);
        if query.session_id.is_some() && bound.is_none() {
            return false;
        }
        let Some(handle) = resolve_orca_handle(&*runner, &query.cwd, bound.as_deref(), None) else {
            return false;
        };
        run(&*runner, &argv(&handle), &opts(&query.cwd, 30_000)).exit_code() == Some(0)
    }
}

impl Host for OrcaHost {
    fn name(&self) -> HostName {
        HostName::Orca
    }
    fn platforms(&self) -> Platforms {
        Platforms::Only(vec![Platform::Darwin])
    }
    fn acks_send(&self) -> bool {
        true
    }
    fn pane_env(&self) -> Option<&str> {
        // Orca sets it in each terminal's shell to the handle `terminal list`
        // reports.
        Some("ORCA_TERMINAL_HANDLE")
    }
    fn available(&self) -> bool {
        if self.opts.binary.is_none() && !supports_platform(self, &Platform::current()) {
            return false;
        }
        self.binary().is_some()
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
    fn close_part(&self) -> Option<&dyn ClosePart> {
        Some(self)
    }
    fn interrupt_part(&self) -> Option<&dyn InterruptPart> {
        Some(self)
    }
}

impl TerminalPart for OrcaHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let Some(runner) = self.runner() else {
            return Err(HostError::new(
                HostErrorKind::NotInstalled,
                format!("orca is not on PATH and {ORCA_BUNDLED_CLI} is absent"),
            ));
        };
        let argv = orca_create_argv(req)?;
        let o = opts(&req.cwd, 60_000);
        let mut res = run(&*runner, &argv, &o);
        // Only an unknown worktree is retried: any other failure, or a create
        // that never exited, may have opened the terminal already.
        if let Some(root) = &self.opts.repo_root
            && !ran(&res)
            && !never_exited(&res)
            && is_unknown_worktree(&stdout(&res), &stderr(&res))
        {
            let add = vec![
                "repo".to_string(),
                "add".into(),
                "--path".into(),
                root.clone(),
            ];
            let _ = run(&*runner, &add, &o);
            res = run(&*runner, &argv, &o);
        }
        if !ran(&res) {
            return Err(HostError::launch(format!(
                "orca terminal create failed: {}\nIf Orca does not know this worktree, open it there first: orca worktree list",
                failure_text(&res)
            )));
        }
        let handle = parse_orca_created_handle(&stdout(&res));
        if let (Some(h), Some(id)) = (&handle, &req.session_id) {
            remember_session_pane(&self.registry_dir, id, h, &req.cwd);
        }
        if let Some(h) = &handle
            && req.focus != Some(false)
        {
            let _ = run(&*runner, &orca_switch_argv(h), &opts(&req.cwd, 30_000));
        }
        Ok(0)
    }
}

impl SessionPart for OrcaHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Orca, req)
    }
}

impl SendPart for OrcaHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        let Some(runner) = self.runner() else {
            return SendReceipt::REFUSED;
        };
        let try_send = || {
            let bound = self.bound_handle(&req.query());
            let handle =
                resolve_orca_handle(&*runner, &req.cwd, bound.as_deref(), req.harness.as_deref())?;
            Some(run(
                &*runner,
                &orca_send_argv(&handle, &req.text),
                &opts(&req.cwd, 30_000),
            ))
        };
        let mut res = try_send();
        if res
            .as_ref()
            .is_some_and(|r| is_orca_handle_stale(&stdout(r)))
        {
            res = try_send();
        }
        match res {
            Some(r) if ran(&r) => parse_orca_send_response(&stdout(&r)),
            _ => SendReceipt::REFUSED,
        }
    }
}

impl FindPart for OrcaHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let Some(runner) = self.runner() else {
            return Vec::new();
        };
        let (found, _) = list_orca(&*runner, Some(&query.cwd));
        match (self.bound_handle(query), &query.session_id) {
            (Some(bound), Some(session_id)) => {
                // A terminal found through the query's own record is that
                // session's; only a find by cwd reads the other records.
                let own = found
                    .into_iter()
                    .filter(|t| t.handle() == Some(&bound))
                    .collect();
                orca_found(own, || {
                    vec![SessionPane {
                        session_id: session_id.clone(),
                        pane: bound.clone(),
                        cwd: query.cwd.clone(),
                    }]
                })
            }
            _ => orca_found(found, || remembered_session_panes(&self.registry_dir)),
        }
    }
}

impl ListPart for OrcaHost {
    fn list(&self) -> SessionListing {
        let Some(runner) = self.runner() else {
            return SessionListing::empty(false);
        };
        let (terminals, complete) = list_orca(&*runner, None);
        SessionListing {
            sessions: orca_found(terminals, || remembered_session_panes(&self.registry_dir)),
            complete,
        }
    }
}

impl FocusAttempt for OrcaHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        let Some(runner) = self.runner() else {
            return Err(FocusFailure::new(
                FocusFailureKind::HostUnavailable,
                "The orca command was not found.",
            ));
        };
        let listing = list_orca_or_failed(&*runner, Some(&query.cwd));
        // Orca saying it knows no such worktree is an answer: no terminal is
        // there. Any other failed listing means Orca did not answer, or
        // answered with an error.
        if let Some(failed) = &listing.failed
            && !is_orca_selector_not_found(&stdout(failed))
            && let Some(failure) = focus_failure(
                "orca",
                &orca_find_argv(query, None),
                failed,
                FocusFailureKind::HostUnavailable,
            )
        {
            return Err(failure);
        }
        let bound = self.bound_handle(query);
        let handle = match pick_orca_handle(&listing.terminals, bound.as_deref(), None) {
            Ok(handle) => handle,
            Err(NoOrcaHandle::BoundGone) => {
                return Err(FocusFailure::no_session(
                    query,
                    Some(format!(
                        "The Orca terminal opened for session '{}' is no longer open.",
                        query.session_id.as_deref().unwrap_or_default()
                    )),
                ));
            }
            // Several agent terminals and no binding: none is picked, as for
            // `send`.
            Err(NoOrcaHandle::Agents(n)) => {
                return Err(FocusFailure::no_session(
                    query,
                    (n > 1).then(|| {
                        format!(
                            "{n} agent terminals are open at {} and none was opened for this session.",
                            query.cwd
                        )
                    }),
                ));
            }
        };
        if !act {
            return Ok(());
        }
        focus_move(
            "orca",
            &*runner,
            &orca_switch_argv(&handle),
            &opts(&query.cwd, 30_000),
        )
    }
}

impl ClosePart for OrcaHost {
    fn close(&self, query: &FindQuery) -> bool {
        self.run_on_bound_terminal(query, orca_close_argv)
    }
}

impl InterruptPart for OrcaHost {
    fn interrupt(&self, query: &FindQuery) -> bool {
        self.run_on_bound_terminal(query, orca_interrupt_argv)
    }
}
