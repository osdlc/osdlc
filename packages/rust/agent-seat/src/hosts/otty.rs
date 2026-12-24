//! Otty (macOS only): a tab on the cwd running a command, found again by a
//! tag in its title: derived from the caller's session id when the launch
//! has one, else from the cwd.
//!
//! Otty's control CLI needs the running app; without it every command exits
//! nonzero, so send, find, focus and capture treat any nonzero exit as "no
//! session" and never fail.
//!
//! A pane matches when a cwd-like field equals the cwd or any string field
//! contains [`otty_tag`], which `terminal` appends to the tab title. A query
//! with a session id matches by the id's tag alone (or, for a tab opened
//! before ids were tagged, the cwd's tag), never by a bare cwd field. `send`
//! goes only to a tagged pane showing an agent in the foreground (the tag
//! stays in the title after the agent exits and the tab holds a plain shell),
//! and only when exactly one is left.

use command_seam::{failure_text, ran};
use detect_harness::{BUILTIN_HARNESSES, HARNESS_ALIASES};
use serde_json::{Map, Value};

use crate::contract::*;
use crate::harness::{command_line, session_via_terminal};
use crate::hosts::{
    FocusReader, Probe, Runner, delivery, focus_move, opts, quiet_run, resolve_runner, run, strs,
};
use crate::util::{js_number, on_path, parse_json, session_id_slug, short_hash};

/// The tag appended to the tab title so a later `find` can match it:
/// `[sd-i-<slug>]` for a session id ([`session_id_slug`]), else
/// `[sd-<hash>]` for the cwd.
pub fn otty_tag(cwd: &str, session_id: Option<&str>) -> String {
    match session_id {
        Some(id) => format!("[sd-i-{}]", session_id_slug(id, 8)),
        None => format!("[sd-{}]", short_hash(cwd, 12)),
    }
}

/// Argv for `otty tab new`.
///
/// # Errors
/// The errors of [`command_line`].
pub fn otty_create_argv(req: &CommandRequest) -> Result<Vec<String>, HostError> {
    let mut argv = strs(["tab", "new", "--cwd"]);
    argv.push(req.cwd.clone());
    argv.push("--command".into());
    argv.push(command_line(req, &Platform::current())?);
    argv.push("--title".into());
    argv.push(format!(
        "{} {}",
        req.title,
        otty_tag(&req.cwd, req.session_id.as_deref())
    ));
    argv.extend(strs(["--no-focus", "--json"]));
    Ok(argv)
}

/// Argv for `otty pane list --json`.
pub fn otty_list_argv() -> Vec<String> {
    strs(["pane", "list", "--json"])
}

/// Argv for `otty pane send-keys`: the text pasted bracketed, then a
/// separate `key:Enter` part.
pub fn otty_send_argv(pane_id: &str, text: &str) -> Vec<String> {
    let mut argv = strs(["pane", "send-keys", "--pane"]);
    argv.extend([
        pane_id.to_string(),
        "--bracketed-paste".into(),
        "--".into(),
        text.to_string(),
        "key:Enter".into(),
    ]);
    argv
}

/// Argv for `otty pane focus`.
pub fn otty_focus_argv(pane_id: &str) -> Vec<String> {
    vec!["pane".into(), "focus".into(), pane_id.into()]
}

/// Argv for `otty pane capture`.
pub fn otty_capture_argv(pane_id: &str) -> Vec<String> {
    vec![
        "pane".into(),
        "capture".into(),
        "--pane".into(),
        pane_id.into(),
    ]
}

/// Argv for `otty pane close`; `--yes` skips the prompt.
pub fn otty_close_argv(pane_id: &str) -> Vec<String> {
    vec![
        "pane".into(),
        "close".into(),
        "--pane".into(),
        pane_id.into(),
        "--yes".into(),
    ]
}

const CWD_KEYS: [&str; 3] = ["cwd", "working_directory", "current_directory"];
const PROCESS_KEYS: [&str; 5] = [
    "foreground_process",
    "process",
    "running_command",
    "command",
    "agent",
];

fn is_agent_bin(name: &str) -> bool {
    BUILTIN_HARNESSES.iter().any(|h| h.as_str() == name)
        || HARNESS_ALIASES.iter().any(|(alias, _)| *alias == name)
}

fn is_assignment(word: &str) -> bool {
    let Some((name, _)) = word.split_once('=') else {
        return false;
    };
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Whether the pane entry names a known agent as its foreground process.
fn shows_agent(entry: &Map<String, Value>) -> bool {
    PROCESS_KEYS.iter().any(|k| {
        let Some(v) = entry.get(*k).and_then(Value::as_str) else {
            return false;
        };
        // The command a launch typed may start with `env` and `K=V` words.
        let program = v
            .split_whitespace()
            .find(|w| *w != "env" && !is_assignment(w))
            .unwrap_or("");
        is_agent_bin(program.rsplit(['/', '\\']).next().unwrap_or(""))
    })
}

/// How [`parse_otty_panes`] picks.
#[derive(Debug, Clone, Default)]
pub struct OttyPick {
    /// Drop the panes matched by a cwd field alone.
    pub tagged_only: bool,
    /// Keep only panes whose foreground process is a known agent.
    pub agent_only: bool,
    /// The caller's session id.
    pub session_id: Option<String>,
    /// With a session id, only its own tab: never the cwd-tagged fallback.
    pub id_only: bool,
}

/// The pane ids in `otty pane list --json` that belong to `cwd`: a bare
/// array or `{panes: [...]}` of objects with an `id` (or `pane_id`).
/// Unparseable output is empty.
pub fn parse_otty_panes(stdout: &str, cwd: &str, pick: &OttyPick) -> Vec<String> {
    let parsed = parse_json(stdout);
    let entries = match &parsed {
        Some(Value::Array(a)) => a,
        Some(Value::Object(o)) => match o.get("panes") {
            Some(Value::Array(a)) => a,
            _ => return Vec::new(),
        },
        _ => return Vec::new(),
    };
    let cwd_tag = otty_tag(cwd, None);
    let id_tag = pick.session_id.as_deref().map(|id| otty_tag(cwd, Some(id)));
    let mut by_id_tag = Vec::new();
    let mut by_cwd_tag = Vec::new();
    let mut by_bare_cwd = Vec::new();
    for entry in entries {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let id_value = match entry.get("id") {
            Some(Value::Null) | None => entry.get("pane_id"),
            some => some,
        };
        let id = match id_value {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => js_number(n),
            _ => continue,
        };
        if pick.agent_only && !shows_agent(entry) {
            continue;
        }
        let tagged = |tag: &str| {
            entry
                .values()
                .any(|v| v.as_str().is_some_and(|s| s.contains(tag)))
        };
        if id_tag.as_deref().is_some_and(tagged) {
            by_id_tag.push(id);
        } else if tagged(&cwd_tag) {
            by_cwd_tag.push(id);
        } else if CWD_KEYS
            .iter()
            .any(|k| entry.get(*k).and_then(Value::as_str) == Some(cwd))
        {
            by_bare_cwd.push(id);
        }
    }
    // With a session id: its own tab, else (a tab opened before ids were
    // tagged) the cwd's tag. A bare cwd field never counts there.
    if id_tag.is_some() {
        return if !by_id_tag.is_empty() || pick.id_only {
            by_id_tag
        } else {
            by_cwd_tag
        };
    }
    if pick.tagged_only {
        by_cwd_tag
    } else {
        by_cwd_tag.extend(by_bare_cwd);
        by_cwd_tag
    }
}

/// What [`make_otty_host`] takes.
#[derive(Clone, Default)]
pub struct OttyOptions {
    /// Runs `otty`.
    pub runner: Option<Runner>,
    /// Replaces the availability check.
    pub available: Option<Probe>,
}

/// The Otty host; see the module doc.
pub struct OttyHost {
    opts: OttyOptions,
}

/// The Otty host: opens tabs in the Otty app through `otty` on `PATH`; the
/// app must be running. macOS only. Keeps no state of its own.
pub fn make_otty_host(opts: OttyOptions) -> OttyHost {
    OttyHost { opts }
}

impl OttyHost {
    fn runner(&self) -> Runner {
        resolve_runner("otty", self.opts.runner.as_ref())
    }

    /// `pane list --json` output for `cwd`, or `None`.
    fn list_output(&self, cwd: &str) -> Option<String> {
        quiet_run(&*self.runner(), &otty_list_argv(), &opts(cwd, 10_000))
    }

    /// The panes for the query, in listed order.
    fn resolve_panes(&self, target: &FindQuery, mut pick: OttyPick) -> Vec<String> {
        pick.session_id.clone_from(&target.session_id);
        self.list_output(&target.cwd)
            .map(|out| parse_otty_panes(&out, &target.cwd, &pick))
            .unwrap_or_default()
    }
}

impl Host for OttyHost {
    fn name(&self) -> HostName {
        HostName::Otty
    }
    fn platforms(&self) -> Platforms {
        Platforms::Only(vec![Platform::Darwin])
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        supports_platform(self, &Platform::current()) && on_path("otty")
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
}

impl TerminalPart for OttyHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let res = run(
            &*self.runner(),
            &otty_create_argv(req)?,
            &opts(&req.cwd, 60_000),
        );
        if !ran(&res) {
            return Err(HostError::launch(format!(
                "otty tab new failed: {}",
                failure_text(&res)
            )));
        }
        Ok(0)
    }
}

impl SessionPart for OttyHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Otty, req)
    }
}

impl SendPart for OttyHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        // Otty has no delivery confirmation. Only a tagged tab that shows an
        // agent, and only when exactly one is left.
        let pick = OttyPick {
            tagged_only: true,
            agent_only: true,
            ..OttyPick::default()
        };
        let panes = self.resolve_panes(&req.query(), pick);
        let [pane] = panes.as_slice() else {
            return SendReceipt::REFUSED;
        };
        let res = run(
            &*self.runner(),
            &otty_send_argv(pane, &req.text),
            &opts(&req.cwd, 15_000),
        );
        delivery(&res)
    }
}

impl FindPart for OttyHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let Some(out) = self.list_output(&query.cwd) else {
            return Vec::new();
        };
        // A pane is alive only while it shows an agent in the foreground.
        let agent_pane = parse_otty_panes(
            &out,
            &query.cwd,
            &OttyPick {
                agent_only: true,
                session_id: query.session_id.clone(),
                ..OttyPick::default()
            },
        )
        .into_iter()
        .next();
        let alive = agent_pane.is_some();
        let pane = agent_pane.or_else(|| {
            parse_otty_panes(
                &out,
                &query.cwd,
                &OttyPick {
                    session_id: query.session_id.clone(),
                    ..OttyPick::default()
                },
            )
            .into_iter()
            .next()
        });
        let Some(pane) = pane else {
            return Vec::new();
        };
        vec![FoundSession {
            cwd: query.cwd.clone(),
            harness: None,
            alive,
            last_output_at: None,
            handle: Some(Some(pane)),
            session_id: None,
            ..Default::default()
        }]
    }
}

impl FocusAttempt for OttyHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        let runner = self.runner();
        let lookup = FocusReader::new("otty", runner.clone());
        let Some(out) = lookup.read(&otty_list_argv(), &opts(&query.cwd, 10_000)) else {
            return Err(lookup.failure_or("otty gave no pane list."));
        };
        let pick = OttyPick {
            session_id: query.session_id.clone(),
            ..OttyPick::default()
        };
        let Some(pane) = parse_otty_panes(&out, &query.cwd, &pick).into_iter().next() else {
            return Err(FocusFailure::no_session(query, None));
        };
        if !act {
            return Ok(());
        }
        focus_move(
            "otty",
            &*runner,
            &otty_focus_argv(&pane),
            &opts(&query.cwd, 10_000),
        )
    }
}

impl CapturePart for OttyHost {
    fn capture(&self, query: &FindQuery) -> Option<String> {
        let panes = self.resolve_panes(query, OttyPick::default());
        let pane = panes.first()?;
        quiet_run(
            &*self.runner(),
            &otty_capture_argv(pane),
            &opts(&query.cwd, 10_000),
        )
    }
}

impl ClosePart for OttyHost {
    fn close(&self, query: &FindQuery) -> bool {
        // With a session id only that session's own tab closes; without one,
        // only when exactly one tab carries the cwd's tag.
        let Some(out) = self.list_output(&query.cwd) else {
            return false;
        };
        let panes = parse_otty_panes(
            &out,
            &query.cwd,
            &OttyPick {
                tagged_only: true,
                id_only: true,
                session_id: query.session_id.clone(),
                ..OttyPick::default()
            },
        );
        let pane = if query.session_id.is_some() || panes.len() == 1 {
            panes.first()
        } else {
            None
        };
        let Some(pane) = pane else {
            return false;
        };
        quiet_run(
            &*self.runner(),
            &otty_close_argv(pane),
            &opts(&query.cwd, 10_000),
        )
        .is_some()
    }
}
