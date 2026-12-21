//! The Tauri plugin: `plugin:terminal|<op>` for every [`SessionHost`] operation.
//!
//! `attach` returns the [`crate::wire`] reply as a raw response, then sends
//! each frame on a [`Channel`] of [`InvokeResponseBody::Raw`], which skips the
//! JSON path Tauri events take. `write` is a raw-body invoke addressed by an
//! `id` header and an optional `attachment` header. Other arguments are camelCase JSON.

use std::sync::Arc;

use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, State};

use crate::wire::encode_attach_reply;
use crate::{
    AttachmentId, Delivery, Frame, FrameSink, HostError, Profile, SessionHost, SessionId,
    SessionInfo, SpawnRequest, Stats,
};

struct TerminalState(Arc<dyn SessionHost>);

/// What a command reports on failure: the error's text.
#[derive(Debug, Serialize)]
#[serde(transparent)]
pub struct CommandError(String);

impl From<HostError> for CommandError {
    fn from(e: HostError) -> Self {
        Self(e.to_string())
    }
}

/// A failed send means the page is gone.
struct ChannelSink(Channel<InvokeResponseBody>);

impl FrameSink for ChannelSink {
    fn send(&self, frame: &Frame) -> Delivery {
        match self.0.send(InvokeResponseBody::Raw(frame.encode())) {
            Ok(()) => Delivery::Sent,
            Err(_) => Delivery::Closed,
        }
    }
}

#[tauri::command]
async fn profiles(state: State<'_, TerminalState>) -> Result<Vec<Profile>, CommandError> {
    Ok(state.0.profiles())
}

#[tauri::command]
async fn spawn(
    state: State<'_, TerminalState>,
    request: SpawnRequest,
) -> Result<SessionInfo, CommandError> {
    let host = Arc::clone(&state.0);
    // Opening a PTY and forking is blocking work; keep it off the runtime's workers.
    tauri::async_runtime::spawn_blocking(move || host.spawn(request))
        .await
        .map_err(|e| CommandError(e.to_string()))?
        .map_err(Into::into)
}

#[tauri::command]
async fn attach(
    state: State<'_, TerminalState>,
    id: String,
    channel: Channel<InvokeResponseBody>,
) -> Result<Response, CommandError> {
    let info = state
        .0
        .attach(&SessionId(id), Arc::new(ChannelSink(channel)))?;
    Ok(Response::new(encode_attach_reply(&info)))
}

#[tauri::command]
async fn write(state: State<'_, TerminalState>, request: Request<'_>) -> Result<(), CommandError> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err(CommandError("write takes a raw body".into()));
    };
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok());
    let id = header("id").ok_or_else(|| CommandError("write needs an `id` header".into()))?;
    let from = match header("attachment") {
        Some(v) => {
            Some(AttachmentId(v.parse().map_err(|_| {
                CommandError("`attachment` must be a number".into())
            })?))
        }
        None => None,
    };
    state.0.write(&SessionId(id.to_owned()), from, data)?;
    Ok(())
}

#[tauri::command]
async fn resize(
    state: State<'_, TerminalState>,
    id: String,
    attachment_id: u64,
    cols: u16,
    rows: u16,
) -> Result<(), CommandError> {
    Ok(state
        .0
        .resize(&SessionId(id), AttachmentId(attachment_id), cols, rows)?)
}

#[tauri::command]
async fn focus(
    state: State<'_, TerminalState>,
    id: String,
    attachment_id: u64,
) -> Result<(), CommandError> {
    Ok(state.0.focus(&SessionId(id), AttachmentId(attachment_id))?)
}

#[tauri::command]
async fn ack(
    state: State<'_, TerminalState>,
    id: String,
    attachment_id: u64,
    bytes: u64,
) -> Result<(), CommandError> {
    Ok(state
        .0
        .ack(&SessionId(id), AttachmentId(attachment_id), bytes)?)
}

#[tauri::command]
async fn detach(
    state: State<'_, TerminalState>,
    id: String,
    attachment_id: u64,
) -> Result<(), CommandError> {
    Ok(state
        .0
        .detach(&SessionId(id), AttachmentId(attachment_id))?)
}

#[tauri::command]
async fn kill(
    state: State<'_, TerminalState>,
    id: String,
    signal: Option<i32>,
) -> Result<(), CommandError> {
    Ok(state.0.kill(&SessionId(id), signal)?)
}

#[tauri::command]
async fn list(state: State<'_, TerminalState>) -> Result<Vec<SessionInfo>, CommandError> {
    Ok(state.0.list())
}

#[tauri::command]
async fn stats(state: State<'_, TerminalState>, id: String) -> Result<Stats, CommandError> {
    Ok(state.0.stats(&SessionId(id))?)
}

/// Register with `.plugin(terminal_host::ipc::init(host))` and grant
/// `terminal:default` to the windows that may use it (`capabilities/terminal.json`).
pub fn init<R: Runtime>(host: Arc<dyn SessionHost>) -> TauriPlugin<R> {
    Builder::new("terminal")
        .invoke_handler(tauri::generate_handler![
            profiles, spawn, attach, write, resize, focus, ack, detach, kill, list, stats
        ])
        .setup(move |app, _api| {
            app.manage(TerminalState(host));
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    /// The names between the first `open` and the next `close` after it in `text`.
    fn names_between(text: &str, open: &str, close: &str, quote: bool) -> BTreeSet<String> {
        let start = text.find(open).expect("open marker") + open.len();
        let end = start + text[start..].find(close).expect("close marker");
        text[start..end]
            .split(',')
            .map(|n| n.trim().trim_matches('"').to_owned())
            .filter(|n| !n.is_empty() && (!quote || !n.starts_with("//")))
            .collect()
    }

    #[test]
    fn the_registered_commands_match_the_permissions_and_the_build_script() {
        let handler = names_between(include_str!("ipc.rs"), "generate_handler![", "]", false);
        // `ipc.rs` names its own marker twice (code, then this test); the first is the code.
        let build = names_between(
            include_str!("../build.rs"),
            "COMMANDS: &[&str] = &[",
            "]",
            true,
        );
        let granted: BTreeSet<String> = names_between(
            include_str!("../permissions/default.toml"),
            "permissions = [",
            "]",
            true,
        )
        .into_iter()
        .map(|p| p.strip_prefix("allow-").expect("allow- prefix").to_owned())
        .collect();
        assert_eq!(handler, build, "ipc::init vs build.rs");
        assert_eq!(handler, granted, "ipc::init vs permissions/default.toml");
        assert_eq!(handler.len(), 11);
    }
}
