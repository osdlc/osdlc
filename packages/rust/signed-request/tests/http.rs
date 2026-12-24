//! End to end over a real socket: signing client against the middleware.
#![cfg(all(feature = "axum", feature = "reqwest"))]

use std::sync::Arc;

use async_trait::async_trait;
use axum::extract::Extension;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use signed_request::client::SignedClient;
use signed_request::middleware::{Guard, KeyResolver, protect};
use signed_request::{
    Direction, ManualClock, SignedHeaders, Signer, Verified, Verifier, VerifierConfig, VerifyKey,
};

struct Keys;

#[async_trait]
impl KeyResolver for Keys {
    async fn keys(&self, id: &str) -> Vec<VerifyKey> {
        match id {
            "tnt_a" => vec![VerifyKey {
                epoch: 1,
                secret: b"key-a".to_vec(),
            }],
            "tnt_b" => vec![VerifyKey {
                epoch: 1,
                secret: b"key-b".to_vec(),
            }],
            _ => vec![],
        }
    }
}

async fn serve() -> (String, Arc<ManualClock>) {
    let clock = Arc::new(ManualClock::new(1_800_000_000));
    let verifier = Verifier::new(
        VerifierConfig::new(Direction::TenantToControl, "control"),
        clock.clone(),
    );
    let guard = Arc::new(Guard::new(verifier, Arc::new(Keys)).with_max_body(64));
    let app = protect(
        Router::new()
            .route(
                "/whoami",
                get(|Extension(v): Extension<Verified>| async move { Json(v.key_id) }),
            )
            .route("/echo", post(|body: String| async move { body }))
            .route("/put", put(|body: String| async move { body })),
        guard,
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (base, clock)
}

fn signer(id: &str, secret: &[u8], clock: &Arc<ManualClock>) -> Signer {
    Signer::new(
        id,
        1,
        secret,
        Direction::TenantToControl,
        "control",
        clock.clone(),
    )
}

fn client(base: &str, id: &str, secret: &[u8], clock: &Arc<ManualClock>) -> SignedClient {
    SignedClient::new(reqwest::Client::new(), base, signer(id, secret, clock))
}

/// Tenant A's headers for an empty `POST /echo` signed 600 s before the server's clock.
fn stale_headers(clock: &Arc<ManualClock>) -> SignedHeaders {
    signer("tnt_a", b"key-a", clock)
        .sign_at(
            "POST",
            "/echo",
            b"",
            1_800_000_000 - 600,
            "0123456789abcdef0123",
        )
        .unwrap()
}

/// Send `POST /echo` as a raw HTTP/1.1 head with `framing` and `h`, and no body. Return the
/// response head; fail if none arrives within 5 s.
///
/// With no body sent, nothing is left unread in the server's socket, so it closes with a FIN, not
/// an RST that could cut the response short. A server that read the body first would wait for it
/// and time out.
async fn send_head(base: &str, framing: &str, h: &SignedHeaders) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let addr = base.trim_start_matches("http://");
    let mut head =
        format!("POST /echo HTTP/1.1\r\nhost: {addr}\r\n{framing}\r\nconnection: close\r\n");
    for (k, v) in h.pairs() {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
    s.write_all(head.as_bytes()).await.unwrap();
    let mut resp = Vec::new();
    let read = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        let mut buf = [0u8; 1024];
        while !resp.windows(4).any(|w| w == b"\r\n\r\n") {
            match s.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => resp.extend_from_slice(&buf[..n]),
            }
        }
    })
    .await;
    let resp = String::from_utf8_lossy(&resp).into_owned();
    assert!(read.is_ok(), "no response before the body was sent: {resp}");
    resp
}

#[tokio::test]
async fn signed_calls_reach_the_handler_with_the_verified_id() {
    let (base, clock) = serve().await;
    let r = client(&base, "tnt_a", b"key-a", &clock)
        .get("/whoami")
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(r.text().await.unwrap(), "\"tnt_a\"");
    let r = client(&base, "tnt_a", b"key-a", &clock)
        .post_json("/echo", b"{\"a\":1}")
        .await
        .unwrap();
    assert_eq!(r.text().await.unwrap(), "{\"a\":1}");
}

#[tokio::test]
async fn unsigned_wrong_key_and_other_tenants_key_get_401() {
    let (base, clock) = serve().await;
    let plain = reqwest::get(format!("{base}/whoami")).await.unwrap();
    assert_eq!(plain.status(), 401);
    // Tenant A's key under tenant B's id.
    let r = client(&base, "tnt_b", b"key-a", &clock)
        .get("/whoami")
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
    let r = client(&base, "tnt_zzz", b"key-a", &clock)
        .get("/whoami")
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
    // The fallback is guarded too.
    let r = client(&base, "tnt_a", b"wrong", &clock)
        .get("/nope")
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
}

#[tokio::test]
async fn oversized_body_is_413() {
    let (base, clock) = serve().await;
    let r = client(&base, "tnt_a", b"key-a", &clock)
        .post_json("/echo", &[b'x'; 200])
        .await
        .unwrap();
    assert_eq!(r.status(), 413);
}

#[tokio::test]
async fn a_replayed_request_gets_401() {
    use signed_request::{HEADER_EPOCH, HEADER_ID, HEADER_NONCE, HEADER_SIG, HEADER_TS};
    let (base, clock) = serve().await;
    let h = signer("tnt_a", b"key-a", &clock)
        .sign("GET", "/whoami", b"")
        .unwrap();
    let send = || {
        reqwest::Client::new()
            .get(format!("{base}/whoami"))
            .header(HEADER_ID, &h.id)
            .header(HEADER_EPOCH, &h.epoch)
            .header(HEADER_TS, &h.ts)
            .header(HEADER_NONCE, &h.nonce)
            .header(HEADER_SIG, &h.sig)
            .send()
    };
    assert_eq!(send().await.unwrap().status(), 200);
    assert_eq!(send().await.unwrap().status(), 401);
}

#[tokio::test]
async fn the_client_signs_the_target_reqwest_sends() {
    // Targets that `Url` rewrites (see `SignedClient::prepare` in src/client.rs), and percent
    // escapes and an empty query, which it keeps.
    let (base, clock) = serve().await;
    let c = client(&base, "tnt_a", b"key-a", &clock);
    for target in [
        "/x/../whoami",
        "/./whoami",
        "/whoami?a=%7e&b=%2F",
        "/a/%2e%2e/whoami",
        "/whoami?",
        "/whoami?a=b c&d=\u{e9}\u{1}\\",
        "/a\\..\\whoami",
    ] {
        let r = c.get(target).await.unwrap();
        assert_eq!(r.status(), 200, "{target}");
    }
}

#[tokio::test]
async fn a_stale_request_gets_401() {
    let (base, clock) = serve().await;
    let mut rb = reqwest::Client::new().post(format!("{base}/echo"));
    for (k, v) in stale_headers(&clock).pairs() {
        rb = rb.header(k, v);
    }
    assert_eq!(rb.send().await.unwrap().status(), 401);
}

#[tokio::test]
async fn put_json_signs_and_sends_the_body() {
    let (base, clock) = serve().await;
    let r = client(&base, "tnt_a", b"key-a", &clock)
        .put_json("/put", b"{\"a\":2}")
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(r.text().await.unwrap(), "{\"a\":2}");
}

#[tokio::test]
async fn a_stale_request_over_the_size_limit_gets_401_not_413() {
    // The clock-skew precheck runs before the Content-Length check. The body is declared, not sent.
    let (base, clock) = serve().await;
    let resp = send_head(&base, "content-length: 200", &stale_headers(&clock)).await;
    assert!(resp.starts_with("HTTP/1.1 401"), "{resp}");
}

#[tokio::test]
async fn an_unknown_key_id_with_a_streamed_oversized_body_gets_401_not_413() {
    // Chunked, so no Content-Length: only reading the body could find it too large, and the key
    // lookup runs first.
    let (base, clock) = serve().await;
    let h = signer("tnt_zzz", b"key-a", &clock)
        .sign("POST", "/echo", b"")
        .unwrap();
    let resp = send_head(&base, "transfer-encoding: chunked", &h).await;
    assert!(resp.starts_with("HTTP/1.1 401"), "{resp}");
}

#[tokio::test]
async fn the_client_refuses_a_path_that_could_change_the_destination() {
    use signed_request::client::ClientError;
    let (base, clock) = serve().await;
    let c = client(&base, "tnt_a", b"key-a", &clock);
    for path in [
        "@evil.example/whoami",
        ".evil.example/whoami",
        "whoami",
        "",
        "?a=1",
    ] {
        let err = c.get(path).await.unwrap_err();
        assert!(matches!(err, ClientError::Sign(_)), "{path}: {err:?}");
    }
    // A leading `/` stays on the base's host, even when it looks like an authority: this server
    // verifies the signature and finds no such route.
    for path in ["//evil.example/whoami", "/\\evil.example/whoami"] {
        let r = c.get(path).await.unwrap();
        assert_eq!(r.status(), 404, "{path}");
    }
}

#[tokio::test]
async fn the_client_refuses_a_path_that_would_lose_a_part() {
    // `Url` drops each of these parts without an error, so the server would get, and verify,
    // another request than the caller asked for.
    use signed_request::client::ClientError;
    let (base, clock) = serve().await;
    let c = client(&base, "tnt_a", b"key-a", &clock);
    for path in [
        "/whoami#frag",
        "/whoami?note=a#1",
        "/whoami#",
        "/who\tami",
        "/whoami?a=1\n2",
        "/whoami?a=1\r2",
        "/whoami\n",
        "/whoami ",
        "/whoami?a=\u{1}",
    ] {
        let err = c.get(path).await.unwrap_err();
        assert!(matches!(err, ClientError::Sign(_)), "{path:?}: {err:?}");
    }
    // Percent-encoded, they are sent.
    let r = c.get("/whoami?note=a%231%09%0a%20").await.unwrap();
    assert_eq!(r.status(), 200);
}

#[tokio::test]
async fn a_followed_redirect_hands_over_a_signature_that_the_real_server_accepts() {
    // Why `SignedClient::new` asks for `Policy::none()`: the host is not signed.
    use axum::http::HeaderMap;
    use axum::response::Redirect;
    async fn listen(app: Router) -> String {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        base
    }
    let (real, clock) = serve().await;
    let caught = Arc::new(std::sync::Mutex::new(None));
    let store = caught.clone();
    let other = listen(Router::new().fallback(async move |headers: HeaderMap| {
        *store.lock().unwrap() = Some(headers);
    }))
    .await;
    // The first host redirects with 303 and 307, and not to the path that was signed.
    let to = format!("{other}/elsewhere");
    let (see_other, temporary) = (Redirect::to(&to), Redirect::temporary(&to));
    let front = listen(
        Router::new()
            .route("/whoami", get(async move || see_other.clone()))
            .fallback(async move || temporary.clone()),
    )
    .await;

    // With redirects off the redirect comes back to the caller and nothing leaves.
    let off = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let c = SignedClient::new(off, &front, signer("tnt_a", b"key-a", &clock));
    assert_eq!(c.get("/whoami").await.unwrap().status(), 303);
    assert_eq!(c.get("/other").await.unwrap().status(), 307);
    assert!(caught.lock().unwrap().is_none());

    // With reqwest's default, the other host gets headers that the real server accepts.
    // `/other` is no route there: 404 is the answer to a request that verified.
    for (path, answer) in [("/whoami", 200), ("/other", 404)] {
        client(&front, "tnt_a", b"key-a", &clock)
            .get(path)
            .await
            .unwrap();
        let headers = caught.lock().unwrap().take().expect("redirect followed");
        assert_eq!(headers["referer"], format!("{front}{path}"));
        let mut rb = reqwest::Client::new().get(format!("{real}{path}"));
        for (name, value) in &headers {
            if name.as_str().starts_with("x-signed-") {
                rb = rb.header(name, value);
            }
        }
        assert_eq!(rb.send().await.unwrap().status(), answer, "{path}");
    }
}
