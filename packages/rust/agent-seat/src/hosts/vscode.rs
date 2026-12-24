//! VS Code, Cursor and Windsurf through the companion extension
//! (`sdlc-host`). Each window runs a private socket server and registers it;
//! this host picks the window whose workspace folder contains the cwd.
//!
//! A window is never opened unasked: when none has the cwd, `terminal` and
//! `session` fail telling the person to open it. `send` cannot know whether
//! the input was consumed, so a receipt is never acked. There is no
//! `capture` part.
//!
//! `open` carries the caller's session id and the extension binds the
//! terminal to it; `send`, `focus`, `find` and `close` pass it back, so two
//! sessions in one folder reach two terminals.
//!
//! Needs the `sdlc-host` companion extension, which is not published yet.

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use serde_json::{Map, Value};

use crate::contract::*;
use crate::harness::{command_argv, session_via_terminal};
use crate::hosts::Probe;
use crate::hosts::registry::{HostStateOptions, RegistryTrustOptions, registry_dir_of};
use crate::hosts::vscode_client::{
    NO_REPLY, PING_TIMEOUT_MS, SharedTransport, TIMED_OUT, VscodeReply, VscodeWindow, live_windows,
    socket_transport, window_for_cwd,
};
use crate::util::is_within;

/// Replaces the registry read.
pub type WindowsSource = Arc<dyn Fn() -> Vec<VscodeWindow> + Send + Sync>;

/// One terminal of a window's `list` reply.
struct ListedTerminal {
    id: String,
    cwd: String,
    session_id: Option<String>,
}

/// The terminals in a `list` reply, or `None` when the window refused or
/// the reply holds none.
fn listed_terminals(reply: &VscodeReply) -> Option<Vec<ListedTerminal>> {
    let terminals = reply.get("terminals")?.as_array()?;
    Some(
        terminals
            .iter()
            .filter_map(|t| {
                let t = t.as_object()?;
                Some(ListedTerminal {
                    id: t.get("id")?.as_str()?.to_string(),
                    cwd: t.get("cwd")?.as_str()?.to_string(),
                    session_id: t.get("sessionId").and_then(Value::as_str).map(String::from),
                })
            })
            .collect(),
    )
}

/// `alive` is "a terminal is open there"; the API cannot tell an agent from
/// a shell.
fn to_found(t: &ListedTerminal, cwd: &str) -> FoundSession {
    FoundSession {
        cwd: cwd.to_string(),
        harness: None,
        alive: true,
        last_output_at: None,
        handle: Some(Some(t.id.clone())),
        session_id: Some(t.session_id.clone()),
        ..Default::default()
    }
}

/// A request body: `op`, then the given fields in order.
fn body(op: &str, fields: Vec<(&str, Value)>) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("op".into(), Value::String(op.into()));
    for (k, v) in fields {
        m.insert(k.into(), v);
    }
    m
}

/// The `sessionId` field, when the caller has one.
fn session_field(session_id: Option<&String>) -> Vec<(&'static str, Value)> {
    session_id
        .map(|id| vec![("sessionId", Value::String(id.clone()))])
        .unwrap_or_default()
}

/// What [`make_vscode_host`] takes.
#[derive(Clone, Default)]
pub struct VscodeOptions {
    /// Replaces the registry scan and reachability probe in `available`.
    pub available: Option<Probe>,
    /// Replaces the registry read.
    pub windows: Option<WindowsSource>,
    /// Replaces the socket transport.
    pub transport: Option<SharedTransport>,
    /// Where the extension registers its windows.
    pub state: HostStateOptions,
}

/// The VS Code host; see the module doc.
pub struct VscodeHost {
    opts: VscodeOptions,
    registry_dir: PathBuf,
    default_transport: OnceLock<SharedTransport>,
}

/// The VS Code host (also Cursor and Windsurf): opens terminals through the
/// companion extension running in the window that has the cwd open. All
/// platforms; available when a registered window answers a ping.
pub fn make_vscode_host(opts: VscodeOptions) -> VscodeHost {
    VscodeHost {
        registry_dir: registry_dir_of("vscode", &opts.state),
        opts,
        default_transport: OnceLock::new(),
    }
}

impl VscodeHost {
    fn windows(&self) -> Vec<VscodeWindow> {
        match &self.opts.windows {
            Some(f) => f(),
            None => live_windows(&self.registry_dir, None, &RegistryTrustOptions::default()),
        }
    }

    fn transport(&self) -> SharedTransport {
        self.opts.transport.clone().unwrap_or_else(|| {
            self.default_transport
                .get_or_init(|| Arc::new(socket_transport()))
                .clone()
        })
    }

    fn call(&self, w: &VscodeWindow, body: &Map<String, Value>) -> VscodeReply {
        self.transport().request(w, body, None)
    }
}

impl Host for VscodeHost {
    fn name(&self) -> HostName {
        HostName::Vscode
    }
    fn platforms(&self) -> Platforms {
        Platforms::All
    }
    fn available(&self) -> bool {
        if let Some(f) = &self.opts.available {
            return f();
        }
        let send = self.transport();
        // Windows are pinged one after another, each on a short limit.
        self.windows().iter().any(|w| {
            send.request(w, &body("ping", vec![]), Some(PING_TIMEOUT_MS))
                .is_ok()
        })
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
}

impl TerminalPart for VscodeHost {
    fn terminal(&self, req: &CommandRequest) -> Result<i32, HostError> {
        let windows = self.windows();
        let Some(w) = window_for_cwd(&windows, &req.cwd) else {
            return Err(HostError::new(
                HostErrorKind::NoWorkspace,
                format!(
                    "no VS Code window has {} open — open it, with the sdlc-host extension installed",
                    req.cwd
                ),
            ));
        };
        let argv = command_argv(req, &Platform::current())?;
        let mut fields = vec![
            ("cwd", Value::String(req.cwd.clone())),
            ("title", Value::String(req.title.clone())),
            (
                "argv",
                Value::Array(argv.into_iter().map(Value::String).collect()),
            ),
        ];
        fields.extend(session_field(req.session_id.as_ref()));
        match self.call(w, &body("open", fields)) {
            VscodeReply::Ok(_) => Ok(0),
            VscodeReply::Err(e) => Err(HostError::new(
                HostErrorKind::Refused,
                format!("vscode window ({}, pid {}) refused open: {e}", w.app, w.pid),
            )),
        }
    }
}

impl SessionPart for VscodeHost {
    fn session(&self, req: &SessionRequest) -> Result<SessionLaunch, HostError> {
        session_via_terminal(self, HostName::Vscode, req)
    }
}

impl SendPart for VscodeHost {
    fn send(&self, req: &SendRequest) -> SendReceipt {
        let windows = self.windows();
        let Some(w) = window_for_cwd(&windows, &req.cwd) else {
            return SendReceipt::REFUSED;
        };
        let mut fields = vec![
            ("cwd", Value::String(req.cwd.clone())),
            ("text", Value::String(req.text.clone())),
        ];
        fields.extend(session_field(req.session_id.as_ref()));
        let reply = self.call(w, &body("send", fields));
        // The extension may act on a request it has not answered.
        if matches!(&reply, VscodeReply::Err(e) if e == TIMED_OUT || e == NO_REPLY) {
            return SendReceipt::UNCERTAIN;
        }
        SendReceipt::sent_if(reply.flag("accepted"))
    }
}

impl FindPart for VscodeHost {
    fn find(&self, query: &FindQuery) -> Vec<FoundSession> {
        let windows = self.windows();
        let Some(w) = window_for_cwd(&windows, &query.cwd) else {
            return Vec::new();
        };
        let listed = listed_terminals(&self.call(w, &body("list", vec![]))).unwrap_or_default();
        matching(query, &listed)
    }
}

/// The listed terminals a query addresses, as `find` returns them.
fn matching(query: &FindQuery, listed: &[ListedTerminal]) -> Vec<FoundSession> {
    let mut found = Vec::new();
    let mut of_session = Vec::new();
    for t in listed {
        if !is_within(&t.cwd, &query.cwd) {
            continue;
        }
        // Bound to another session: not the one asked about.
        if let (Some(bound), Some(asked)) = (&t.session_id, &query.session_id)
            && bound != asked
        {
            continue;
        }
        let session = to_found(t, &query.cwd);
        if t.session_id.is_some() {
            of_session.push(session.clone());
        }
        found.push(session);
    }
    // The session's own terminal when there is one; else those at the cwd.
    if query.session_id.is_some() && !of_session.is_empty() {
        of_session
    } else {
        found
    }
}

impl ListPart for VscodeHost {
    fn list(&self) -> SessionListing {
        // A window that does not answer may hide terminals.
        let mut sessions = Vec::new();
        let mut complete = true;
        for w in self.windows() {
            match listed_terminals(&self.call(&w, &body("list", vec![]))) {
                None => complete = false,
                Some(ts) => sessions.extend(ts.iter().map(|t| to_found(t, &t.cwd))),
            }
        }
        SessionListing { sessions, complete }
    }
}

/// A reply that is not ok does not say whether the window was reached or
/// the extension refused, so both focus calls give it the same reason.
fn no_answer(error: &str) -> FocusFailure {
    FocusFailure::new(
        FocusFailureKind::HostUnavailable,
        "The VS Code window did not answer the request.",
    )
    .with_detail(Some(error.to_string()))
}

impl FocusAttempt for VscodeHost {
    fn attempt_focus(&self, query: &FindQuery, act: bool) -> FocusResult {
        let windows = self.windows();
        let Some(w) = window_for_cwd(&windows, &query.cwd) else {
            return Err(FocusFailure::new(
                FocusFailureKind::HostUnavailable,
                format!("No VS Code window has {} open.", query.cwd),
            ));
        };
        let reply = if act {
            let mut fields = vec![("cwd", Value::String(query.cwd.clone()))];
            fields.extend(session_field(query.session_id.as_ref()));
            self.call(w, &body("focus", fields))
        } else {
            self.call(w, &body("list", vec![]))
        };
        if let VscodeReply::Err(error) = &reply {
            return Err(no_answer(error));
        }
        let found = if act {
            reply.flag("focused")
        } else {
            // The terminals `find` reports, by the same rule: the extension
            // applies its own when it brings one forward.
            !matching(query, &listed_terminals(&reply).unwrap_or_default()).is_empty()
        };
        if found {
            Ok(())
        } else {
            Err(FocusFailure::no_session(query, None))
        }
    }
}

impl ClosePart for VscodeHost {
    fn close(&self, query: &FindQuery) -> bool {
        let windows = self.windows();
        let Some(w) = window_for_cwd(&windows, &query.cwd) else {
            return false;
        };
        let mut fields = vec![("cwd", Value::String(query.cwd.clone()))];
        fields.extend(session_field(query.session_id.as_ref()));
        self.call(w, &body("close", fields)).flag("closed")
    }
}
