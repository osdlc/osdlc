//! The caller's side of the companion extension (`sdlc-host`) protocol. The
//! wire types are restated here, not imported, so this crate does not
//! depend on the extension.
//!
//! A request is one JSON line `{id, token, ...body}` written to the window's
//! private socket (a Unix socket, or a named pipe on Windows); the reply is
//! the first line the window writes back. The TypeScript twin runs this
//! exchange in a one-shot `node -e` child, because its host contract is
//! synchronous and a Node socket is not; Rust blocks on the socket directly,
//! so it needs no runtime on `PATH`.
//!
//! Needs the `sdlc-host` companion extension, which is not published yet.

use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::path::Path;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::hosts::registry::{RegistryTrustOptions, deepest_containing, read_host_registry};
use crate::util::{as_integer, parse_json, pid_alive};

/// One window's registry entry, as the extension wrote it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VscodeWindow {
    /// The window's process id.
    pub pid: i64,
    /// The app (`vscode`, `cursor`, ...); `unknown` when not given.
    pub app: String,
    /// The socket path (or pipe name).
    pub endpoint: String,
    /// The per-window token every request carries.
    pub token: String,
    /// The workspace folders open in the window.
    pub folders: Vec<String>,
    /// ISO start time; empty when not given.
    pub started_at: String,
}

/// A reply from the window: its result object, or the error it sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VscodeReply {
    /// `{ok: true, result}`.
    Ok(Map<String, Value>),
    /// `{ok: false, error}`.
    Err(String),
}

impl VscodeReply {
    /// Whether the window answered `ok`.
    pub fn is_ok(&self) -> bool {
        matches!(self, VscodeReply::Ok(_))
    }

    /// `result[key]` of an ok reply.
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            VscodeReply::Ok(result) => result.get(key),
            VscodeReply::Err(_) => None,
        }
    }

    /// Whether the reply is ok and `result[key]` is `true`.
    pub fn flag(&self, key: &str) -> bool {
        self.get(key) == Some(&Value::Bool(true))
    }
}

/// The transport: one request body in, one reply out. Tests substitute a
/// fake; any matching closure is one.
pub trait VscodeTransport: Send + Sync {
    /// Sends `body` to `window`; `timeout_ms` defaults to the request limit.
    fn request(
        &self,
        window: &VscodeWindow,
        body: &Map<String, Value>,
        timeout_ms: Option<u64>,
    ) -> VscodeReply;
}

impl<F> VscodeTransport for F
where
    F: Fn(&VscodeWindow, &Map<String, Value>, Option<u64>) -> VscodeReply + Send + Sync,
{
    fn request(
        &self,
        window: &VscodeWindow,
        body: &Map<String, Value>,
        timeout_ms: Option<u64>,
    ) -> VscodeReply {
        self(window, body, timeout_ms)
    }
}

/// A transport shared by a host and its caller.
pub type SharedTransport = Arc<dyn VscodeTransport>;

/// Milliseconds one request may take.
pub const REQUEST_TIMEOUT_MS: u64 = 10_000;

/// Milliseconds a discovery ping may take: a hung window must not stall
/// host detection.
pub const PING_TIMEOUT_MS: u64 = 1_500;

/// The error of a request the window did not answer within its limit.
pub(crate) const TIMED_OUT: &str = "timed out";

/// The error of a request the window may have read, whose connection ended
/// before a whole reply line.
pub(crate) const NO_REPLY: &str = "the window closed the connection without a reply";

/// The production transport: the window's socket, blocking up to the limit.
#[derive(Debug, Clone, Copy, Default)]
pub struct SocketTransport;

/// The production transport.
pub fn socket_transport() -> SocketTransport {
    SocketTransport
}

impl VscodeTransport for SocketTransport {
    fn request(
        &self,
        window: &VscodeWindow,
        body: &Map<String, Value>,
        timeout_ms: Option<u64>,
    ) -> VscodeReply {
        let timeout = Duration::from_millis(timeout_ms.unwrap_or(REQUEST_TIMEOUT_MS));
        let mut line = Map::new();
        line.insert("id".into(), Value::String("1".into()));
        line.insert("token".into(), Value::String(window.token.clone()));
        for (k, v) in body {
            line.insert(k.clone(), v.clone());
        }
        let line = Value::Object(line).to_string();
        let endpoint = window.endpoint.clone();
        // The exchange runs on its own thread so a window that accepts and
        // never answers costs no more than the limit.
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(exchange(&endpoint, &line, timeout));
        });
        match rx.recv_timeout(timeout) {
            Ok(Ok(reply)) => parse_reply(&reply),
            // The socket's own read timeout can win the race with
            // `recv_timeout`; it reads as `WouldBlock` on macOS and
            // `TimedOut` elsewhere. Either is the same timeout.
            Ok(Err(e)) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                VscodeReply::Err(TIMED_OUT.into())
            }
            Ok(Err(e)) => VscodeReply::Err(e.to_string()),
            Err(_) => VscodeReply::Err(TIMED_OUT.into()),
        }
    }
}

/// Writes `line` to the socket at `endpoint` and reads the first reply line.
#[cfg(unix)]
fn exchange(endpoint: &str, line: &str, timeout: Duration) -> std::io::Result<String> {
    let stream = std::os::unix::net::UnixStream::connect(endpoint)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    read_reply(stream, line)
}

/// Writes `line` to the named pipe at `endpoint` and reads the first reply
/// line.
#[cfg(not(unix))]
fn exchange(endpoint: &str, line: &str, _timeout: Duration) -> std::io::Result<String> {
    let pipe = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(endpoint)?;
    read_reply(pipe, line)
}

fn read_reply<S: std::io::Read + Write>(mut stream: S, line: &str) -> std::io::Result<String> {
    stream.write_all(format!("{line}\n").as_bytes())?;
    stream.flush()?;
    // From here the window can read the whole request, and may act on it.
    let mut reply = Vec::new();
    match BufReader::new(stream).read_until(b'\n', &mut reply) {
        Ok(_) if reply.ends_with(b"\n") => Ok(String::from_utf8_lossy(&reply).into_owned()),
        // The socket's read timeout.
        Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => Err(e),
        _ => Err(std::io::Error::other(NO_REPLY)),
    }
}

/// The window's reply line as a [`VscodeReply`].
pub fn parse_reply(stdout: &str) -> VscodeReply {
    let first = stdout.trim().split('\n').next().unwrap_or("");
    let Some(Value::Object(raw)) = parse_json(first) else {
        return VscodeReply::Err("unparseable reply".into());
    };
    if raw.get("ok") == Some(&Value::Bool(true))
        && let Some(Value::Object(result)) = raw.get("result")
    {
        return VscodeReply::Ok(result.clone());
    }
    VscodeReply::Err(
        raw.get("error")
            .and_then(Value::as_str)
            .unwrap_or("request failed")
            .to_string(),
    )
}

/// One registry file's JSON as a window, or `None` when it is not one. A
/// pid that is not an integer is no live process, so such an entry is
/// dropped here.
pub fn parse_window(raw: &Value) -> Option<VscodeWindow> {
    let obj = raw.as_object()?;
    let pid = obj.get("pid")?;
    if !pid.is_number() {
        return None;
    }
    let pid = as_integer(Some(pid))?;
    let endpoint = obj.get("endpoint")?.as_str()?;
    let token = obj.get("token")?.as_str()?;
    let folders = obj
        .get("folders")?
        .as_array()?
        .iter()
        .map(|f| f.as_str().map(String::from))
        .collect::<Option<Vec<_>>>()?;
    Some(VscodeWindow {
        pid,
        endpoint: endpoint.to_string(),
        token: token.to_string(),
        folders,
        app: obj
            .get("app")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string(),
        started_at: obj
            .get("startedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    })
}

/// Registry entries whose process is alive. Unreadable or malformed files
/// are skipped, and so, on POSIX, are a file or directory another user owns
/// or can write ([`read_host_registry`]).
pub fn live_windows(
    dir: &Path,
    alive: Option<&dyn Fn(i64) -> bool>,
    trust: &RegistryTrustOptions,
) -> Vec<VscodeWindow> {
    read_host_registry(
        dir,
        parse_window,
        |w| w.pid,
        |pid| alive.map_or_else(|| pid_alive(pid), |f| f(pid)),
        trust,
    )
}

/// The window whose folder contains `cwd`: deepest folder wins, then the
/// newest window.
pub fn window_for_cwd<'a>(windows: &'a [VscodeWindow], cwd: &str) -> Option<&'a VscodeWindow> {
    deepest_containing(
        cwd,
        windows,
        |w| w.folders.as_slice(),
        |w| w.started_at.as_str(),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixListener;

    use super::*;

    fn window(endpoint: &std::path::Path) -> VscodeWindow {
        VscodeWindow {
            pid: 1,
            app: "Code".into(),
            endpoint: endpoint.to_string_lossy().into_owned(),
            token: "tok".into(),
            folders: vec!["/w".into()],
            started_at: String::new(),
        }
    }

    fn body(op: &str) -> Map<String, Value> {
        let mut body = Map::new();
        body.insert("op".into(), Value::String(op.into()));
        body
    }

    #[test]
    fn the_socket_transport_sends_one_line_and_reads_the_reply() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let path = dir.path().join("w.sock");
        let listener = UnixListener::bind(&path).expect("a socket");
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().expect("a client");
            let mut reader = BufReader::new(stream.try_clone().expect("a clone"));
            let mut line = String::new();
            reader.read_line(&mut line).expect("a line");
            let mut stream = stream;
            stream
                .write_all(b"{\"ok\":true,\"result\":{\"pong\":true}}\nmore\n")
                .expect("a reply");
            line
        });
        let reply = socket_transport().request(&window(&path), &body("ping"), Some(5_000));
        let sent = server.join().expect("the server");
        assert_eq!(
            serde_json::from_str::<Value>(&sent).expect("JSON"),
            serde_json::json!({ "id": "1", "token": "tok", "op": "ping" })
        );
        assert!(reply.is_ok(), "{reply:?}");
        assert_eq!(reply.get("pong"), Some(&Value::Bool(true)));
    }

    #[test]
    fn a_window_that_never_answers_times_out() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let path = dir.path().join("w.sock");
        let listener = UnixListener::bind(&path).expect("a socket");
        let _server = std::thread::spawn(move || {
            let held = listener.accept();
            std::thread::sleep(Duration::from_secs(2));
            drop(held);
        });
        let reply = socket_transport().request(&window(&path), &body("list"), Some(100));
        assert_eq!(reply, VscodeReply::Err(TIMED_OUT.into()));
    }

    #[test]
    fn a_window_that_closes_without_a_whole_reply_gave_none() {
        for said in ["", "{\"ok\":true,\"result\":{}}"] {
            let dir = tempfile::tempdir().expect("a temporary directory");
            let path = dir.path().join("w.sock");
            let listener = UnixListener::bind(&path).expect("a socket");
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().expect("a client");
                let mut line = String::new();
                BufReader::new(&stream)
                    .read_line(&mut line)
                    .expect("a line");
                stream.write_all(said.as_bytes()).expect("a write");
            });
            let reply = socket_transport().request(&window(&path), &body("send"), Some(5_000));
            server.join().expect("the server");
            assert_eq!(reply, VscodeReply::Err(NO_REPLY.into()), "{said:?}");
        }
    }

    #[test]
    fn a_connection_reset_after_the_request_is_no_reply() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let path = dir.path().join("w.sock");
        let listener = UnixListener::bind(&path).expect("a socket");
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("a client");
            // Closed with the rest of the line unread.
            std::io::Read::read_exact(&mut stream, &mut [0]).expect("a byte");
        });
        let reply = socket_transport().request(&window(&path), &body("send"), Some(5_000));
        server.join().expect("the server");
        assert_eq!(reply, VscodeReply::Err(NO_REPLY.into()));
    }

    #[test]
    fn a_missing_socket_is_an_error() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let reply =
            socket_transport().request(&window(&dir.path().join("none.sock")), &body("ping"), None);
        // Neither error that means the window may have the request.
        assert!(
            matches!(&reply, VscodeReply::Err(e) if e != TIMED_OUT && e != NO_REPLY),
            "{reply:?}"
        );
    }
}
