//! The HTTP adapter: token- and guarded-mode refusals, a real WebSocket client driving a real
//! PTY through `/api/terminal/<op>`, and sockets closed when a grant is withdrawn.
#![cfg(unix)]
#![cfg(feature = "http")]

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body as HttpBody;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use futures::{SinkExt, StreamExt};
use terminal_host::http::{HttpActivity, TOKEN_HEADER, TerminalHttp};
use terminal_host::wire::decode_attach_reply;
use terminal_host::{Body, Frame, HostConfig, InProcessHost, SessionHost};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use tower::ServiceExt;

const TOKEN: &str = "boot-token";

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

fn terminal() -> TerminalHttp {
    let host: Arc<dyn SessionHost> = Arc::new(InProcessHost::new(HostConfig::default()));
    TerminalHttp::new(host, TOKEN.into())
}

fn loopback() -> Option<SocketAddr> {
    Some("127.0.0.1:50000".parse().unwrap())
}

/// `POST /api/terminal/profiles` from `peer`, with the given extra headers.
async fn profiles_status(peer: Option<SocketAddr>, headers: &[(&str, &str)]) -> StatusCode {
    let mut req = Request::post("/api/terminal/profiles").header("host", "localhost:1");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let mut req = req.body(HttpBody::empty()).unwrap();
    if let Some(peer) = peer {
        req.extensions_mut().insert(ConnectInfo(peer));
    }
    terminal()
        .router::<()>()
        .oneshot(req)
        .await
        .unwrap()
        .status()
}

#[tokio::test]
async fn a_loopback_peer_with_the_token_is_served() {
    let status = profiles_status(loopback(), &[(TOKEN_HEADER, TOKEN)]).await;
    assert_eq!(status, StatusCode::OK);
}

/// `method path` from loopback, with the token header when `token_header`.
async fn status_of(method: &str, path: &str, host: &str, token_header: bool) -> StatusCode {
    let mut req = Request::builder()
        .method(method)
        .uri(path)
        .header("host", host);
    if token_header {
        req = req.header(TOKEN_HEADER, TOKEN);
    }
    let mut req = req.body(HttpBody::empty()).unwrap();
    req.extensions_mut()
        .insert(ConnectInfo(loopback().unwrap()));
    terminal()
        .router::<()>()
        .oneshot(req)
        .await
        .unwrap()
        .status()
}

#[tokio::test]
async fn the_token_endpoint_is_off_unless_exposed() {
    assert_eq!(
        status_of("GET", "/api/terminal/token", "localhost:1", false).await,
        StatusCode::UNAUTHORIZED
    );
}

/// `GET /api/terminal/token` on a router that exposes it; the status and body.
async fn token_reply(
    peer: Option<SocketAddr>,
    host: &str,
    origin: Option<&str>,
) -> (StatusCode, String) {
    let mut req = Request::get("/api/terminal/token").header("host", host);
    if let Some(o) = origin {
        req = req.header("origin", o);
    }
    let mut req = req.body(HttpBody::empty()).unwrap();
    if let Some(peer) = peer {
        req.extensions_mut().insert(ConnectInfo(peer));
    }
    let res = terminal()
        .expose_token(["http://localhost:16006".to_string()])
        .router::<()>()
        .oneshot(req)
        .await
        .unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), 4096).await.unwrap();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

#[tokio::test]
async fn the_exposed_token_endpoint_serves_a_local_page_without_the_token() {
    let (status, body) =
        token_reply(loopback(), "localhost:1", Some("http://localhost:16006")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_of(&body)["token"], TOKEN);
    // A same-origin fetch may send no Origin at all.
    assert_eq!(
        token_reply(loopback(), "127.0.0.1:1", None).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn the_exposed_token_endpoint_refuses_a_local_origin_not_on_the_list() {
    for origin in [
        "http://localhost:3000",
        "http://127.0.0.1:16006",
        "http://localhost:16006/x",
    ] {
        assert_eq!(
            token_reply(loopback(), "localhost:1", Some(origin)).await.0,
            StatusCode::FORBIDDEN,
            "{origin}"
        );
    }
}

#[tokio::test]
async fn the_exposed_token_endpoint_still_refuses_foreign_callers() {
    assert_eq!(
        token_reply(loopback(), "localhost:1", Some("https://evil.example"))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        token_reply(loopback(), "evil.example", None).await.0,
        StatusCode::FORBIDDEN
    );
    let lan: Option<SocketAddr> = Some("192.168.1.9:50000".parse().unwrap());
    assert_eq!(
        token_reply(lan, "localhost:1", None).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        token_reply(None, "localhost:1", None).await.0,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn exposing_the_token_opens_no_other_route() {
    let mut req = Request::post("/api/terminal/profiles").header("host", "localhost:1");
    req = req.header("origin", "http://localhost:16006");
    let mut req = req.body(HttpBody::empty()).unwrap();
    req.extensions_mut()
        .insert(ConnectInfo(loopback().unwrap()));
    let res = terminal()
        .expose_token(["http://localhost:16006".to_string()])
        .router::<()>()
        .oneshot(req)
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_query_token_is_not_read_off_the_websocket_route() {
    let path = format!("/api/terminal/profiles?token={TOKEN}");
    assert_eq!(
        status_of("POST", &path, "localhost:1", false).await,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn the_query_token_is_read_on_the_attach_route() {
    // Past the guard the plain GET is not a WebSocket upgrade, so 400, not 401.
    let path = format!("/api/terminal/attach?id=x&token={TOKEN}");
    assert_eq!(
        status_of("GET", &path, "localhost:1", false).await,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn host_spellings_are_checked_as_authorities() {
    for ok in ["[::1]:3000", "[::1]", "127.0.0.1"] {
        let s = status_of("POST", "/api/terminal/profiles", ok, true).await;
        assert_eq!(s, StatusCode::OK, "{ok}");
    }
    for bad in ["localhost.evil.com", "localhost:1@evil.com", "[::2]:1"] {
        let s = status_of("POST", "/api/terminal/profiles", bad, true).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{bad}");
    }
}

#[tokio::test]
async fn a_non_loopback_peer_is_refused_even_with_the_token() {
    let peer = Some("192.168.1.20:50000".parse().unwrap());
    let status = profiles_status(peer, &[(TOKEN_HEADER, TOKEN)]).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_request_with_no_peer_address_fails_closed() {
    let status = profiles_status(None, &[(TOKEN_HEADER, TOKEN)]).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_foreign_origin_is_refused_even_with_the_token() {
    for origin in ["https://example.com", "http://localhost.evil.com"] {
        let status =
            profiles_status(loopback(), &[(TOKEN_HEADER, TOKEN), ("origin", origin)]).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{origin}");
    }
    let local = [(TOKEN_HEADER, TOKEN), ("origin", "tauri://localhost")];
    assert_eq!(profiles_status(loopback(), &local).await, StatusCode::OK);
}

#[tokio::test]
async fn a_foreign_host_is_refused_against_dns_rebinding() {
    let mut req = Request::post("/api/terminal/profiles")
        .header("host", "rebind.evil.com:1")
        .header(TOKEN_HEADER, TOKEN)
        .body(HttpBody::empty())
        .unwrap();
    req.extensions_mut()
        .insert(ConnectInfo(loopback().unwrap()));
    let status = terminal()
        .router::<()>()
        .oneshot(req)
        .await
        .unwrap()
        .status();
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn a_missing_or_wrong_token_is_refused() {
    assert_eq!(
        profiles_status(loopback(), &[]).await,
        StatusCode::UNAUTHORIZED
    );
    let wrong = profiles_status(loopback(), &[(TOKEN_HEADER, "nope")]).await;
    assert_eq!(wrong, StatusCode::UNAUTHORIZED);
}

/// Serves the router on a loopback port with peer addresses wired in.
async fn serve() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = terminal()
        .router::<()>()
        .into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(listener, app).await });
    addr
}

/// `POST path` with `json` and the token over a real socket; the status and body.
async fn http(addr: SocketAddr, path: &str, json: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: localhost:{}\r\n{TOKEN_HEADER}: {TOKEN}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
        addr.port(),
        json.len()
    );
    s.write_all(req.as_bytes()).await.unwrap();
    let mut raw = String::new();
    s.read_to_string(&mut raw).await.unwrap();
    let status = raw.split_whitespace().nth(1).unwrap().parse().unwrap();
    let body = raw.split_once("\r\n\r\n").map_or("", |(_, b)| b);
    (status, body.to_owned())
}

/// The JSON value in a response body. A chunked body keeps its size lines
/// around the value; slicing from the first bracket to the last drops them.
fn json_of(body: &str) -> serde_json::Value {
    let start = body.find(['{', '[']).expect("a JSON body");
    let end = body.rfind(['}', ']']).expect("a JSON body") + 1;
    serde_json::from_str(&body[start..end]).unwrap()
}

async fn connect(
    addr: SocketAddr,
    id: &str,
    origin: &str,
) -> Result<Ws, tokio_tungstenite::tungstenite::Error> {
    let mut req = format!("ws://{addr}/api/terminal/attach?id={id}&token={TOKEN}")
        .into_client_request()
        .unwrap();
    req.headers_mut().insert("origin", origin.parse().unwrap());
    tokio_tungstenite::connect_async(req)
        .await
        .map(|(ws, _)| ws)
}

async fn send(ws: &mut Ws, frame: Frame) {
    ws.send(Message::Binary(frame.encode().into()))
        .await
        .unwrap();
}

/// Reads server messages until `want` holds for the output seen so far.
async fn read_until(ws: &mut Ws, what: &str, want: impl Fn(&[u8]) -> bool) -> Vec<u8> {
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut out = Vec::new();
    while !want(&out) {
        let left = deadline.saturating_duration_since(Instant::now());
        assert!(!left.is_zero(), "timed out waiting for {what}");
        let Ok(Some(Ok(Message::Binary(bytes)))) = tokio::time::timeout(left, ws.next()).await
        else {
            continue;
        };
        if let Body::Output { data } = Frame::decode(&bytes).unwrap().body {
            out.extend(data);
        }
    }
    out
}

#[tokio::test]
async fn a_websocket_client_spawns_attaches_writes_resizes_acks_and_detaches() {
    let addr = serve().await;
    let (status, body) = http(
        addr,
        "/api/terminal/spawn",
        r#"{"command":"/bin/cat","cols":80,"rows":24}"#,
    )
    .await;
    assert_eq!(status, 200, "{body}");
    let id = json_of(&body)["id"].as_str().unwrap().to_owned();

    // A foreign Origin cannot open the socket, even with the token.
    assert!(connect(addr, &id, "https://example.com").await.is_err());

    let mut ws = connect(addr, &id, "http://localhost:3000").await.unwrap();

    let Some(Ok(Message::Binary(reply))) = ws.next().await else {
        panic!("the first message is the attach reply");
    };
    let (header, _snapshot) = decode_attach_reply(&reply).unwrap();
    assert_eq!((header.cols, header.rows), (80, 24));
    let attachment = header.attachment_id;

    // Input reaches `cat` and comes back as output.
    let input = Frame::new(
        0,
        Body::Input {
            data: b"hello terminal\n".to_vec(),
        },
    );
    send(&mut ws, input).await;
    let out = read_until(&mut ws, "echo", |o| {
        String::from_utf8_lossy(o).contains("hello terminal")
    })
    .await;

    // The only attachment owns the size, so its resize reaches the PTY.
    send(
        &mut ws,
        Frame::new(
            0,
            Body::Resize {
                cols: 100,
                rows: 30,
            },
        ),
    )
    .await;
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let (_, listed) = http(addr, "/api/terminal/list", "").await;
        let session = &json_of(&listed)[0];
        if session["cols"] == 100 && session["rows"] == 30 {
            break;
        }
        assert!(Instant::now() < deadline, "resize never applied: {listed}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    // An ack is accepted and the stream stays usable.
    send(
        &mut ws,
        Frame::new(
            0,
            Body::Ack {
                bytes: out.len() as u64,
            },
        ),
    )
    .await;
    send(
        &mut ws,
        Frame::new(
            0,
            Body::Input {
                data: b"again\n".to_vec(),
            },
        ),
    )
    .await;
    read_until(&mut ws, "second echo", |o| {
        String::from_utf8_lossy(o).contains("again")
    })
    .await;

    // Detach over HTTP drops the attachment; the session keeps running.
    let detach = format!(r#"{{"id":"{id}","attachmentId":{attachment}}}"#);
    let (status, _) = http(addr, "/api/terminal/detach", &detach).await;
    assert_eq!(status, 204);
    let (_, listed) = http(addr, "/api/terminal/list", "").await;
    assert_eq!(json_of(&listed)[0]["attachments"], 0);

    let (status, _) = http(addr, "/api/terminal/kill", &format!(r#"{{"id":"{id}"}}"#)).await;
    assert_eq!(status, 204);
}

/// Sends a paste bigger than the host sends without an ack to a program that echoes it, acking
/// what comes back. Returns how many bytes came back before the output ended or stopped.
async fn echo_a_paste(addr: SocketAddr, paste: usize) -> usize {
    let (_, body) = http(
        addr,
        "/api/terminal/spawn",
        r#"{"command":"/bin/sh","args":["-c","stty raw -echo; echo ready; exec cat"]}"#,
    )
    .await;
    let id = json_of(&body)["id"].as_str().unwrap().to_owned();
    let mut ws = connect(addr, &id, "http://localhost:3000").await.unwrap();
    let Some(Ok(Message::Binary(reply))) = ws.next().await else {
        panic!("the first message is the attach reply");
    };
    let (_, snapshot) = decode_attach_reply(&reply).unwrap();
    if !String::from_utf8_lossy(snapshot).contains("ready") {
        read_until(&mut ws, "ready", |o| o.ends_with(b"ready\n")).await;
    }

    let data = vec![b'x'; paste];
    send(&mut ws, Frame::new(0, Body::Input { data })).await;
    let mut got = 0;
    while got < paste {
        let next = tokio::time::timeout(Duration::from_secs(5), ws.next()).await;
        let Ok(Some(Ok(Message::Binary(bytes)))) = next else {
            break;
        };
        if let Body::Output { data } = Frame::decode(&bytes).unwrap().body {
            got += data.len();
            let bytes = data.len() as u64;
            send(&mut ws, Frame::new(0, Body::Ack { bytes })).await;
        }
    }
    got
}

#[test]
fn a_big_paste_does_not_hold_up_the_acks_sent_after_it() {
    let paste = 6 * 1024 * 1024;
    // A runtime of its own for the server: a write that blocks it for good must fail this test,
    // not hang it, so the client keeps its timer and the server is not waited for.
    let server = tokio::runtime::Runtime::new().unwrap();
    let addr = server.block_on(serve());
    let client = tokio::runtime::Runtime::new().unwrap();
    let got = client.block_on(echo_a_paste(addr, paste));
    server.shutdown_background();
    assert_eq!(got, paste, "the output stopped");
}

#[test]
fn a_blocked_write_request_leaves_the_server_running() {
    // One worker, so a request that keeps it leaves none for the next.
    let server = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    let addr = server.block_on(serve());
    let client = tokio::runtime::Runtime::new().unwrap();
    let listed = client.block_on(async {
        let (_, body) = http(
            addr,
            "/api/terminal/spawn",
            r#"{"command":"/bin/sh","args":["-c","stty raw -echo; echo ready; exec sleep 60"]}"#,
        )
        .await;
        let id = json_of(&body)["id"].as_str().unwrap().to_owned();
        let mut ws = connect(addr, &id, "http://localhost:3000").await.unwrap();
        let Some(Ok(Message::Binary(reply))) = ws.next().await else {
            panic!("the first message is the attach reply");
        };
        let (_, snapshot) = decode_attach_reply(&reply).unwrap();
        if !String::from_utf8_lossy(snapshot).contains("ready") {
            read_until(&mut ws, "ready", |o| o.ends_with(b"ready\n")).await;
        }
        // `sleep` reads nothing, so this request is never answered.
        let path = format!("/api/terminal/write?id={id}");
        let write = tokio::spawn(async move { http(addr, &path, &"x".repeat(1 << 20)).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!write.is_finished(), "the write did not block");
        let list = http(addr, "/api/terminal/list", "");
        let listed = tokio::time::timeout(Duration::from_secs(5), list).await;
        if listed.is_ok() {
            http(addr, "/api/terminal/kill", &format!(r#"{{"id":"{id}"}}"#)).await;
        }
        listed
    });
    server.shutdown_background();
    client.shutdown_background();
    assert_eq!(listed.expect("the server did not answer").0, 200);
}

#[test]
fn input_without_end_for_a_program_that_never_reads_closes_the_socket() {
    let server = tokio::runtime::Runtime::new().unwrap();
    let addr = server.block_on(serve());
    let client = tokio::runtime::Runtime::new().unwrap();
    let close = client.block_on(async {
        let (_, body) = http(
            addr,
            "/api/terminal/spawn",
            r#"{"command":"/bin/sh","args":["-c","stty raw -echo; echo ready; exec sleep 60"]}"#,
        )
        .await;
        let id = json_of(&body)["id"].as_str().unwrap().to_owned();
        let mut ws = connect(addr, &id, "http://localhost:3000").await.unwrap();
        let Some(Ok(Message::Binary(reply))) = ws.next().await else {
            panic!("the first message is the attach reply");
        };
        let (_, snapshot) = decode_attach_reply(&reply).unwrap();
        if !String::from_utf8_lossy(snapshot).contains("ready") {
            read_until(&mut ws, "ready", |o| o.ends_with(b"ready\n")).await;
        }
        let data = vec![b'x'; 8 * 1024 * 1024];
        let frame = Frame::new(0, Body::Input { data }).encode();
        for _ in 0..12 {
            // The last ones can meet a closed socket.
            let sent = ws.send(Message::Binary(frame.clone().into()));
            match tokio::time::timeout(Duration::from_secs(10), sent).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => break,
                Err(_) => panic!("the host stopped reading the socket"),
            }
        }
        let next = tokio::time::timeout(Duration::from_secs(10), ws.next()).await;
        http(addr, "/api/terminal/kill", &format!(r#"{{"id":"{id}"}}"#)).await;
        next
    });
    server.shutdown_background();
    // Either the close frame or, when input was still on its way, a reset.
    let closed = match &close {
        Ok(Some(Ok(Message::Close(Some(c))))) => u16::from(c.code) == 1009,
        Ok(Some(Err(_)) | None) => true,
        _ => false,
    };
    assert!(closed, "{close:?}");
}

#[tokio::test]
async fn input_sent_right_before_the_socket_closes_reaches_the_program() {
    let addr = serve().await;
    let (_, body) = http(addr, "/api/terminal/spawn", r#"{"command":"/bin/cat"}"#).await;
    let id = json_of(&body)["id"].as_str().unwrap().to_owned();
    let mut ws = connect(addr, &id, "http://localhost:3000").await.unwrap();
    for i in 0..50 {
        let data = format!("line{i}\n").into_bytes();
        send(&mut ws, Frame::new(0, Body::Input { data })).await;
    }
    ws.close(None).await.unwrap();

    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let mut ws = connect(addr, &id, "http://localhost:3000").await.unwrap();
        let Some(Ok(Message::Binary(reply))) = ws.next().await else {
            panic!("the first message is the attach reply");
        };
        let (_, snapshot) = decode_attach_reply(&reply).unwrap();
        if String::from_utf8_lossy(snapshot).contains("line49") {
            break;
        }
        assert!(Instant::now() < deadline, "the last line never arrived");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    http(addr, "/api/terminal/kill", &format!(r#"{{"id":"{id}"}}"#)).await;
}

#[tokio::test]
async fn closing_the_socket_detaches() {
    let addr = serve().await;
    let (_, body) = http(addr, "/api/terminal/spawn", r#"{"command":"/bin/cat"}"#).await;
    let id = json_of(&body)["id"].as_str().unwrap().to_owned();
    let mut ws = connect(addr, &id, "http://localhost:3000").await.unwrap();
    ws.next().await;
    ws.close(None).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let (_, listed) = http(addr, "/api/terminal/list", "").await;
        if json_of(&listed)[0]["attachments"] == 0 {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the attachment outlived its socket"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    http(addr, "/api/terminal/kill", &format!(r#"{{"id":"{id}"}}"#)).await;
}

#[tokio::test]
async fn attaching_to_an_unknown_session_is_a_404_not_an_open_socket() {
    let addr = serve().await;
    let err = connect(addr, "nope", "http://localhost:3000")
        .await
        .unwrap_err();
    assert!(matches!(
        err,
        tokio_tungstenite::tungstenite::Error::Http(r) if r.status() == 404
    ));
}

use web_access::{AccessContext, Grant};

fn host() -> Arc<dyn SessionHost> {
    Arc::new(InProcessHost::new(HostConfig::default()))
}

fn admin_only(_: AccessContext, grant: Grant) -> bool {
    grant == Grant::Admin
}

/// A guarded `POST /api/terminal/profiles` on `router`, stamped as the web-access
/// guard would (`stamp` is `None` for a request that never passed it).
async fn guarded_status(
    router: axum::Router,
    stamp: Option<(AccessContext, Grant)>,
    headers: &[(&str, &str)],
) -> StatusCode {
    let mut req = Request::post("/api/terminal/profiles");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let mut req = req.body(HttpBody::empty()).unwrap();
    if let Some((context, grant)) = stamp {
        req.extensions_mut().insert(context);
        req.extensions_mut().insert(grant);
    }
    router.oneshot(req).await.unwrap().status()
}

const LAN_ADMIN: Option<(AccessContext, Grant)> = Some((AccessContext::WebRemote, Grant::Admin));

fn guarded_router() -> axum::Router {
    TerminalHttp::guarded(host(), admin_only).router::<()>()
}

#[tokio::test]
async fn guarded_mode_needs_the_guards_extensions() {
    let host = [("host", "lan:3000")];
    assert_eq!(
        guarded_status(guarded_router(), None, &host).await,
        StatusCode::FORBIDDEN
    );
    // One of the two is not enough.
    let mut req = Request::post("/api/terminal/profiles")
        .header("host", "lan:3000")
        .body(HttpBody::empty())
        .unwrap();
    req.extensions_mut().insert(Grant::Admin);
    assert_eq!(
        guarded_router().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn guarded_mode_serves_what_admit_allows_and_needs_no_token_or_loopback() {
    let host = [("host", "lan:3000")];
    assert_eq!(
        guarded_status(guarded_router(), LAN_ADMIN, &host).await,
        StatusCode::OK
    );
    for grant in [Grant::Read, Grant::Full] {
        assert_eq!(
            guarded_status(
                guarded_router(),
                Some((AccessContext::WebRemote, grant)),
                &host
            )
            .await,
            StatusCode::FORBIDDEN,
            "{grant:?}"
        );
    }
}

#[tokio::test]
async fn guarded_mode_checks_origin_against_host() {
    let ok = |origin: &'static str| async move {
        guarded_status(
            guarded_router(),
            LAN_ADMIN,
            &[("host", "LAN:3000"), ("origin", origin)],
        )
        .await
    };
    assert_eq!(ok("http://lan:3000").await, StatusCode::OK);
    assert_eq!(ok("http://evil.example").await, StatusCode::FORBIDDEN);
    assert_eq!(ok("http://lan:3001").await, StatusCode::FORBIDDEN);
    assert_eq!(ok("null").await, StatusCode::FORBIDDEN);
}

/// The guard marks a request it served over TLS; its page is https, on 443 when
/// the `Host` names no port.
#[tokio::test]
async fn guarded_mode_over_tls_wants_an_https_origin() {
    for (host, origin, want) in [
        ("lan", "https://lan", StatusCode::OK),
        ("lan:3000", "https://lan:3000", StatusCode::OK),
        ("lan:3000", "http://lan:3000", StatusCode::FORBIDDEN),
        ("lan", "http://lan", StatusCode::FORBIDDEN),
    ] {
        let mut req = Request::post("/api/terminal/profiles")
            .header("host", host)
            .header("origin", origin)
            .body(HttpBody::empty())
            .unwrap();
        req.extensions_mut().insert(AccessContext::WebRemote);
        req.extensions_mut().insert(Grant::Admin);
        req.extensions_mut().insert(web_access::OverTls);
        let status = guarded_router().oneshot(req).await.unwrap().status();
        assert_eq!(status, want, "{origin} on {host}");
    }
}

#[tokio::test]
async fn guarded_only_mode_does_not_serve_the_token_endpoint() {
    let router = TerminalHttp::guarded(host(), admin_only)
        .expose_token(["http://lan:3000".to_string()])
        .router::<()>();
    let mut req = Request::get("/api/terminal/token")
        .header("host", "lan:3000")
        .body(HttpBody::empty())
        .unwrap();
    req.extensions_mut().insert(AccessContext::WebRemote);
    req.extensions_mut().insert(Grant::Admin);
    assert_eq!(
        router.oneshot(req).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

/// Serves a guarded router behind a stand-in guard that stamps `WebRemote` and `grant`.
async fn serve_guarded(host: Arc<dyn SessionHost>, grant: Grant) -> SocketAddr {
    serve_stamped(TerminalHttp::guarded(host, admin_only), grant).await
}

async fn serve_stamped(terminal: TerminalHttp, grant: Grant) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = terminal
        .router::<()>()
        .layer(axum::middleware::from_fn(
            move |mut req: axum::extract::Request, next: axum::middleware::Next| async move {
                req.extensions_mut().insert(AccessContext::WebRemote);
                req.extensions_mut().insert(grant);
                next.run(req).await
            },
        ))
        .into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(listener, app).await });
    addr
}

async fn connect_guarded(
    addr: SocketAddr,
    id: &str,
    origin: Option<String>,
) -> Result<Ws, tokio_tungstenite::tungstenite::Error> {
    // No `?token=`: the outer guard has already authenticated the request.
    let mut req = format!("ws://{addr}/api/terminal/attach?id={id}")
        .into_client_request()
        .unwrap();
    if let Some(origin) = origin {
        req.headers_mut().insert("origin", origin.parse().unwrap());
    }
    tokio_tungstenite::connect_async(req)
        .await
        .map(|(ws, _)| ws)
}

#[tokio::test]
async fn a_guarded_websocket_attaches_without_a_token_and_refuses_the_rest() {
    let host = host();
    let id = host
        .spawn(terminal_host::SpawnRequest::default().with_command("/bin/cat"))
        .unwrap()
        .id;
    let addr = serve_guarded(Arc::clone(&host), Grant::Admin).await;
    let same_origin = format!("http://{addr}");

    // No Origin at all (a non-browser client), and the browser's same origin.
    for origin in [None, Some(same_origin.clone())] {
        let mut ws = connect_guarded(addr, id.as_str(), origin).await.unwrap();
        let Some(Ok(Message::Binary(reply))) = ws.next().await else {
            panic!("expected the attach reply");
        };
        assert!(decode_attach_reply(&reply).is_some());
    }
    // A foreign Origin is refused, so another site's page cannot use the visitor's cookie.
    assert!(
        connect_guarded(addr, id.as_str(), Some("http://evil.example".into()))
            .await
            .is_err()
    );

    let read_only = serve_guarded(Arc::clone(&host), Grant::Read).await;
    assert!(connect_guarded(read_only, id.as_str(), None).await.is_err());
    host.kill(&id, None).unwrap();
}

#[tokio::test]
async fn an_app_is_told_who_attaches_and_can_detach_or_kill_them() {
    let host = host();
    // The desktop's own session: a browser may attach to it all the same.
    let id = host
        .spawn(terminal_host::SpawnRequest::default().with_command("/bin/cat"))
        .unwrap()
        .id;
    let (tell, mut told) = tokio::sync::mpsc::unbounded_channel();
    let terminal = TerminalHttp::guarded(Arc::clone(&host), admin_only)
        .on_activity(move |a| tell.send(a.clone()).unwrap());
    let addr = serve_stamped(terminal.clone(), Grant::Admin).await;
    let mut next = async || {
        tokio::time::timeout(Duration::from_secs(10), told.recv())
            .await
            .expect("no activity in time")
            .unwrap()
    };

    let mut ws = connect_guarded(addr, id.as_str(), None).await.unwrap();
    let HttpActivity::Attached(view) = next().await else {
        panic!("expected the attach");
    };
    assert_eq!(view.session, id);
    assert!(view.peer.unwrap().ip().is_loopback());
    assert_eq!(view.context, AccessContext::WebRemote);
    assert!(view.since > 1_700_000_000_000);
    assert_eq!(terminal.attachments(), std::slice::from_ref(&view));
    let json = serde_json::to_value(&view).unwrap();
    assert_eq!(json["session"], id.as_str());
    assert_eq!(json["context"], "webRemote");

    // Detach from the app's list: the socket ends and the session runs on.
    host.detach(&view.session, view.attachment).unwrap();
    while let Some(Ok(_)) = ws.next().await {}
    assert_eq!(next().await, HttpActivity::Detached(view));
    assert!(terminal.attachments().is_empty());
    assert!(host.list()[0].exit.is_none());

    // A session started over HTTP is told of, and killing it empties the list.
    let (status, body) = http(addr, "/api/terminal/spawn", r#"{"command":"/bin/cat"}"#).await;
    assert_eq!(status, 200, "{body}");
    let spawned = json_of(&body)["id"].as_str().unwrap().to_owned();
    let HttpActivity::Spawned { session, peer, .. } = next().await else {
        panic!("expected the spawn");
    };
    assert_eq!(session.as_str(), spawned);
    assert!(peer.is_some());
    let mut ws = connect_guarded(addr, &spawned, None).await.unwrap();
    assert!(matches!(next().await, HttpActivity::Attached(_)));
    // The first kill ends the session; the second has the host forget it.
    host.kill(&session, None).unwrap();
    let ended = Instant::now() + Duration::from_secs(10);
    while host
        .list()
        .iter()
        .any(|s| s.id == session && s.exit.is_none())
    {
        assert!(Instant::now() < ended, "the session did not end");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    host.kill(&session, None).unwrap();
    while let Some(Ok(_)) = ws.next().await {}
    assert!(matches!(next().await, HttpActivity::Detached(_)));
    assert!(terminal.attachments().is_empty());
    host.kill(&id, None).unwrap();
}

use web_access::{ConfigStore, Listen, SharingRuntime, WebAccessConfig};

#[derive(Default)]
struct MemStore(std::sync::Mutex<WebAccessConfig>);

impl ConfigStore for MemStore {
    fn load(&self) -> Result<WebAccessConfig, String> {
        Ok(self.0.lock().unwrap().clone())
    }

    fn save(&self, cfg: &WebAccessConfig) -> Result<(), String> {
        *self.0.lock().unwrap() = cfg.clone();
        Ok(())
    }
}

/// A sharing config on loopback and a free port.
fn sharing(enabled: bool, admin: bool) -> WebAccessConfig {
    WebAccessConfig {
        enabled,
        listen: Listen::Loopback,
        port: 0,
        admin,
        admin_link: admin,
    }
}

/// Admits Full or Admin, so a full socket can stand beside an admin one.
fn full_or_admin(_: AccessContext, grant: Grant) -> bool {
    grant >= Grant::Full
}

/// The address and token a share link carries.
fn link(url: &str) -> (SocketAddr, String) {
    let (base, token) = url.split_once("/?token=").unwrap();
    let addr = base.strip_prefix("http://").unwrap();
    (addr.parse().unwrap(), token.to_owned())
}

/// Attach to `id` through the sharing server, sending `token` as a script
/// would, and read the attach reply.
async fn attach_shared(addr: SocketAddr, id: &str, token: &str) -> Ws {
    let mut req = format!("ws://{addr}/api/terminal/attach?id={id}")
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("x-web-access-token", token.parse().unwrap());
    let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
    let Some(Ok(Message::Binary(reply))) = ws.next().await else {
        panic!("expected the attach reply");
    };
    assert!(decode_attach_reply(&reply).is_some());
    ws
}

/// True when `ws` closes, errors or ends within `within`, skipping frames before that.
async fn ends_within(ws: &mut Ws, within: Duration) -> bool {
    tokio::time::timeout(within, async {
        loop {
            match ws.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => return,
                Some(Ok(_)) => {}
            }
        }
    })
    .await
    .is_ok()
}

/// Admin off, an admin token rotation and sharing off each close the withdrawn grant's socket;
/// the full grant's socket stays open until sharing goes off.
#[tokio::test]
async fn withdrawing_a_grant_closes_its_open_terminal_within_a_second() {
    let host = host();
    let id = host
        .spawn(terminal_host::SpawnRequest::default().with_command("/bin/cat"))
        .unwrap()
        .id;
    let id = id.as_str().to_owned();
    let dir = tempfile::tempdir().unwrap();
    let rt = {
        let host = Arc::clone(&host);
        Arc::new(SharingRuntime::new(
            MemStore::default(),
            dir.path().to_path_buf(),
            move || TerminalHttp::guarded(Arc::clone(&host), full_or_admin).router::<()>(),
        ))
    };
    let stays = Duration::from_millis(300);
    let at_once = Duration::from_secs(1);

    // Admin off.
    let on = rt.set(sharing(true, true)).await.unwrap();
    let (addr, admin) = link(&on.share_urls.admin[0]);
    let (_, full) = link(&on.share_urls.full[0]);
    let mut admin_ws = attach_shared(addr, &id, &admin).await;
    let mut full_ws = attach_shared(addr, &id, &full).await;
    let off = rt.set(sharing(true, false)).await.unwrap();
    assert!(ends_within(&mut admin_ws, at_once).await, "admin off");
    assert!(!ends_within(&mut full_ws, stays).await);
    assert_eq!(off.share_urls.full, on.share_urls.full, "the server moved");

    // A rotated admin token.
    let on = rt.set(sharing(true, true)).await.unwrap();
    let (addr, admin) = link(&on.share_urls.admin[0]);
    let mut admin_ws = attach_shared(addr, &id, &admin).await;
    rt.rotate(Grant::Admin).await.unwrap();
    assert!(ends_within(&mut admin_ws, at_once).await, "admin rotated");
    assert!(!ends_within(&mut full_ws, stays).await);

    // Sharing off: every socket, without waiting out the stop's grace period.
    let stop = tokio::spawn({
        let rt = Arc::clone(&rt);
        async move { rt.set(sharing(false, false)).await }
    });
    assert!(ends_within(&mut full_ws, at_once).await, "sharing off");
    assert!(!stop.await.unwrap().unwrap().running);
    host.kill(&terminal_host::SessionId::from(id), None)
        .unwrap();
}
