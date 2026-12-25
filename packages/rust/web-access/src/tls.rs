//! TLS for `serve`: the app's certificate, and the stream a connection is
//! read through.

use std::io;
use std::pin::Pin;
use std::task::{Context, Poll};

use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;

#[cfg(feature = "tls")]
use {
    rustls::pki_types::pem::PemObject as _,
    rustls::pki_types::{CertificateDer, PrivateKeyDer},
    std::future::Future as _,
    std::sync::Arc,
    std::time::Duration,
    tokio_rustls::TlsAcceptor,
    tokio_rustls::server::TlsStream,
};

/// How long a client may take over the TLS handshake before its connection is
/// closed.
#[cfg(feature = "tls")]
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// A certificate and its private key, for [`crate::ServeOptions::tls`]. Build
/// one with `Tls::from_pem`, which needs the crate's `tls` feature. Without
/// that feature there is no way to make one.
///
/// The crate does not create, store or renew certificates.
///
/// **Experimental.**
#[derive(Clone)]
pub struct Tls(Inner);

#[cfg(feature = "tls")]
type Inner = TlsAcceptor;
/// No value of this type exists, so neither does a [`Tls`].
#[cfg(not(feature = "tls"))]
type Inner = std::convert::Infallible;

impl std::fmt::Debug for Tls {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Tls(<redacted>)")
    }
}

/// Why [`Tls::from_pem`] refused a certificate or key. It never holds key
/// text.
///
/// **Experimental.**
#[cfg(feature = "tls")]
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum TlsError {
    /// The certificate PEM holds no certificate, or a malformed one.
    #[error("the certificate PEM holds no readable certificate")]
    BadCertificate,
    /// The key PEM holds no private key, or a malformed one.
    #[error("the key PEM holds no readable private key")]
    BadKey,
    /// The key does not belong to the certificate, or TLS cannot use one of
    /// them.
    #[error("the certificate and key cannot be used together: {0}")]
    Unusable(String),
}

#[cfg(feature = "tls")]
impl Tls {
    /// The certificate chain in `cert_pem`, the server's own certificate
    /// first, and its private key in `key_pem` (PKCS#8, PKCS#1 or SEC1).
    ///
    /// The certificate must name every address the app is opened on, as an IP
    /// address entry (`subjectAltName`) for a link such as
    /// `https://192.168.1.5:20015/`. The dates and names are the browser's to
    /// check, not this function's.
    ///
    /// # Errors
    ///
    /// [`TlsError`] when either PEM cannot be read or the two do not match.
    pub fn from_pem(cert_pem: &[u8], key_pem: &[u8]) -> Result<Self, TlsError> {
        let chain: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(cert_pem)
            .collect::<Result<_, _>>()
            .map_err(|_| TlsError::BadCertificate)?;
        if chain.is_empty() {
            return Err(TlsError::BadCertificate);
        }
        let key = PrivateKeyDer::from_pem_slice(key_pem).map_err(|_| TlsError::BadKey)?;
        let unusable = |e: rustls::Error| TlsError::Unusable(e.to_string());
        // The provider is named, so an app that also links another one does
        // not have to install a process default.
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let mut config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(unusable)?
            .with_no_client_auth()
            .with_single_cert(chain, key)
            .map_err(unusable)?;
        // The guard refuses HTTP/2, so do not let a browser choose it.
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(Self(TlsAcceptor::from(Arc::new(config))))
    }
}

/// What a connection is read and written through.
pub(crate) enum Transport {
    Plain(TcpStream),
    /// Reading or writing drives the handshake, then moves on to `Tls`.
    #[cfg(feature = "tls")]
    Handshake(Box<Handshake>),
    #[cfg(feature = "tls")]
    Tls(Box<TlsStream<TcpStream>>),
    /// The handshake failed or timed out, and the socket is closed.
    #[cfg(feature = "tls")]
    Failed,
}

#[cfg(feature = "tls")]
pub(crate) struct Handshake {
    accept: tokio_rustls::Accept<TcpStream>,
    deadline: Pin<Box<tokio::time::Sleep>>,
}

impl Transport {
    pub(crate) fn new(io: TcpStream, tls: Option<&Tls>) -> Self {
        match tls {
            None => Self::Plain(io),
            #[cfg(feature = "tls")]
            Some(Tls(acceptor)) => Self::Handshake(Box::new(Handshake {
                accept: acceptor.accept(io),
                deadline: Box::pin(tokio::time::sleep(HANDSHAKE_TIMEOUT)),
            })),
            #[cfg(not(feature = "tls"))]
            Some(Tls(never)) => match *never {},
        }
    }

    /// The stream to use, once any handshake is done.
    #[cfg_attr(not(feature = "tls"), allow(unused_variables))]
    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<&mut dyn Duplex>> {
        #[cfg(feature = "tls")]
        if let Self::Handshake(h) = self {
            match Pin::new(&mut h.accept).poll(cx) {
                Poll::Ready(Ok(stream)) => *self = Self::Tls(Box::new(stream)),
                Poll::Ready(Err(e)) => {
                    *self = Self::Failed;
                    return Poll::Ready(Err(e));
                }
                Poll::Pending => {
                    std::task::ready!(h.deadline.as_mut().poll(cx));
                    *self = Self::Failed;
                    return Poll::Ready(Err(io::ErrorKind::TimedOut.into()));
                }
            }
        }
        Poll::Ready(Ok(match self {
            Self::Plain(io) => io,
            #[cfg(feature = "tls")]
            Self::Tls(io) => &mut **io,
            #[cfg(feature = "tls")]
            Self::Handshake(_) | Self::Failed => {
                return Poll::Ready(Err(io::ErrorKind::NotConnected.into()));
            }
        }))
    }
}

/// A stream in both directions.
trait Duplex: AsyncRead + AsyncWrite + Unpin {}
impl<T: AsyncRead + AsyncWrite + Unpin> Duplex for T {}

impl AsyncRead for Transport {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(std::task::ready!(self.poll_ready(cx))?).poll_read(cx, buf)
    }
}

impl AsyncWrite for Transport {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(std::task::ready!(self.poll_ready(cx))?).poll_write(cx, buf)
    }

    fn poll_write_vectored(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        Pin::new(std::task::ready!(self.poll_ready(cx))?).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        match self {
            Self::Plain(io) => io.is_write_vectored(),
            // rustls gathers the slices into one record.
            #[cfg(feature = "tls")]
            Self::Handshake(_) | Self::Tls(_) | Self::Failed => true,
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match &mut *self {
            Self::Plain(io) => Pin::new(io).poll_flush(cx),
            // Nothing was written yet.
            #[cfg(feature = "tls")]
            Self::Handshake(_) | Self::Failed => Poll::Ready(Ok(())),
            #[cfg(feature = "tls")]
            Self::Tls(io) => Pin::new(&mut **io).poll_flush(cx),
        }
    }

    /// A connection that never finished its handshake is closed as it is.
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match &mut *self {
            Self::Plain(io) => Pin::new(io).poll_shutdown(cx),
            #[cfg(feature = "tls")]
            Self::Handshake(_) | Self::Failed => Poll::Ready(Ok(())),
            #[cfg(feature = "tls")]
            Self::Tls(io) => Pin::new(&mut **io).poll_shutdown(cx),
        }
    }
}

#[cfg(all(test, feature = "tls"))]
pub(crate) mod tests {
    use std::net::SocketAddr;

    use axum::Router;
    use axum::routing::post;
    use rustls::pki_types::ServerName;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tokio_rustls::TlsConnector;
    use tokio_rustls::client::TlsStream as ClientStream;

    use super::*;
    use crate::test_support::long_lived_router;
    use crate::token::Token;
    use crate::{Grant, ServeOptions, ServerHandle, Tokens, WebAccessConfig, serve_opts};

    const FULL: &str = "s3cret-token-0123456789abcdefghij";
    const ADMIN: &str = "admin-token-0123456789abcdefghijk";

    fn tok(text: &str) -> Token {
        Token::parse(text).unwrap()
    }

    /// A self-signed certificate for 127.0.0.1, and a client that trusts it
    /// alone.
    pub(crate) fn cert() -> (Tls, TlsConnector) {
        let made = rcgen::generate_simple_self_signed(["127.0.0.1".to_owned()]).unwrap();
        let tls = Tls::from_pem(
            made.cert.pem().as_bytes(),
            made.signing_key.serialize_pem().as_bytes(),
        )
        .unwrap();
        let mut roots = rustls::RootCertStore::empty();
        roots.add(made.cert.der().clone()).unwrap();
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let mut client = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        // As a browser offers them.
        client.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        (tls, TlsConnector::from(Arc::new(client)))
    }

    async fn server(tls: Tls) -> ServerHandle {
        let cfg = WebAccessConfig {
            enabled: true,
            port: 0,
            ..WebAccessConfig::default()
        };
        let tokens = Tokens::full_only(tok(FULL))
            .with(tok(ADMIN), Grant::Admin)
            .unwrap();
        let options = ServeOptions {
            tls: Some(tls),
            public_hosts: vec!["app.example.com".to_owned()],
            ..ServeOptions::default()
        };
        let app: Router = long_lived_router().route("/save", post(|| async { "saved" }));
        serve_opts(app, &cfg, tokens, options).await.unwrap()
    }

    async fn connect(client: &TlsConnector, addr: SocketAddr) -> ClientStream<TcpStream> {
        let tcp = TcpStream::connect(addr).await.unwrap();
        let name = ServerName::from(addr.ip());
        client.connect(name, tcp).await.unwrap()
    }

    /// Send `head` with `Connection: close` and read the whole answer.
    async fn ask(client: &TlsConnector, addr: SocketAddr, head: &str) -> String {
        let mut s = connect(client, addr).await;
        let req = format!("{head}\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).await.unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.unwrap();
        String::from_utf8(out).unwrap()
    }

    async fn read_until(s: &mut ClientStream<TcpStream>, until: &str) {
        let mut seen = String::new();
        let mut buf = [0u8; 1024];
        while !seen.contains(until) {
            let n = s.read(&mut buf).await.unwrap();
            assert_ne!(n, 0, "closed before {until:?}: {seen}");
            seen.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
    }

    #[tokio::test]
    async fn a_share_link_works_over_tls_and_its_cookies_are_secure() {
        let (tls, client) = cert();
        let server = server(tls).await;
        let addr = server.addrs()[0];
        assert_eq!(
            server.share_urls(),
            [format!("https://{addr}/?token={FULL}")]
        );

        for (token, cookie) in [(FULL, "web_access"), (ADMIN, "web_access_admin")] {
            let head = format!("GET /?token={token} HTTP/1.1\r\nHost: {addr}");
            let res = ask(&client, addr, &head).await;
            assert!(res.starts_with("HTTP/1.1 200"), "{res}");
            let port = addr.port();
            let set = format!(
                "set-cookie: {cookie}_{port}={token}; HttpOnly; SameSite=Strict; Path=/; Secure\r\n"
            );
            assert!(res.contains(&set), "{res}");

            let head = format!("GET / HTTP/1.1\r\nHost: {addr}\r\nCookie: {cookie}_{port}={token}");
            let res = ask(&client, addr, &head).await;
            assert!(
                res.starts_with("HTTP/1.1 200") && res.ends_with("ok"),
                "{res}"
            );
        }
        let head = format!("GET / HTTP/1.1\r\nHost: {addr}");
        let res = ask(&client, addr, &head).await;
        assert!(res.starts_with("HTTP/1.1 401"), "{res}");
        server.stop().await;
    }

    #[tokio::test]
    async fn an_origin_must_be_https_and_a_portless_host_is_on_443() {
        let (tls, client) = cert();
        let server = server(tls).await;
        let addr = server.addrs()[0];
        let own = addr.to_string();
        let public = "app.example.com";
        for (host, origin, status) in [
            (own.as_str(), format!("https://{own}"), 200),
            (&own, format!("http://{own}"), 403),
            (&own, "https://evil.example".to_owned(), 403),
            (public, format!("https://{public}"), 200),
            (public, format!("http://{public}"), 403),
        ] {
            let head = format!(
                "POST /save HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin}\r\n\
                 x-web-access-token: {FULL}\r\nContent-Length: 0"
            );
            let res = ask(&client, addr, &head).await;
            assert!(
                res.starts_with(&format!("HTTP/1.1 {status}")),
                "{host} {origin}: {res}"
            );
        }
        let head = format!("GET /?token={FULL} HTTP/1.1\r\nHost: {public}");
        let res = ask(&client, addr, &head).await;
        assert!(res.contains("set-cookie: web_access_443="), "{res}");
        server.stop().await;
    }

    #[tokio::test]
    async fn withdrawing_a_token_cuts_its_upgraded_connection_and_no_other() {
        let (tls, client) = cert();
        let server = server(tls).await;
        let addr = server.addrs()[0];
        let mut open = Vec::new();
        for token in [ADMIN, FULL] {
            let mut s = connect(&client, addr).await;
            let req = format!(
                "GET /up HTTP/1.1\r\nHost: {addr}\r\nOrigin: https://{addr}\r\n\
                 x-web-access-token: {token}\r\nConnection: upgrade\r\nUpgrade: echo\r\n\r\n"
            );
            s.write_all(req.as_bytes()).await.unwrap();
            read_until(&mut s, "\r\n\r\n").await;
            s.write_all(b"ping").await.unwrap();
            read_until(&mut s, "ping").await;
            open.push(s);
        }
        server.replace_tokens(Tokens::full_only(tok(FULL)));
        let mut buf = [0u8; 8];
        let cut = tokio::time::timeout(Duration::from_secs(2), open[0].read(&mut buf)).await;
        assert!(matches!(cut, Ok(Ok(0) | Err(_))), "{cut:?}");
        open[1].write_all(b"ping").await.unwrap();
        read_until(&mut open[1], "ping").await;
        drop(open);
        server.stop().await;
    }

    /// Neither a client that says nothing nor one that speaks plain HTTP gets
    /// an answer, and neither holds up the next client.
    #[tokio::test]
    async fn a_client_that_does_not_finish_the_handshake_blocks_no_one() {
        let (tls, client) = cert();
        let server = server(tls).await;
        let addr = server.addrs()[0];
        let silent = TcpStream::connect(addr).await.unwrap();
        let mut plain = TcpStream::connect(addr).await.unwrap();
        let req = format!("GET / HTTP/1.1\r\nHost: {addr}\r\nx-web-access-token: {FULL}\r\n\r\n");
        plain.write_all(req.as_bytes()).await.unwrap();

        let head = format!("GET / HTTP/1.1\r\nHost: {addr}\r\nx-web-access-token: {FULL}");
        let res = tokio::time::timeout(Duration::from_secs(5), ask(&client, addr, &head))
            .await
            .expect("not held up");
        assert!(res.starts_with("HTTP/1.1 200"), "{res}");

        let mut out = Vec::new();
        let _ = plain.read_to_end(&mut out).await;
        assert!(!String::from_utf8_lossy(&out).contains("HTTP/1.1"));
        drop(silent);
        server.stop().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_stalled_handshake_times_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let _silent = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (io, _) = listener.accept().await.unwrap();
        let mut stream = Transport::new(io, Some(&cert().0));
        let start = tokio::time::Instant::now();
        let mut buf = [0u8; 1];
        let e = stream.read(&mut buf).await.unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::TimedOut);
        assert_eq!(start.elapsed().as_secs(), HANDSHAKE_TIMEOUT.as_secs());
        // Read again: an error, not a panic.
        assert!(stream.read(&mut buf).await.is_err());
    }

    #[test]
    fn from_pem_says_what_is_wrong_and_debug_shows_nothing() {
        let one = rcgen::generate_simple_self_signed(["a.example".to_owned()]).unwrap();
        let two = rcgen::generate_simple_self_signed(["b.example".to_owned()]).unwrap();
        let (cert, key) = (one.cert.pem(), one.signing_key.serialize_pem());
        let other_key = two.signing_key.serialize_pem();
        let made = |c: &str, k: &str| Tls::from_pem(c.as_bytes(), k.as_bytes());
        assert!(matches!(made("", &key), Err(TlsError::BadCertificate)));
        assert!(matches!(made(&cert, ""), Err(TlsError::BadKey)));
        assert!(matches!(made(&cert, &cert), Err(TlsError::BadKey)));
        assert!(matches!(
            made(&cert, &other_key),
            Err(TlsError::Unusable(_))
        ));
        let ok = made(&cert, &key).unwrap();
        assert_eq!(format!("{ok:?}"), "Tls(<redacted>)");
    }
}
