# web-access

Put an [axum](https://crates.io/crates/axum) app on your local network safely:
listen settings, a minted token, a request guard and a server you can stop.

A desktop or local web app often serves its UI over HTTP on loopback. Opening it
to a phone or another computer on the same network takes more than binding
`0.0.0.0`. Anything on the network can then reach it, and so can any web page
the user visits, through DNS rebinding or a cross-site request. web-access gives
the app one settings shape (on or off, which interfaces, which port), a random
token that travels in a share link, and a guard that checks every request
before the app's own handlers see it.

- **Config.** `WebAccessConfig { enabled, listen, port, admin, admin_link }`,
  serde camelCase, off and on loopback by default.
- **Tokens.** A `Token` type that holds only a well-formed token: at least 32
  characters of `A-Z a-z 0-9 - _`. A minted token is 32 random bytes in
  base64url. Tokens are kept in a directory you choose (file mode 0600 on
  Unix). There is a full token, a view-only token, and an admin token that
  exists only while the admin link is turned on.
- **Guard.** An axum middleware: `Host` allowlist, `Origin` check, path
  normalisation, token from a cookie, a header or a share link, and a grant
  (`read`, `full` or `admin`) and an access context (local or remote) on every
  request that passes.
- **Permissions.** Your table of routes and what each needs, checked against the
  context and the grant.
- **Server.** `serve` binds every address the config names, wraps your router in
  the guard and returns a handle with the share links, `replace_tokens()` and
  `stop()`. Withdrawing a token closes the connections it opened at once.
- **Sharing runtime.** `SharingRuntime` applies a stored config, rotates
  tokens and reports a status for a settings page. It restarts the server
  only when the listen setting or port changes.
- **Pairing.** A device types a one-time code and gets a token of its own, which
  you can revoke without signing the others out.

## Who it is for

Apps built on axum that run on the user's own machine and want to be reached
from their other devices: a desktop app with a web UI, a local dashboard, a dev
tool's browser view. The crate has no dependency on any desktop framework.

## When not to use it

- **On an untrusted network, without TLS.** By default the token travels over
  plain HTTP, so anyone who can read the traffic can take it. See
  [HTTPS](#https), or do not share the app there.
- **Behind a reverse proxy on the same machine.** The access context comes from
  the peer address, so every proxied request looks local. A TLS proxy on
  another machine is supported: see [Behind a TLS proxy](#behind-a-tls-proxy).
- **For user accounts.** There are no users, passwords or sessions, only tokens
  with a grant. Use a session or login crate such as `tower-sessions` or
  `axum-login`.
- **For a public server.** This is for a machine's own network, not the
  internet.

## How it compares

Each crate below covers one part of the job; none covers the whole of it.

| Crate | What it does | What web-access adds |
|---|---|---|
| `tower-http` | General middleware, including header-based auth checks | The share link, the `Host` and `Origin` checks, grants and the server |
| `axum-extra` | Cookies and typed headers | The guard built on them |
| `axum-token-auth` | Token authentication middleware | `Host` and `Origin` checks, grants, minted token files, the server |
| `axum_csrf` | A CSRF token for forms | web-access checks `Origin` against `Host` instead, with no form token |
| `tower-sessions`, `axum-login` | Sessions and user login | A different model: no users, only tokens with a grant |

web-access exists because sharing a local app needs all of these at once, in the
right order, with safe defaults.

## Install

```sh
cargo add web-access
```

The guard and the server run on Tokio, through axum.

One feature, off by default: `tls` lets `serve` speak HTTPS with your
certificate (see [HTTPS](#https)). It brings in rustls with aws-lc-rs, which
compiles C code.

## Quick start

Serve a router on loopback behind a token. `serve` refuses to listen beyond
loopback without one.

```rust
use axum::{Router, routing::get};
use web_access::{Listen, Tokens, WebAccessConfig, serve, token::Token};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let app = Router::new().route("/", get(|| async { "hello" }));

    let config = WebAccessConfig {
        enabled: true,
        listen: Listen::Loopback, // or Listen::AllInterfaces to share on the network
        port: 0,                  // 0 asks the OS for a free port
        admin: false,
        admin_link: false,
    };
    // Or token::load_or_mint(dir) to keep the token across restarts.
    let secret = Token::mint()?;
    let server = serve(app, &config, Tokens::full_only(secret)).await?;

    // Hand this link to another device: http://<ip>:<port>/?token=<token>
    println!("{}", server.share_urls()[0]);

    server.stop().await;
    Ok(())
}
```

The [guide](https://github.com/osdlc/osdlc/blob/main/packages/rust/web-access/docs/guide.md)
walks through a share link request by request, each guard check with example requests, the
permission table, tokens, the sharing runtime, what each refusal means, and the security model.

The examples run with `cargo run --example <name>`:

- [`serve_with_token`](examples/serve_with_token.rs): serve with a token, and
  what the guard does with no token, the share link and the cookie.
- [`guard_and_policy`](examples/guard_and_policy.rs): the guard and a route
  permission table in front of your own router, and what each grant may do.
- [`tokens_on_disk`](examples/tokens_on_disk.rs): token files, rotation and an
  override.
- [`mint_token`](examples/mint_token.rs): print a new token, for an override
  or a token file.
- [`sharing_runtime`](examples/sharing_runtime.rs): a settings page's view of
  sharing: turn it on, rotate a token, turn it off.
- [`local_origins`](examples/local_origins.rs): the local-origin helpers and
  the interface list.

## What the guard checks

Every request, whatever its method, passes these checks in order:

1. The `Host` header is on the allowlist or is a public name, else 421. With a
   wildcard bind, any current interface address on the bound port also
   passes. This check holds for loopback peers too: it is what stops a
   DNS-rebinding page from reading the app.
2. A mutating request, or a protocol upgrade such as a WebSocket handshake,
   that carries an `Origin` header has an allowed origin, else 403. An upgrade
   may also come from a desktop webview's own origin (`tauri://localhost`,
   `http(s)://tauri.localhost`). A public name passes only as an `https://`
   origin, on a request for a public name.
3. The path normalises, else 400: no `.` or `..` segment, no `\` and no
   encoded `/`.
4. A loopback peer passes with the `full` grant when the policy's
   `loopback_open` is set, unless the `Host` is a public name. `serve` sets it
   only when there are no tokens.
5. A `GET` with a valid `?token=` sets the cookie and answers with a small
   page that moves to the same URL without the token, so the token does not
   stay in the address bar, the history or a `Referer`. An admin token sets
   its own `web_access_admin_<port>` cookie, so opening a full or read link
   does not replace it.
6. Otherwise the `web_access_<port>` cookie, the `web_access_admin_<port>`
   cookie, the `web_access_device_<port>` cookie of a
   [paired device](#paired-devices) or the `x-web-access-token` header must hold one of the tokens, else
   401. If they hold different tokens, the highest grant wins. An address that
   keeps presenting wrong tokens gets 429 instead (see
   [Wrong tokens](#wrong-tokens)).
7. A `read` grant may not use a method other than `GET`, `HEAD` or `OPTIONS`,
   or open a WebSocket, else 403 `{"error":"read_only"}`, unless a read-safe
   rule names the route.

## Tokens

Only a `Token` can join a `Tokens` set. Only `Token::mint()` and
`Token::parse(text)` build a `Token`. `parse` accepts at least 32 characters of
`A-Z a-z 0-9 - _` and nothing else. A minted token (43 characters of base64url)
and a 64-character hex digest both pass. A token never needs escaping, so a
link, a cookie and a header all carry it as written.

The token files and an override must hold a valid token too. A file that holds
anything else, for example because it was edited by hand or emptied, is an
error that names the file. The server does not start, and the file is left as
it is. To fix it, delete the file. A new token is minted on the next start. An
override that is set but is not a token is an error that names the variable.
`token::override_from_env` reads an override from an environment variable. To
make a new token, run `cargo run -p web-access --example mint_token` or call
`Token::mint()?.to_string()`. No error ever shows the token text.

`Tokens::with` refuses the same token at two different grants, because the
higher grant would win. The same token at the same grant is ignored.

A request that passes carries its `AccessContext` (`webLocal` or `webRemote`)
and its `Grant` in the request extensions. Both are axum extractors, and both
fail closed: with no guard in front, a handler sees `webRemote` and `read`.

Under `SharingRuntime`, the guard answers `/web-access/pair` itself after check
3, so your router never sees that path. A browser that opens any other page
without a valid token gets the same pairing page with its 401 or 429. A script
gets the text.

Every response carries `Referrer-Policy: no-referrer` and
`X-Content-Type-Options: nosniff`. Wrong tokens and pairing codes, bad `Host` headers and foreign
origins, and an admin link or code refused off a public name, can be reported to a
callback (`GuardState::with_on_denied`), at most 30 a minute.

## Paired devices

Share links hand every device the same token. With `SharingRuntime`, a device
can have a token of its own, so you can cut off one and leave the rest. Your
settings page opens a one-time code, and the person types it on the device:

```rust
use web_access::{Grant, RuntimeError, SharingRuntime};

async fn pair_by_code(runtime: &SharingRuntime) -> Result<(), RuntimeError> {
    let pairing = runtime.open_pairing(Grant::Full).await?;
    println!("On the device, open {} and type {}", pairing.urls[0], pairing.code);

    // Later: `pairing()` is `None` once the code was used or ran out.
    if runtime.pairing().is_none() {
        println!("{} devices", runtime.devices()?.len());
    }
    Ok(())
}
```

- The code has eight characters, such as `K7QM-4XWP`. It works once, for five
  minutes, and five wrong codes from all addresses together cancel it. There is
  one open code at a time, and it ends with the server.
- The device gets a cookie, `web_access_device_<port>`, that lasts 400 days and
  is renewed whenever it opens a page. It stays signed in until you revoke it.
- The device names itself, so escape `Device::name` where you show it.
- The URL does not hold the code, so you can show it as a QR code.
- A person needs the code only once per device. Opening a page without being
  signed in shows the form too.
- Without [HTTPS](#https), someone who can read the network traffic can read
  the code and the cookie.

For a device that cannot show a page, such as a script on another machine, pair
it yourself:

```rust
use web_access::{Grant, RuntimeError, SharingRuntime};

async fn pair_then_revoke(runtime: &SharingRuntime) -> Result<(), RuntimeError> {
    let (device, token) = runtime.pair_device("backup script", Grant::Full).await?;
    // Hand `token` to the device for its header. It is not shown again.
    let _ = token;

    for d in runtime.devices()? {
        println!("{} (paired {}, last seen {:?})", d.name, d.paired_at, d.last_seen);
    }
    runtime.revoke_device(&device.id).await?;
    Ok(())
}
```

- `web-access-devices.json` in the token directory holds each token's SHA-256,
  never the token.
- Revoking closes the device's open connections at once. Its next request gets
  401. Nothing restarts.
- The guard refuses a device's token in a `?token=` link, so it is never in a
  URL.
- Rotating a shared token does not sign paired devices out. Turning admin off
  forgets every device paired with the `admin` grant.
- A damaged file is an error that names it, and the server does not start.
  Delete the file to forget every device.

## The admin link

`WebAccessConfig::admin` allows the `admin` grant at all. A device gets it by
pairing: `open_pairing(Grant::Admin)`.

`WebAccessConfig::admin_link` adds an admin share link, for an app whose user
wants one link that always works. It is off by default, also for a config stored
before 0.8. Pairing is the safer way in, so when your settings page lets a
person turn the link on, warn them:

- Everyone who sees the link has admin access, which usually means a shell on
  this machine. A link can leak through a chat, the browser history or a photo.
- It works until it is rotated or turned off, and one device cannot be cut off
  alone.

Turning the link off deletes its token, so an old link never works again.
Devices paired with the `admin` grant stay paired.

## Wrong tokens

An address may present ten wrong tokens in a minute. After that, a wrong token
from it is answered with `429 too many wrong tokens` and a `Retry-After` header.
The first wait is 30 seconds. Each later one is twice as long, up to 15
minutes, and an hour without a wrong token clears the count.

- Loopback is counted like any other address. IPv6 addresses are counted per
  /64.
- A valid token always passes, from a limited address too. Devices can share an
  address, for example behind a proxy, so one device's failures must not lock
  out another. This is safe because a token is too long to guess.
- A request with no token is a plain 401 and is not counted.
- A wrong pairing code counts as a wrong token. The right one always works.
- Wrong tokens refused with 429 are not reported to `on_denied`, so one address
  cannot use up the 30 reports a minute.

There is nothing to turn on, and no setting for the numbers.

## Grants and contexts

- `read` may look but not change anything; `full` may do what the context
  allows; `admin` is for what hands a peer a shell on the host. They rank in
  that order.
- Nothing has the `admin` grant while `WebAccessConfig::admin` is off, and the
  admin token exists only while [`admin_link`](#the-admin-link) is on too. While
  either is off, the guard does not hold it, so presenting it grants nothing,
  and the file is deleted.
- `AccessContext::Desktop` is for your own app's in-process calls (IPC). HTTP
  never produces it.
- What each grant may do in each context is your app's choice: write a
  `HostPolicy` with a route table and an `allows` function, and install
  `host_policy_layer` inside the guard.

## HTTPS

There are two ways to keep the token and the traffic from being read on the
network.

**A tunnel that ends TLS.** The app stays on loopback and needs no certificate.
With [Tailscale Serve](https://tailscale.com/kb/1312/serve), a device on your
tailnet opens the app at a name with a certificate browsers already trust:

```sh
tailscale serve --bg 20015   # https://<machine>.<tailnet>.ts.net -> 127.0.0.1:20015
```

Listen on `Listen::Loopback`, put `<machine>.<tailnet>.ts.net` in
`public_hosts`, and hand out the link from
`ServerHandle::public_share_urls_for`. The next section says what a public name
changes. A request through the tunnel needs a token although it arrives from
loopback.

**A certificate of your own.** Turn on the `tls` feature and give `serve_opts`
the certificate and key:

```rust
use web_access::ServeOptions;
# #[cfg(feature = "tls")]
use web_access::Tls;

# #[cfg(feature = "tls")]
fn https(cert_pem: &[u8], key_pem: &[u8]) -> Result<ServeOptions, web_access::TlsError> {
    Ok(ServeOptions {
        tls: Some(Tls::from_pem(cert_pem, key_pem)?),
        ..ServeOptions::default()
    })
}
```

- Every listen address speaks HTTPS only. `share_urls` gives `https://` links,
  the share cookies carry `Secure`, and an `Origin` must be `https://`.
- The certificate must name each address in the links, as an IP address entry
  in `subjectAltName`. A browser shows a warning for a self-signed one until
  the device is told to trust it.
- The crate does not create, store or renew the certificate.
- A client has ten seconds to finish the TLS handshake.

[`serve_tls`](examples/serve_tls.rs) is a runnable version:
`cargo run -p web-access --features tls --example serve_tls -- cert.pem key.pem`.

## Behind a TLS proxy

An app can run behind a reverse proxy that ends TLS on another machine, such as
a hosting platform's edge. The proxy forwards the public `Host`, and the peer
is the proxy, which is not loopback, so every request still needs a token. Set
these in `ServeOptions`, or on a `GuardState` you build yourself:

- `public_hosts` (`GuardState::with_public_hosts`): the public names. Each one
  is an allowed `Host`, and an allowed `Origin` only as `https://<name>` on a
  request for a public name. A request for a public name needs a token even
  from loopback, so a proxy on the same machine is covered too. The share
  cookie on a public name carries `Secure` (and is named `web_access_80` when
  the `Host` has no port), and the request carries `PublicHost` in its
  extensions (`OverTls` when `serve_opts` itself ends TLS).
  `origin_matches_public_host` is the Origin check for a handler on
  such a request. `serve` refuses to start on a name `normalize_public_host`
  drops, such as `https://app.example.com`.
- `admin_public_only` (`GuardState::with_admin_over_public_only`): the admin
  token gives `admin` only on a public name and `full` anywhere else. It
  needs at least one public name. Its link is refused off a public name and
  sets no cookie, and the admin share links are `https://<name>/?token=...`
  (`ServerHandle::public_share_urls_for`). An admin pairing code typed off a
  public name is refused and cancelled. This stops an admin link opened on
  a private address from carrying a shell credential over plain HTTP. The
  `Host` header is the client's, so this is not proof of how a request
  arrived. The token is the control.
- `cookie_max_age` (`GuardState::with_cookie_max_age`): a lifetime for the
  share cookie, so it outlives the browser session. The default is a session
  cookie. The admin link's cookie is always a session cookie. A paired
  device's cookie lasts 400 days whatever this is.

## Security notes

- Without [HTTPS](#https) the token travels in clear text. Use the crate that
  way only on networks you trust.
- Browsers do not keep cookies apart by port. A `web_access_<port>` cookie, a
  paired device's included, goes to every server on the same host name or address, so another server
  there can read the token. The port in the name only keeps two servers from
  overwriting each other's cookie. Do not run untrusted servers on the same
  address as a shared app, above all with admin access on.
- Withdrawing a token closes what it opened. `ServerHandle::replace_tokens`
  hands the running server a new set of tokens. Every connection a withdrawn
  token let in, a stream or a WebSocket included, fails all further reads and
  writes at once. Connections of the tokens that stay are left open.
  `SharingRuntime` does this when sharing or admin is turned off or a token is
  rotated. `stop()` closes every connection after a grace period. If you put
  the guard in your own server, `GuardState::replace_tokens` changes the
  tokens, but closing open connections is up to you.
- On Windows, token files get no owner-only mode. Keep the token directory in
  the user's own profile (for example under `%LOCALAPPDATA%`), where the
  default permissions keep other users out.
- See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Supported versions

Rust 1.89 or newer.

## Platforms

Linux, macOS and Windows. The one platform difference is the token file mode
described above.

## Stability

This is a 0.x crate. Breaking changes are possible between minor versions and
are listed in the [changelog](CHANGELOG.md).

Every public item is stable within the 0.8 line, except these, which are
experimental and may change in a patch release:

- `Device`
- `DevicesError`
- `SharingRuntime::pair_device`
- `SharingRuntime::revoke_device`
- `SharingRuntime::devices`
- `SharingRuntime::open_pairing`
- `SharingRuntime::pairing`
- `SharingRuntime::close_pairing`
- `PairingCode`
- `PAIR_PATH`
- `Tls`
- `TlsError`
- `ServeOptions::tls`
- `OverTls`

## Design decisions

Short notes on settled design choices are in
[docs/planning/decisions](https://github.com/osdlc/osdlc/tree/main/packages/rust/web-access/docs/planning/decisions).

## Source

The crate lives in the [osdlc/osdlc](https://github.com/osdlc/osdlc)
repository, in `packages/rust/web-access`.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT license](LICENSE-MIT) at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted
for inclusion in this crate by you, as defined in the Apache-2.0 license, shall
be dual licensed as above, without any additional terms or conditions.
