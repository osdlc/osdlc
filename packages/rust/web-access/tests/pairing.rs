//! Pairing a device with a one-time code, over real sockets.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::routing::get;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use web_access::{
    ConfigStore, DenialReason, Grant, Listen, PAIR_PATH, PairingCode, RuntimeError, ServeOptions,
    SharingRuntime, WebAccessConfig,
};

#[derive(Clone, Default)]
struct MemStore(Arc<Mutex<WebAccessConfig>>);

impl ConfigStore for MemStore {
    fn load(&self) -> Result<WebAccessConfig, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn save(&self, cfg: &WebAccessConfig) -> Result<(), String> {
        *self.0.lock().unwrap() = cfg.clone();
        Ok(())
    }
}

fn sharing(admin: bool) -> WebAccessConfig {
    WebAccessConfig {
        enabled: true,
        listen: Listen::Loopback,
        port: 0,
        admin,
        admin_link: false,
    }
}

struct App {
    runtime: SharingRuntime,
    addr: SocketAddr,
    denied: Arc<Mutex<Vec<DenialReason>>>,
    dir: TempDir,
}

async fn start(cfg: WebAccessConfig, options: ServeOptions) -> App {
    let dir = tempfile::tempdir().unwrap();
    let denied = Arc::<Mutex<Vec<DenialReason>>>::default();
    let seen = denied.clone();
    let runtime = SharingRuntime::new(MemStore::default(), dir.path().to_path_buf(), || {
        Router::new().route("/", get(|| async { "the app" }))
    })
    .with_options(ServeOptions {
        on_denied: Some(Arc::new(move |d| seen.lock().unwrap().push(d.reason))),
        ..options
    });
    let status = runtime.set(cfg).await.unwrap();
    let link = &status.share_urls.full[0];
    let addr = link["http://".len()..].split('/').next().unwrap();
    App {
        addr: addr.parse().unwrap(),
        runtime,
        denied,
        dir,
    }
}

impl App {
    async fn send(&self, method: &str, path: &str, headers: &str, body: &str) -> String {
        let host = self.addr;
        self.send_to(&host.to_string(), method, path, headers, body)
            .await
    }

    async fn send_to(
        &self,
        host: &str,
        method: &str,
        path: &str,
        headers: &str,
        body: &str,
    ) -> String {
        let mut s = TcpStream::connect(self.addr).await.unwrap();
        let len = body.len();
        let req = format!(
            "{method} {path} HTTP/1.1\r\nHost: {host}\r\n{headers}Content-Length: {len}\r\nConnection: close\r\n\r\n{body}"
        );
        s.write_all(req.as_bytes()).await.unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    async fn type_code(&self, code: &str) -> String {
        let origin = format!("Origin: http://{}\r\n", self.addr);
        let form = format!("code={code}&name=My+iPad");
        self.send("POST", PAIR_PATH, &origin, &form).await
    }

    async fn open(&self, grant: Grant) -> PairingCode {
        self.runtime.open_pairing(grant).await.unwrap()
    }
}

fn status(res: &str) -> u16 {
    res.split(' ').nth(1).unwrap().parse().unwrap()
}

/// The whole `Set-Cookie` value.
fn set_cookie(res: &str) -> &str {
    let line = res
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("set-cookie:"));
    line.expect("a cookie").split_once(':').unwrap().1.trim()
}

fn cookie_header(res: &str) -> String {
    let pair = set_cookie(res).split(';').next().unwrap();
    format!("Cookie: {pair}\r\n")
}

const PAGE: &str = "Accept: text/html,*/*;q=0.8\r\n";

#[tokio::test]
async fn a_typed_code_pairs_the_device_until_it_is_revoked() {
    let app = start(sharing(false), ServeOptions::default()).await;
    let code = app.open(Grant::Full).await;
    assert_eq!(code.urls, [format!("http://{}{PAIR_PATH}", app.addr)]);
    assert!(!code.urls[0].contains(&code.code));
    assert_eq!(app.runtime.pairing().as_ref(), Some(&code));

    let res = app.type_code(&code.code.to_lowercase()).await;
    assert_eq!(status(&res), 200, "{res}");
    let cookie = set_cookie(&res);
    let port = app.addr.port();
    assert!(cookie.starts_with(&format!("web_access_device_{port}=")));
    assert!(
        cookie.ends_with("; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000"),
        "{cookie}"
    );
    assert!(app.runtime.pairing().is_none(), "the code is used up");

    let devices = app.runtime.devices().unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].name, "My iPad");
    assert_eq!(devices[0].grant, Grant::Full);

    // The device is in, and opening a page renews its cookie.
    let cookie = cookie_header(&res);
    let res = app.send("GET", "/", &format!("{cookie}{PAGE}"), "").await;
    assert!(res.ends_with("the app"), "{res}");
    assert_eq!(cookie_header(&res), cookie);
    // A page's own request does not.
    let res = app.send("GET", "/", &cookie, "").await;
    assert!(res.ends_with("the app") && !res.to_lowercase().contains("set-cookie"));

    // The same code pairs nothing more.
    assert_eq!(status(&app.type_code(&code.code).await), 401);
    assert_eq!(app.runtime.devices().unwrap().len(), 1);

    assert!(app.runtime.revoke_device(&devices[0].id).await.unwrap());
    assert_eq!(status(&app.send("GET", "/", &cookie, "").await), 401);
}

#[tokio::test]
async fn a_browser_without_a_token_gets_the_page_and_a_script_the_text() {
    let app = start(sharing(false), ServeOptions::default()).await;
    let res = app.send("GET", "/some/page", PAGE, "").await;
    assert_eq!(status(&res), 401);
    assert!(res.contains("<form method=\"post\" action=\"/web-access/pair\">"));
    assert!(res.contains("frame-ancestors 'none'"));
    let res = app.send("GET", "/some/page", "Accept: */*\r\n", "").await;
    assert_eq!(status(&res), 401);
    assert!(!res.contains("<form"));
    let res = app.send("GET", PAIR_PATH, "", "").await;
    assert_eq!(status(&res), 200);
    assert!(res.contains("<form"));
    assert_eq!(status(&app.send("DELETE", PAIR_PATH, "", "").await), 405);
    assert!(app.denied.lock().unwrap().is_empty(), "nothing was tried");
}

#[tokio::test]
async fn five_wrong_codes_cancel_the_right_one() {
    let app = start(sharing(false), ServeOptions::default()).await;
    let code = app.open(Grant::Full).await;
    for _ in 0..5 {
        assert_eq!(status(&app.type_code("AAAA-AAAA").await), 401);
    }
    assert!(app.runtime.pairing().is_none());
    assert_eq!(status(&app.type_code(&code.code).await), 401);
    assert!(app.runtime.devices().unwrap().is_empty());
    assert_eq!(*app.denied.lock().unwrap(), [DenialReason::WrongCode; 6]);
}

#[tokio::test]
async fn a_limited_browser_gets_the_page_with_the_429() {
    let app = start(sharing(false), ServeOptions::default()).await;
    let stale = format!("{PAGE}x-web-access-token: {}\r\n", "x".repeat(43));
    for _ in 0..10 {
        assert_eq!(status(&app.send("GET", "/", &stale, "").await), 401);
    }
    let res = app.send("GET", "/", &stale, "").await;
    assert_eq!(status(&res), 429);
    assert!(res.contains("<form") && res.to_lowercase().contains("retry-after:"));
}

/// A new code each time does not get around the limit on an address, and a
/// limited address can still pair with the right one.
#[tokio::test]
async fn wrong_codes_count_toward_the_limit_on_the_address() {
    let app = start(sharing(false), ServeOptions::default()).await;
    for _ in 0..10 {
        assert_eq!(status(&app.type_code("AAAA-AAAA").await), 401);
    }
    let res = app.type_code("AAAA-AAAA").await;
    assert_eq!(status(&res), 429);
    assert!(res.to_lowercase().contains("retry-after:"));
    let code = app.open(Grant::Full).await;
    assert_eq!(status(&app.type_code(&code.code).await), 200);
}

#[tokio::test]
async fn another_origin_or_host_cannot_use_the_code() {
    let app = start(sharing(false), ServeOptions::default()).await;
    let code = app.open(Grant::Full).await;
    let form = format!("code={}", code.code);
    for origin in ["Origin: http://evil.example\r\n", "Origin: null\r\n"] {
        let res = app.send("POST", PAIR_PATH, origin, &form).await;
        assert_eq!(status(&res), 403, "{origin}");
    }
    let res = app
        .send_to("evil.example", "POST", PAIR_PATH, "", &form)
        .await;
    assert_eq!(status(&res), 421);
    let long = format!("{form}&name={}", "x".repeat(3000));
    let res = app.send("POST", PAIR_PATH, "", &long).await;
    assert_eq!(status(&res), 400);
    assert_eq!(app.runtime.pairing(), Some(code), "the code is still open");
}

#[tokio::test]
async fn a_code_needs_a_running_server_and_ends_with_it() {
    let app = start(sharing(false), ServeOptions::default()).await;
    let first = app.open(Grant::Full).await;
    let second = app.open(Grant::Read).await;
    assert_ne!(first.code, second.code);
    assert_eq!(app.runtime.pairing(), Some(second), "one code at a time");
    app.runtime.close_pairing();
    assert!(app.runtime.pairing().is_none());

    app.open(Grant::Full).await;
    let off = WebAccessConfig {
        enabled: false,
        ..sharing(false)
    };
    app.runtime.set(off).await.unwrap();
    assert!(app.runtime.pairing().is_none());
    let refused = app.runtime.open_pairing(Grant::Full).await;
    assert!(matches!(refused, Err(RuntimeError::NotRunning)));
}

/// Admin works by pairing alone: no admin link, token or file.
#[tokio::test]
async fn admin_is_paired_without_an_admin_link() {
    let app = start(sharing(true), ServeOptions::default()).await;
    let status_now = app.runtime.status().unwrap();
    assert!(status_now.admin && !status_now.admin_link);
    assert!(status_now.share_urls.admin.is_empty());
    let rotated = app.runtime.rotate(Grant::Admin).await;
    assert!(matches!(rotated, Err(RuntimeError::AdminLinkOff)));

    let code = app.open(Grant::Admin).await;
    let res = app.type_code(&code.code).await;
    assert_eq!(status(&res), 200, "{res}");
    assert_eq!(app.runtime.devices().unwrap()[0].grant, Grant::Admin);

    // Admin off cancels an open admin code and forgets the device.
    app.open(Grant::Admin).await;
    app.runtime.set(sharing(false)).await.unwrap();
    assert!(app.runtime.pairing().is_none());
    assert!(app.runtime.devices().unwrap().is_empty());
    let refused = app.runtime.open_pairing(Grant::Admin).await;
    assert!(matches!(refused, Err(RuntimeError::AdminOff)));
}

/// Turning only the link off ends the link and leaves the paired devices.
#[tokio::test]
async fn turning_the_admin_link_off_ends_it_and_keeps_admin_devices() {
    let with_link = WebAccessConfig {
        admin_link: true,
        ..sharing(true)
    };
    let both = with_link.clone();
    let app = start(with_link, ServeOptions::default()).await;
    let code = app.open(Grant::Admin).await;
    let paired = cookie_header(&app.type_code(&code.code).await);
    let link = app.runtime.status().unwrap().share_urls.admin[0].clone();
    let path = &link[link.rfind("/?token=").unwrap()..];
    assert_eq!(status(&app.send("GET", path, "", "").await), 200);

    let off = app.runtime.set(sharing(true)).await.unwrap();
    assert!(off.share_urls.admin.is_empty());
    assert_eq!(status(&app.send("GET", path, "", "").await), 401);
    assert_eq!(status(&app.send("GET", "/", &paired, "").await), 200);

    // On again it is a new link; the old one stays dead.
    assert!(!app.dir.path().join("web-access-admin-token").exists());
    let on = app.runtime.set(both).await.unwrap();
    assert_ne!(on.share_urls.admin[0], link);
    assert_eq!(status(&app.send("GET", path, "", "").await), 401);
}

#[tokio::test]
async fn an_admin_code_over_public_only_is_refused_on_the_lan() {
    let options = ServeOptions {
        public_hosts: vec!["x.example.com".to_owned()],
        admin_public_only: true,
        ..ServeOptions::default()
    };
    let app = start(sharing(true), options).await;
    let code = app.open(Grant::Admin).await;
    assert_eq!(code.urls, [format!("https://x.example.com{PAIR_PATH}")]);
    assert_eq!(status(&app.type_code(&code.code).await), 403);
    assert_eq!(*app.denied.lock().unwrap(), [DenialReason::AdminNotPublic]);
    assert!(app.runtime.devices().unwrap().is_empty());

    let code = app.open(Grant::Admin).await;
    let form = format!("code={}", code.code);
    let res = app
        .send_to("x.example.com", "POST", PAIR_PATH, "", &form)
        .await;
    assert_eq!(status(&res), 200, "{res}");
    assert!(set_cookie(&res).ends_with("; Secure"), "{res}");
}
