//! Serve over HTTPS with a certificate and key you have as PEM files.
//!
//! ```sh
//! cargo run -p web-access --features tls --example serve_tls -- cert.pem key.pem
//! ```

use axum::{Router, routing::get};
use web_access::token::Token;
use web_access::{Listen, ServeOptions, Tls, Tokens, WebAccessConfig, serve_opts};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (Some(cert), Some(key)) = (args.next(), args.next()) else {
        return Err("usage: serve_tls <cert.pem> <key.pem>".into());
    };
    let options = ServeOptions {
        tls: Some(Tls::from_pem(&std::fs::read(cert)?, &std::fs::read(key)?)?),
        ..ServeOptions::default()
    };
    let config = WebAccessConfig {
        enabled: true,
        listen: Listen::AllInterfaces,
        ..WebAccessConfig::default()
    };
    let app = Router::new().route("/", get(|| async { "hello over TLS\n" }));
    let server = serve_opts(app, &config, Tokens::full_only(Token::mint()?), options).await?;
    // https://<ip>:<port>/?token=<token>, one per address of this machine.
    for link in server.share_urls() {
        println!("{link}");
    }
    std::future::pending::<()>().await;
    Ok(())
}
