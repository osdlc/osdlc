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
use serde::Serialize;
use serde_json::Value;

use crate::contract::*;
use crate::harness::{command_line, harness_or_null, session_via_terminal};
use crate::hosts::registry::{HostStateOptions, registry_dir_of};
use crate::hosts::session_panes::{
    SessionPane, bound_pane, remember_session_pane, remembered_session_panes, session_of_pane,
};
use crate::hosts::{
    Runner, delivery, focus_failure, focus_move, never_exited, opts, resolve_runner, run, stderr,
    stdout, strs,
};
use crate::util::{
    as_integer, field, non_empty, on_path, one_line, parse_json, same_path, str_of, tmpdir,
};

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
/// focuses afterwards with `terminal switch`. An empty `argv` opens a plain
/// shell, with no `--command`, so `env` and `session_id` have no command to
/// reach and are not used. An empty `title` lets Orca name the tab itself.
///
/// # Errors
/// The errors of [`command_line`].
pub fn orca_create_argv(req: &CommandRequest) -> Result<Vec<String>, HostError> {
    let mut argv = strs(["terminal", "create", "--worktree"]);
    argv.push(format!("path:{}", req.cwd));
    if !req.title.is_empty() {
        argv.extend(["--title".into(), req.title.clone()]);
    }
    if !req.argv.is_empty() {
        argv.extend(["--command".into(), command_line(req, &Platform::current())?]);
    }
    argv.push("--json".into());
    Ok(argv)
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

/// Seconds `orca terminal send` waits for `turn_started` unless told
/// otherwise. Orca's own request timeout is the wait plus 10s, and it takes
/// at most 3600.
pub const ORCA_SEND_WAIT_SUBMIT_SECS: u32 = 10;

/// Argv for `orca terminal send`, waiting `wait_submit_secs` (else
/// [`ORCA_SEND_WAIT_SUBMIT_SECS`]) for the turn to start. A wait over 3600
/// is passed on, for Orca to refuse. The `u32` holds no fractional or
/// negative wait, which the TypeScript twin refuses with a `RangeError`.
pub fn orca_send_argv(handle: &str, text: &str, wait_submit_secs: Option<u32>) -> Vec<String> {
    vec![
        "terminal".into(),
        "send".into(),
        "--terminal".into(),
        handle.into(),
        "--text".into(),
        text.into(),
        "--enter".into(),
        "--wait-submit".into(),
        wait_submit_secs
            .unwrap_or(ORCA_SEND_WAIT_SUBMIT_SECS)
            .to_string(),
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
/// With `tab`, `--tab` closes the tab that held it too.
pub fn orca_close_argv(handle: &str, tab: bool) -> Vec<String> {
    let mut argv = strs(["terminal", "close", "--terminal"]);
    argv.push(handle.into());
    if tab {
        argv.push("--tab".into());
    }
    argv.push("--json".into());
    argv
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

/// Argv for `orca terminal rename`: the title of the terminal's tab. An empty
/// title makes Orca name the tab itself again.
pub fn orca_rename_argv(handle: &str, title: &str) -> Vec<String> {
    let mut argv = strs(["terminal", "rename", "--terminal"]);
    argv.extend([handle.into(), "--title".into(), title.into()]);
    argv.push("--json".into());
    argv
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

/// The `error.code` of an Orca reply, or `None` when it carries none.
pub fn orca_error_code(stdout: &str) -> Option<String> {
    let parsed = parse_json(stdout);
    non_empty(field(field(parsed.as_ref(), "error"), "code")).map(String::from)
}

/// Whether an Orca reply's `error.code` is `code`.
fn has_error_code(stdout: &str, code: &str) -> bool {
    let parsed = parse_json(stdout);
    non_empty(field(field(parsed.as_ref(), "error"), "code")) == Some(code)
}

/// True when Orca rejected a handle issued before its last restart.
pub fn is_orca_handle_stale(stdout: &str) -> bool {
    has_error_code(stdout, "terminal_handle_stale")
}

/// True when Orca answered that no workspace matches the worktree selector:
/// it is running and holds no terminal for that folder.
fn is_orca_selector_not_found(stdout: &str) -> bool {
    has_error_code(stdout, "selector_not_found")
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
/// (`--worktree` already scoped the list). Unparseable output is empty.
pub fn parse_orca_find_response(stdout: &str, cwd: &str) -> Vec<FoundSession> {
    parse_orca_terminal_list(stdout)
        .unwrap_or_default()
        .into_iter()
        .map(|e| orca_found_session(e, Some(cwd)))
        .collect()
}

/// One terminal of `orca terminal list --json`, as
/// [`parse_orca_terminal_list`] reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrcaTerminalEntry {
    /// The terminal's handle (`term_…`), good until Orca restarts.
    pub handle: Option<String>,
    /// The worktree the terminal is in.
    pub worktree_path: Option<String>,
    /// The tab that holds the terminal.
    pub tab_id: Option<String>,
    /// What the tab shows now: the program in it sets it, and Orca puts the
    /// folder back when that program exits.
    pub title: Option<String>,
    /// `agentIdentity` as a built-in harness id; `None` for a plain shell or
    /// an agent this crate does not know.
    pub harness: Option<Harness>,
    /// Whether an agent runs there: `agentIdentity` is present and not null.
    pub alive: bool,
    /// Whether Orca reports the terminal connected.
    pub connected: bool,
    /// Whether the terminal takes input; false unless the entry says `true`.
    pub writable: bool,
    /// The recent output Orca shows for the terminal.
    pub preview: Option<String>,
    /// The last output's time: epoch milliseconds as an ISO timestamp, a
    /// string as Orca sent it; `None` when Orca gives neither, or a number
    /// outside the range a JavaScript `Date` holds.
    pub last_output_at: Option<String>,
}

/// Parses `orca terminal list --json`: `result.terminals`, `terminals`, or a
/// bare array. `None` when the output is not a listing; an entry that is not
/// an object is skipped.
pub fn parse_orca_terminal_list(stdout: &str) -> Option<Vec<OrcaTerminalEntry>> {
    let parsed = parse_json(stdout);
    let entries = response_array(parsed.as_ref())?;
    Some(
        entries
            .iter()
            .filter_map(Value::as_object)
            .map(|e| {
                let identity = e.get("agentIdentity");
                let string = |key: &str| str_of(e.get(key)).map(String::from);
                let non_empty_string = |key: &str| non_empty(e.get(key)).map(String::from);
                OrcaTerminalEntry {
                    handle: string("handle"),
                    worktree_path: non_empty_string("worktreePath"),
                    tab_id: non_empty_string("tabId"),
                    title: non_empty_string("title"),
                    harness: harness_or_null(identity.and_then(Value::as_str)),
                    alive: !matches!(identity, None | Some(Value::Null)),
                    connected: e.get("connected") == Some(&Value::Bool(true)),
                    writable: e.get("writable") == Some(&Value::Bool(true)),
                    preview: string("preview"),
                    last_output_at: iso_timestamp(e.get("lastOutputAt")),
                }
            })
            .collect(),
    )
}

/// A listed terminal as a found session: at `cwd`, or at its own
/// `worktree_path` when `cwd` is `None`.
pub fn orca_found_session(entry: OrcaTerminalEntry, cwd: Option<&str>) -> FoundSession {
    FoundSession {
        cwd: cwd
            .map(String::from)
            .or(entry.worktree_path)
            .unwrap_or_default(),
        harness: entry.harness,
        alive: entry.alive,
        last_output_at: entry.last_output_at,
        handle: Some(entry.handle),
        session_id: None,
        title: Some(entry.title),
        ..Default::default()
    }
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

/// The `totalCount` of an `orca terminal list --json` reply marked
/// `truncated: true`, when above the page's length. List again with that
/// `--limit` to get every terminal.
pub fn parse_orca_truncated_total(stdout: &str) -> Option<i64> {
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
/// with `--limit` of `totalCount`; when that relist fails, is no listing, or
/// comes back truncated again, the first page stands.
fn list_orca(runner: &dyn CommandRunner, cwd: Option<&str>) -> (Vec<OrcaTerminalEntry>, bool) {
    let listing = list_orca_or_failed(runner, cwd);
    (listing.entries, listing.complete)
}

/// What [`list_orca_or_failed`] lists.
struct OrcaListing {
    entries: Vec<OrcaTerminalEntry>,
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
    let res = run(runner, &argv(None), &o);
    if !ran(&res) {
        return OrcaListing {
            entries: Vec::new(),
            complete: false,
            failed: Some(res),
        };
    }
    let first = stdout(&res);
    let entries = parse_orca_terminal_list(&first);
    let complete = entries.is_some();
    if let Some(total) = parse_orca_truncated_total(&first) {
        let full = run(runner, &argv(Some(total)), &o);
        let all = stdout(&full);
        let whole = ran(&full)
            .then(|| parse_orca_terminal_list(&all))
            .flatten()
            .filter(|_| parse_orca_truncated_total(&all).is_none());
        return match whole {
            Some(all) => OrcaListing {
                entries: all,
                complete,
                failed: None,
            },
            None => OrcaListing {
                entries: entries.unwrap_or_default(),
                complete: false,
                failed: None,
            },
        };
    }
    OrcaListing {
        entries: entries.unwrap_or_default(),
        complete,
        failed: None,
    }
}

/// Listed terminals as results, each placed by [`orca_found_session`] and
/// carrying the session it was opened for.
fn orca_found(
    entries: Vec<OrcaTerminalEntry>,
    cwd: Option<&str>,
    remembered: impl FnOnce() -> Vec<SessionPane>,
) -> Vec<FoundSession> {
    if entries.is_empty() {
        return Vec::new();
    }
    let remembered = remembered();
    entries
        .into_iter()
        .map(|entry| {
            let found = orca_found_session(entry, cwd);
            let session_id = found
                .handle
                .as_ref()
                .and_then(|h| h.as_deref())
                .and_then(|h| session_of_pane(&remembered, h, |r| same_path(&r.cwd, &found.cwd)));
            FoundSession {
                session_id: Some(session_id),
                ..found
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
    terminals: &[OrcaTerminalEntry],
    bound: Option<&str>,
    harness: Option<&str>,
) -> Result<String, NoOrcaHandle> {
    if let Some(b) = bound {
        return if terminals
            .iter()
            .any(|t| t.handle.as_deref() == Some(b) && t.writable)
        {
            Ok(b.to_string())
        } else {
            Err(NoOrcaHandle::BoundGone)
        };
    }
    let matches: Vec<&OrcaTerminalEntry> = terminals
        .iter()
        .filter(|t| {
            t.alive
                && t.writable
                && t.handle.as_deref().is_some_and(|h| !h.is_empty())
                && (harness.is_none() || t.harness.as_deref() == harness)
        })
        .collect();
    match matches.as_slice() {
        [one] => one.handle.clone().ok_or(NoOrcaHandle::Agents(1)),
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

    /// Close, interrupt and retitle: a session whose terminal was never
    /// remembered is left alone.
    fn run_on_bound_terminal(&self, query: &FindQuery, argv: impl Fn(&str) -> Vec<String>) -> bool {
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
    fn retitle_part(&self) -> Option<&dyn RetitlePart> {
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
        // `orca_create_argv` opens a plain shell for an empty argv; the host
        // launches a command, as every other host does, so a session id is
        // never bound to a shell that runs none.
        if req.argv.is_empty() {
            return Err(HostError::new(HostErrorKind::EmptyArgv, "empty argv"));
        }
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
                &orca_send_argv(&handle, &req.text, None),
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
            Some(r) => delivery(&r),
            None => SendReceipt::REFUSED,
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
                    .filter(|t| t.handle.as_deref() == Some(&bound))
                    .collect();
                orca_found(own, Some(&query.cwd), || {
                    vec![SessionPane {
                        session_id: session_id.clone(),
                        pane: bound.clone(),
                        cwd: query.cwd.clone(),
                    }]
                })
            }
            _ => orca_found(found, Some(&query.cwd), || {
                remembered_session_panes(&self.registry_dir)
            }),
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
            sessions: orca_found(terminals, None, || {
                remembered_session_panes(&self.registry_dir)
            }),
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
        let handle = match pick_orca_handle(&listing.entries, bound.as_deref(), None) {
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
        self.run_on_bound_terminal(query, |handle| orca_close_argv(handle, false))
    }
}

impl InterruptPart for OrcaHost {
    fn interrupt(&self, query: &FindQuery) -> bool {
        self.run_on_bound_terminal(query, orca_interrupt_argv)
    }
}

impl RetitlePart for OrcaHost {
    fn retitle(&self, query: &FindQuery, title: &str) -> bool {
        let line = one_line(title);
        !line.is_empty() && self.run_on_bound_terminal(query, |h| orca_rename_argv(h, &line))
    }
}
