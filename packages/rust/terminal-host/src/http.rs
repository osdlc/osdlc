//! The HTTP adapter: an axum router at `/api/terminal/<op>` and a binary
//! WebSocket per attachment.
//!
//! Control calls are `POST`, with a JSON body when they take arguments, except
//! `write` (raw body; `id` and optional `attachment` in the query).
//! `GET /api/terminal/attach?id=` upgrades to a WebSocket that is the
//! attachment: first the [`crate::wire`] reply, then one [`Frame`] per server
//! message; the client sends `Input`, `Resize` and `Ack` frames. Closing the
//! socket detaches.
//!
//! # Who may call
//!
//! A [`TerminalHttp`] is built in one of two modes.
//!
//! **Token mode** ([`TerminalHttp::new`]) is for a loopback server with no
//! web-access guard in front. Every request must pass, in order:
//!
//! 1. The peer is loopback (`ConnectInfo<SocketAddr>`; a server wired without
//!    it fails closed), else 403.
//! 2. `Host` names a local authority, else 403. This stops DNS rebinding.
//! 3. An `Origin`, when present, is local ([`web_access::is_local_origin`]),
//!    else 403. A plain `fetch` or a non-browser caller may send none, so this
//!    is defence in depth; the token is the real gate.
//! 4. The per-boot token, in the `x-terminal-token` header or, on `attach`
//!    only, a `token` query parameter (a browser WebSocket cannot set headers),
//!    compares equal in constant time, else 401.
//!
//! The optional `GET /api/terminal/token` ([`TerminalHttp::expose_token`]) needs no token, since
//! it is how a page learns it. It passes checks 1 to 3 with an `Origin` held to the listed origins;
//! the token alone opens a shell, so enabling the endpoint trusts those origins with a shell.
//!
//! **Guarded mode** ([`TerminalHttp::guarded`]) is for routes behind the
//! web-access guard, which has authenticated the request and stored an
//! [`AccessContext`] and a [`Grant`]. No terminal token, no loopback
//! requirement. A request must:
//!
//! 1. carry both extensions, else 403 (missing means mounted without the guard);
//! 2. satisfy `admit(context, grant)`, else 403;
//! 3. when it sends an `Origin`, match the `Host` authority
//!    ([`web_access::origin_matches_host`], or
//!    [`web_access::origin_matches_public_host`] for a
//!    [`web_access::PublicHost`] or [`web_access::OverTls`] request), else 403. The guard lets a desktop
//!    webview's own origin upgrade and does not check a plain GET; this keeps
//!    every terminal request same-origin.
//!
//! In guarded mode the token endpoint is a 404, which tells a page its mode.
//!
//! # Who is here
//!
//! A browser that may use the terminal can attach to any session, the desktop's
//! own included. [`TerminalHttp::attachments`] lists the ones attached over HTTP
//! now, and [`TerminalHttp::on_activity`] is told as they come and go, so an app
//! can show it.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Query, Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use tokio::runtime::RuntimeFlavor;
use tokio::sync::mpsc;
use tokio::task::{JoinHandle, spawn_blocking};
use web_access::{AccessContext, Grant};

use crate::wire::encode_attach_reply;
use crate::{
    AttachInfo, AttachmentId, Body, Delivery, Frame, FrameSink, HostError, SessionHost, SessionId,
    SpawnRequest,
};

/// The header a caller presents the token in.
pub const TOKEN_HEADER: &str = "x-terminal-token";

/// Frames queued for one socket; a full queue is [`Delivery::Lagging`].
const QUEUE_FRAMES: usize = 1024;

/// Input queued behind a write that blocks; more closes the socket.
const INPUT_MAX: usize = 64 * 1024 * 1024;

/// Why the socket closes on a frame a client may not send.
const BAD_FRAME: &str = "bad terminal frame";

/// Decides whether a request the web-access guard admitted may use the
/// terminal. See [`TerminalHttp::guarded`].
pub type Admit = Arc<dyn Fn(AccessContext, Grant) -> bool + Send + Sync>;

/// A session's view over HTTP: who is attached, to what, since when.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct HttpAttachment {
    /// The session it draws and types into.
    pub session: SessionId,
    /// Pass it with `session` to [`SessionHost::detach`] to cut this view off.
    pub attachment: AttachmentId,
    /// The client's address, or a reverse proxy's when one is in front. `None`
    /// when the server was wired without `ConnectInfo`.
    pub peer: Option<SocketAddr>,
    /// Loopback or beyond, as the web-access guard found it, or from `peer`
    /// in token mode.
    pub context: AccessContext,
    /// Milliseconds since the Unix epoch.
    pub since: u64,
}

/// What a client over HTTP did; see [`TerminalHttp::on_activity`].
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum HttpActivity {
    /// Started a session. A client that draws it attaches next, so an app that
    /// shows one notice for each view needs only [`HttpActivity::Attached`].
    Spawned {
        /// The new session.
        session: SessionId,
        /// As [`HttpAttachment::peer`].
        peer: Option<SocketAddr>,
        /// As [`HttpAttachment::context`].
        context: AccessContext,
    },
    /// Attached to a session, its own or another's.
    Attached(HttpAttachment),
    /// Left, was detached, or its session was forgotten.
    Detached(HttpAttachment),
}

type OnActivity = Arc<dyn Fn(&HttpActivity) + Send + Sync>;

/// The attachments made over HTTP that are still open, in order.
#[derive(Default)]
struct Attached(Mutex<Vec<HttpAttachment>>);

impl Attached {
    fn list(&self) -> std::sync::MutexGuard<'_, Vec<HttpAttachment>> {
        self.0.lock().expect("attachments lock")
    }
}

/// Who sent a request: the peer address and the context.
struct Client {
    peer: Option<SocketAddr>,
    context: AccessContext,
}

impl<S: Sync> axum::extract::FromRequestParts<S> for Client {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        _: &S,
    ) -> Result<Self, Self::Rejection> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(peer)| *peer);
        let context = parts
            .extensions
            .get::<AccessContext>()
            .copied()
            .unwrap_or_else(|| AccessContext::from_peer(peer));
        Ok(Self { peer, context })
    }
}

/// A terminal host plus its router's guard: a per-boot token or the web-access
/// guard's verdict. Build one only where browser access is wanted.
#[derive(Clone)]
pub struct TerminalHttp {
    host: Arc<dyn SessionHost>,
    /// `None` in guarded mode.
    token: Option<Arc<str>>,
    admit: Option<Admit>,
    expose_token: bool,
    token_origins: Arc<[String]>,
    attached: Arc<Attached>,
    on_activity: Option<OnActivity>,
}

impl TerminalHttp {
    /// `token` is the per-boot secret; mint it with [`web_access::Token::mint`].
    pub fn new(host: Arc<dyn SessionHost>, token: String) -> Self {
        Self {
            host,
            token: Some(token.into()),
            admit: None,
            expose_token: false,
            token_origins: Arc::from([]),
            attached: Arc::default(),
            on_activity: None,
        }
    }

    /// Guarded mode. Mount the router inside the web-access guard; `admit` then
    /// decides from the [`AccessContext`] and [`Grant`] it stored. See the module docs.
    pub fn guarded(
        host: Arc<dyn SessionHost>,
        admit: impl Fn(AccessContext, Grant) -> bool + Send + Sync + 'static,
    ) -> Self {
        Self {
            host,
            token: None,
            admit: Some(Arc::new(admit)),
            expose_token: false,
            token_origins: Arc::from([]),
            attached: Arc::default(),
            on_activity: None,
        }
    }

    /// Also serves `GET /api/terminal/token` (`{"token": ...}`) for a page with no other way to
    /// get the per-boot token; see the module docs. An `Origin`, if sent, must be one of `origins`
    /// exactly (e.g. `http://localhost:16006`). Off by default, so a host that delivers the token
    /// another way adds no second reader. No effect in guarded mode.
    #[must_use]
    pub fn expose_token(mut self, origins: impl IntoIterator<Item = String>) -> Self {
        self.expose_token = true;
        self.token_origins = origins.into_iter().collect();
        self
    }

    /// Calls `on_activity` for each session a client starts and each view it
    /// opens or closes. It runs on the server's own threads, outside every lock,
    /// so it may read [`TerminalHttp::attachments`]; keep it short, and hand slow
    /// work such as a desktop notice to another thread.
    #[must_use]
    pub fn on_activity(
        mut self,
        on_activity: impl Fn(&HttpActivity) + Send + Sync + 'static,
    ) -> Self {
        self.on_activity = Some(Arc::new(on_activity));
        self
    }

    /// The views open over HTTP now, oldest first, across every clone of this
    /// value and every router made from it. To end one, call
    /// [`SessionHost::detach`]: its socket closes. [`SessionHost::kill`] ends its
    /// session.
    #[must_use]
    pub fn attachments(&self) -> Vec<HttpAttachment> {
        self.attached.list().clone()
    }

    fn tell(&self, activity: &HttpActivity) {
        if let Some(f) = &self.on_activity {
            f(activity);
        }
    }

    /// The routes, guarded. `Router<S>` for any `S`, so it merges into a router
    /// that still lacks its own state.
    pub fn router<S: Clone + Send + Sync + 'static>(&self) -> Router<S> {
        let mut router = Router::new();
        if self.expose_token && self.token.is_some() {
            router = router.route(TOKEN_PATH, get(token));
        }
        router
            .route("/api/terminal/attach", get(attach))
            .route("/api/terminal/write", post(write))
            .route("/api/terminal/profiles", post(profiles))
            .route("/api/terminal/spawn", post(spawn))
            .route("/api/terminal/resize", post(resize))
            .route("/api/terminal/focus", post(focus))
            .route("/api/terminal/ack", post(ack))
            .route("/api/terminal/detach", post(detach))
            .route("/api/terminal/kill", post(kill))
            .route("/api/terminal/list", post(list))
            .route("/api/terminal/stats", post(stats))
            .layer(middleware::from_fn_with_state(self.clone(), guard))
            .with_state(self.clone())
    }
}

/// The one route that reads a query token; elsewhere it would leak into logs, history, `Referer`.
const ATTACH_PATH: &str = "/api/terminal/attach";

/// The optional token endpoint; see [`TerminalHttp::expose_token`].
pub const TOKEN_PATH: &str = "/api/terminal/token";

async fn token(State(t): State<TerminalHttp>) -> Json<serde_json::Value> {
    // The route exists only when a token does.
    Json(serde_json::json!({ "token": t.token.as_deref() }))
}

fn query_token(query: Option<&str>) -> Option<&str> {
    query?
        .split('&')
        .find_map(|pair| pair.strip_prefix("token="))
}

async fn guard(State(t): State<TerminalHttp>, req: Request, next: Next) -> Response {
    let Some(admit) = &t.admit else {
        return token_guard(t, req, next).await;
    };
    match check_guarded(admit, &req) {
        Ok(()) => next.run(req).await,
        Err(refusal) => (StatusCode::FORBIDDEN, refusal).into_response(),
    }
}

/// Guarded-mode rules; see the module docs. `Err` is the 403 message.
fn check_guarded(admit: &Admit, req: &Request) -> Result<(), &'static str> {
    let (Some(&context), Some(&grant)) = (
        req.extensions().get::<AccessContext>(),
        req.extensions().get::<Grant>(),
    ) else {
        return Err("terminal routes need the web-access guard");
    };
    if !admit(context, grant) {
        return Err("not permitted to use the terminal");
    }
    // The guard marks a request whose Host is a public name, and one it serves
    // over TLS. For both the page is https, and a Host without a port is on 443.
    let https = req.extensions().get::<web_access::PublicHost>().is_some()
        || req.extensions().get::<web_access::OverTls>().is_some();
    if let Some(origin) = req.headers().get(header::ORIGIN) {
        let host = req
            .headers()
            .get(header::HOST)
            .and_then(|h| h.to_str().ok());
        let same = origin.to_str().ok().zip(host).is_some_and(|(o, h)| {
            if https {
                web_access::origin_matches_public_host(o, h)
            } else {
                web_access::origin_matches_host(o, h)
            }
        });
        if !same {
            return Err("origin does not match host");
        }
    }
    Ok(())
}

async fn token_guard(t: TerminalHttp, req: Request, next: Next) -> Response {
    let Some(token) = t.token.clone() else {
        return (StatusCode::FORBIDDEN, "terminal is not available").into_response();
    };
    let loopback = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .is_some_and(|ConnectInfo(peer)| peer.ip().to_canonical().is_loopback());
    if !loopback {
        return (StatusCode::FORBIDDEN, "terminal is loopback only").into_response();
    }
    let headers = req.headers();
    let host_ok = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .is_some_and(web_access::is_local_authority);
    if !host_ok {
        return (StatusCode::FORBIDDEN, "host is not local").into_response();
    }
    if let Some(origin) = headers.get(header::ORIGIN)
        && !origin.to_str().is_ok_and(web_access::is_local_origin)
    {
        return (StatusCode::FORBIDDEN, "origin is not local").into_response();
    }
    // Only when the endpoint is mounted; otherwise the path matches no route.
    if t.expose_token && req.uri().path() == TOKEN_PATH && req.method() == axum::http::Method::GET {
        let listed = headers.get(header::ORIGIN).is_none_or(|o| {
            o.to_str()
                .is_ok_and(|o| t.token_origins.iter().any(|a| a == o))
        });
        if !listed {
            return (StatusCode::FORBIDDEN, "origin may not read the token").into_response();
        }
        return next.run(req).await;
    }
    let from_query = if req.uri().path() == ATTACH_PATH {
        query_token(req.uri().query())
    } else {
        None
    };
    let presented = headers
        .get(TOKEN_HEADER)
        .and_then(|h| h.to_str().ok())
        .or(from_query);
    // `ct_eq` returns early on unequal lengths; that leaks only the length of a
    // random per-boot secret.
    let authorised = presented.is_some_and(|p| bool::from(p.as_bytes().ct_eq(token.as_bytes())));
    if !authorised {
        return (StatusCode::UNAUTHORIZED, "terminal token required").into_response();
    }
    next.run(req).await
}

/// A [`HostError`] as a response: `{"error": text}` with a fitting status.
struct ApiError(HostError);

impl From<HostError> for ApiError {
    fn from(e: HostError) -> Self {
        Self(e)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = match self.0 {
            HostError::NoSession(_) | HostError::NoAttachment(..) | HostError::NoProfile(_) => {
                StatusCode::NOT_FOUND
            }
            HostError::NothingToSpawn => StatusCode::BAD_REQUEST,
            HostError::Refused(_) => StatusCode::FORBIDDEN,
            HostError::Pty(_) | HostError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (
            status,
            Json(serde_json::json!({ "error": self.0.to_string() })),
        )
            .into_response()
    }
}

type Reply<T> = Result<Json<T>, ApiError>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentArgs {
    id: SessionId,
    attachment_id: AttachmentId,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResizeArgs {
    id: SessionId,
    attachment_id: AttachmentId,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AckArgs {
    id: SessionId,
    attachment_id: AttachmentId,
    bytes: u64,
}

#[derive(Deserialize)]
struct KillArgs {
    id: SessionId,
    signal: Option<i32>,
}

#[derive(Deserialize)]
struct IdArgs {
    id: SessionId,
}

#[derive(Deserialize)]
struct WriteQuery {
    id: SessionId,
    attachment: Option<u64>,
}

async fn profiles(State(t): State<TerminalHttp>) -> Json<Vec<crate::Profile>> {
    Json(t.host.profiles())
}

async fn spawn(
    State(t): State<TerminalHttp>,
    client: Client,
    Json(req): Json<SpawnRequest>,
) -> Reply<crate::SessionInfo> {
    // Opening a PTY and forking is blocking work; keep it off the runtime's workers.
    let host = Arc::clone(&t.host);
    let info = spawn_blocking(move || host.spawn(req))
        .await
        .map_err(|e| HostError::Io(std::io::Error::other(e)))??;
    t.tell(&HttpActivity::Spawned {
        session: info.id.clone(),
        peer: client.peer,
        context: client.context,
    });
    Ok(Json(info))
}

/// Not `spawn_blocking`: requests handled one after the other could then reach
/// the PTY in another order. The write blocks while the child leaves a full PTY buffer unread,
/// so `in_place` keeps that from stalling the rest of the server.
async fn write(
    State(t): State<TerminalHttp>,
    Query(q): Query<WriteQuery>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    in_place(|| t.host.write(&q.id, q.attachment.map(AttachmentId), &body))?;
    Ok(StatusCode::NO_CONTENT)
}

/// Runs `f` here and now, handing this worker's other tasks to another thread
/// first. A current-thread runtime has no other, and waits for `f`.
fn in_place<R>(f: impl FnOnce() -> R) -> R {
    match tokio::runtime::Handle::current().runtime_flavor() {
        RuntimeFlavor::MultiThread => tokio::task::block_in_place(f),
        _ => f(),
    }
}

async fn resize(
    State(t): State<TerminalHttp>,
    Json(a): Json<ResizeArgs>,
) -> Result<StatusCode, ApiError> {
    t.host.resize(&a.id, a.attachment_id, a.cols, a.rows)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn focus(
    State(t): State<TerminalHttp>,
    Json(a): Json<AttachmentArgs>,
) -> Result<StatusCode, ApiError> {
    t.host.focus(&a.id, a.attachment_id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn ack(
    State(t): State<TerminalHttp>,
    Json(a): Json<AckArgs>,
) -> Result<StatusCode, ApiError> {
    t.host.ack(&a.id, a.attachment_id, a.bytes)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn detach(
    State(t): State<TerminalHttp>,
    Json(a): Json<AttachmentArgs>,
) -> Result<StatusCode, ApiError> {
    t.host.detach(&a.id, a.attachment_id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn kill(
    State(t): State<TerminalHttp>,
    Json(a): Json<KillArgs>,
) -> Result<StatusCode, ApiError> {
    t.host.kill(&a.id, a.signal)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list(State(t): State<TerminalHttp>) -> Json<Vec<crate::SessionInfo>> {
    Json(t.host.list())
}

async fn stats(State(t): State<TerminalHttp>, Json(a): Json<IdArgs>) -> Reply<crate::Stats> {
    Ok(Json(t.host.stats(&a.id)?))
}

/// `try_send`, not `send`: blocking on a full queue would hold the session lock while the socket
/// task, which drains the queue, waits for that lock to apply a client frame.
struct SocketSink(mpsc::Sender<Vec<u8>>);

impl FrameSink for SocketSink {
    fn send(&self, frame: &Frame) -> Delivery {
        match self.0.try_send(frame.encode()) {
            Ok(()) => Delivery::Sent,
            Err(mpsc::error::TrySendError::Full(_)) => Delivery::Lagging,
            Err(mpsc::error::TrySendError::Closed(_)) => Delivery::Closed,
        }
    }
}

/// Detaches its attachment on drop, so a failed or never-completed upgrade, or
/// a socket task cancelled mid-flight, cannot leave the sink registered. It is
/// listed in [`TerminalHttp::attachments`] for as long.
struct AttachGuard {
    http: TerminalHttp,
    view: HttpAttachment,
}

impl AttachGuard {
    fn new(http: TerminalHttp, view: HttpAttachment) -> Self {
        http.attached.list().push(view.clone());
        // Made first: if the callback panics, the drop still detaches.
        let guard = Self { http, view };
        guard.http.tell(&HttpActivity::Attached(guard.view.clone()));
        guard
    }
}

impl Drop for AttachGuard {
    fn drop(&mut self) {
        // The host may already have dropped it (the sink reported Closed).
        let _ = self
            .http
            .host
            .detach(&self.view.session, self.view.attachment);
        self.http
            .attached
            .list()
            .retain(|a| a.attachment != self.view.attachment);
        // A callback that panicked on the attach would panic again here, and a
        // second panic while unwinding aborts the whole app.
        if !std::thread::panicking() {
            self.http.tell(&HttpActivity::Detached(self.view.clone()));
        }
    }
}

async fn attach(
    State(t): State<TerminalHttp>,
    client: Client,
    Query(q): Query<IdArgs>,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let (tx, rx) = mpsc::channel(QUEUE_FRAMES);
    // Attach before upgrading, so an unknown session is a 404 rather than a
    // socket that opens and closes. Early frames queue behind the reply.
    let host = Arc::clone(&t.host);
    let id = q.id.clone();
    let info = spawn_blocking(move || host.attach(&id, Arc::new(SocketSink(tx))))
        .await
        .map_err(|e| HostError::Io(std::io::Error::other(e)))??;
    // Created before `on_upgrade`: if the upgrade fails the closure is dropped
    // with the guard inside it.
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let view = HttpAttachment {
        session: q.id,
        attachment: info.attachment,
        peer: client.peer,
        context: client.context,
        since,
    };
    let guard = AttachGuard::new(t, view);
    Ok(ws.on_upgrade(move |socket| serve_socket(socket, guard, info, rx)))
}

async fn serve_socket(
    mut socket: WebSocket,
    guard: AttachGuard,
    info: AttachInfo,
    mut frames: mpsc::Receiver<Vec<u8>>,
) {
    let mut input = Input::new(&guard);
    let reason = pump(&mut socket, &mut input, &info, &mut frames).await;
    // Detaches, so flow control no longer waits for this client's acks.
    drop(guard);
    if let Err((code, reason)) = reason {
        let _ = socket
            .send(Message::Close(Some(CloseFrame {
                code,
                reason: reason.into(),
            })))
            .await;
    }
    // Closed first: what is left to write can wait for the program for long.
    drop(socket);
    input.finish().await;
}

/// What the client sent for the PTY, applied in order, one write at a time. A
/// write can block for as long as the program does not read. It runs on a
/// blocking thread, so the socket goes on taking frames, the acks above all: the
/// program may not read before they let its output go on.
///
/// Past [`INPUT_MAX`] the socket is closed. Leaving frames in it instead would
/// leave the acks behind them there too.
struct Input {
    host: Arc<dyn SessionHost>,
    id: SessionId,
    attachment: AttachmentId,
    queue: VecDeque<Queued>,
    /// Bytes in the queued writes.
    queued: usize,
    writing: Option<JoinHandle<Result<(), HostError>>>,
}

enum Queued {
    Write(Vec<u8>),
    Resize(u16, u16),
}

impl Input {
    fn new(guard: &AttachGuard) -> Self {
        Self {
            host: Arc::clone(&guard.http.host),
            id: guard.view.session.clone(),
            attachment: guard.view.attachment,
            queue: VecDeque::new(),
            queued: 0,
            writing: None,
        }
    }

    /// Applies what is queued, up to and including the next write.
    fn advance(&mut self) -> Result<(), HostError> {
        while self.writing.is_none() {
            match self.queue.pop_front() {
                None => break,
                Some(Queued::Resize(cols, rows)) => {
                    self.host.resize(&self.id, self.attachment, cols, rows)?;
                }
                Some(Queued::Write(data)) => {
                    // What `write` does for a `from`. Done here, as the client may
                    // be detached by the time the write runs.
                    if let Err(e) = self.host.focus(&self.id, self.attachment) {
                        // Left for `finish`, which writes for a client that is gone.
                        self.queue.push_front(Queued::Write(data));
                        return Err(e);
                    }
                    self.queued -= data.len();
                    self.write(vec![data]);
                }
            }
        }
        Ok(())
    }

    fn write(&mut self, all: Vec<Vec<u8>>) {
        let (host, id) = (Arc::clone(&self.host), self.id.clone());
        self.writing = Some(spawn_blocking(move || {
            all.iter().try_for_each(|data| host.write(&id, None, data))
        }));
    }

    /// Waits for the write under way; pending while there is none.
    async fn written(&mut self) -> Result<(), HostError> {
        let Some(writing) = &mut self.writing else {
            return std::future::pending().await;
        };
        let result = writing.await;
        self.writing = None;
        let result = result.unwrap_or_else(|e| Err(HostError::Io(std::io::Error::other(e))));
        if result.is_err() {
            // What follows a gap is not what the client typed.
            self.queue.clear();
        }
        result
    }

    /// Writes the rest of what a client sent before it went.
    async fn finish(mut self) {
        if self.writing.is_some() && self.written().await.is_err() {
            return;
        }
        let rest: Vec<_> = std::mem::take(&mut self.queue)
            .into_iter()
            .filter_map(|q| match q {
                Queued::Write(data) => Some(data),
                Queued::Resize(..) => None,
            })
            .collect();
        if !rest.is_empty() {
            self.write(rest);
            let _ = self.written().await;
        }
    }
}

/// Runs until either side ends. `Err` carries the close code for a client that
/// sent something other than a binary client frame, or too much input.
async fn pump(
    socket: &mut WebSocket,
    input: &mut Input,
    info: &AttachInfo,
    frames: &mut mpsc::Receiver<Vec<u8>>,
) -> Result<(), (u16, &'static str)> {
    if socket
        .send(Message::Binary(encode_attach_reply(info).into()))
        .await
        .is_err()
    {
        return Ok(());
    }
    loop {
        let applied = tokio::select! {
            out = frames.recv() => {
                // The sender lives in the host; it is gone once the host dropped the attachment.
                let Some(bytes) = out else { return Ok(()) };
                if socket.send(Message::Binary(bytes.into())).await.is_err() {
                    return Ok(());
                }
                continue;
            }
            written = input.written() => written.and_then(|()| input.advance()),
            msg = socket.recv() => match msg {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => return Ok(()),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                Some(Ok(Message::Text(_))) => return Err((1003, BAD_FRAME)),
                Some(Ok(Message::Binary(bytes))) => {
                    let Ok(frame) = Frame::decode(&bytes) else { return Err((1007, BAD_FRAME)) };
                    match frame.body {
                        Body::Ack { bytes } => input.host.ack(&input.id, info.attachment, bytes),
                        Body::Input { data } => {
                            if input.writing.is_some() && input.queued + data.len() > INPUT_MAX {
                                return Err((1009, "too much input waiting"));
                            }
                            input.queued += data.len();
                            input.queue.push_back(Queued::Write(data));
                            input.advance()
                        }
                        Body::Resize { cols, rows } => {
                            input.queue.push_back(Queued::Resize(cols, rows));
                            input.advance()
                        }
                        _ => return Err((1003, BAD_FRAME)),
                    }
                }
            }
        };
        if applied.is_err() {
            // Session or attachment gone, or a PTY write or resize failed.
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{HostConfig, InProcessHost};

    fn guard(host: &Arc<dyn SessionHost>, id: &SessionId, attachment: AttachmentId) -> AttachGuard {
        AttachGuard::new(
            TerminalHttp::new(Arc::clone(host), "t".into()),
            HttpAttachment {
                session: id.clone(),
                attachment,
                peer: None,
                context: AccessContext::WebRemote,
                since: 0,
            },
        )
    }

    struct Null;
    impl FrameSink for Null {
        fn send(&self, _: &Frame) -> Delivery {
            Delivery::Sent
        }
    }

    #[test]
    fn a_callback_that_panics_still_detaches_and_does_not_abort() {
        let host: Arc<dyn SessionHost> = Arc::new(InProcessHost::new(HostConfig::default()));
        let id = host
            .spawn(crate::SpawnRequest::default().with_command("/bin/cat"))
            .unwrap()
            .id;
        let info = host.attach(&id, Arc::new(Null)).unwrap();
        let http = TerminalHttp::new(Arc::clone(&host), "t".into()).on_activity(|_| panic!("app"));
        let view = HttpAttachment {
            session: id.clone(),
            attachment: info.attachment,
            peer: None,
            context: AccessContext::WebRemote,
            since: 0,
        };
        let made = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            AttachGuard::new(http.clone(), view)
        }));
        assert!(made.is_err());
        assert!(http.attachments().is_empty());
        assert_eq!(host.list()[0].attachments, 0);
        host.kill(&id, None).unwrap();
    }

    #[test]
    fn dropping_the_guard_detaches_an_attachment_whose_upgrade_never_ran() {
        let host: Arc<dyn SessionHost> = Arc::new(InProcessHost::new(HostConfig::default()));
        let session = host
            .spawn(SpawnRequest::default().with_command("/bin/cat"))
            .unwrap();
        let id = session.id;
        let info = host.attach(&id, Arc::new(Null)).unwrap();
        assert_eq!(host.list()[0].attachments, 1);
        drop(guard(&host, &id, info.attachment));
        assert_eq!(host.list()[0].attachments, 0);
        host.kill(&id, None).unwrap();
    }

    #[tokio::test]
    async fn input_queued_when_its_client_is_detached_is_written_whole() {
        let host: Arc<dyn SessionHost> = Arc::new(InProcessHost::new(HostConfig::default()));
        let id = host
            .spawn(SpawnRequest::default().with_command("/bin/cat"))
            .unwrap()
            .id;
        let info = host.attach(&id, Arc::new(Null)).unwrap();
        let guard = guard(&host, &id, info.attachment);
        let mut input = Input::new(&guard);
        for data in ["one\n", "two\n"] {
            input.queued += data.len();
            input.queue.push_back(Queued::Write(data.into()));
        }
        drop(guard);
        assert!(matches!(input.advance(), Err(HostError::NoAttachment(..))));
        input.finish().await;
        assert_eq!(host.stats(&id).unwrap().bytes_out, 8);
        host.kill(&id, None).unwrap();
    }
}
