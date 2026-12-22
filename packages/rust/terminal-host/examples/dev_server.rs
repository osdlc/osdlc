//! A loopback terminal server for browser tests and local development.
//!
//! Serves a real shell through the `http` adapter, so a browser test of a terminal client
//! exercises a real PTY rather than a fake.
//!
//! ```text
//! cargo run -p terminal-host --features http --example dev_server
//! {"port":53817,"token":"..."}
//! ```
//!
//! Stdout carries only that line, printed once the socket listens; the rest
//! goes to stderr. It exits when killed or when its stdin closes, so a dead
//! parent does not leave it behind.
//!
//! It binds `127.0.0.1` on an OS-assigned port and keeps the adapter's token-mode guard. Since
//! the test page is served from another local port, it adds `cors` outside the guard; no
//! application should mount that layer.

#[cfg(unix)]
mod imp {

    use std::net::SocketAddr;
    use std::sync::Arc;

    use axum::Router;
    use axum::extract::Request;
    use axum::http::{HeaderValue, Method, StatusCode, header};
    use axum::middleware::{self, Next};
    use axum::response::{IntoResponse, Response};
    use terminal_host::http::{TOKEN_HEADER, TerminalHttp};
    use terminal_host::{HostConfig, InProcessHost, SessionHost};
    use tokio::io::AsyncReadExt;
    use tokio::net::TcpListener;

    /// Answers every preflight with 204; adds CORS headers only for a local `Origin`.
    async fn cors(req: Request, next: Next) -> Response {
        let origin = req
            .headers()
            .get(header::ORIGIN)
            .filter(|o| o.to_str().is_ok_and(web_access::is_local_origin))
            .cloned();
        let mut res = if req.method() == Method::OPTIONS {
            StatusCode::NO_CONTENT.into_response()
        } else {
            next.run(req).await
        };
        if let Some(origin) = origin {
            let h = res.headers_mut();
            h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
            h.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_str(&format!("{TOKEN_HEADER}, content-type")).expect("static"),
            );
            h.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, OPTIONS"),
            );
            h.insert(header::VARY, HeaderValue::from_static("origin"));
        }
        res
    }

    #[tokio::main]
    pub async fn main() -> std::io::Result<()> {
        let host: Arc<dyn SessionHost> = Arc::new(InProcessHost::new(HostConfig::default()));
        let token = web_access::Token::mint()?.to_string();
        let router: Router = TerminalHttp::new(host, token.clone())
            .router()
            .layer(middleware::from_fn(cors));

        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = listener.local_addr()?.port();
        println!("{}", serde_json::json!({ "port": port, "token": token }));

        let shutdown = async {
            let mut sink = [0u8; 64];
            let mut stdin = tokio::io::stdin();
            while matches!(stdin.read(&mut sink).await, Ok(n) if n > 0) {}
        };
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(shutdown)
        .await
    }
}

#[cfg(unix)]
fn main() -> std::io::Result<()> {
    imp::main()
}

/// The example needs a Unix pseudo-terminal; elsewhere it builds and does nothing.
#[cfg(not(unix))]
fn main() {}
