# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.0] - 2026-12-28

### Changed

- **Breaking:** the admin link is off unless the new
  `WebAccessConfig::admin_link` is on, also for a config stored before this
  version. With `admin` alone, a device gets the admin grant by pairing, and
  `SharingRuntime::rotate(Grant::Admin)` is `RuntimeError::AdminLinkOff`. The
  first start without it deletes the admin token, so old admin links stop
  working. Apps that pass an admin token to `serve` themselves are not affected.
- **Breaking:** `WebAccessConfig` has the new public field `admin_link`. A struct
  literal that names every field needs it.
- Under `SharingRuntime`, a browser that opens a page without a valid token gets
  the pairing page as the body of the 401 or 429. Other requests get the text as
  before.

### Added

- Pairing by a one-time code: `SharingRuntime::open_pairing`, `pairing` and
  `close_pairing`, `PairingCode` and `PAIR_PATH`. The guard serves the page where
  the device types the code, and the device stays signed in, with a cookie of its
  own, until it is revoked. Experimental.
- `guard::device_cookie_name`, `DenialReason::WrongCode`,
  `WebAccessStatus::admin_link`, and `RuntimeError::NotRunning` and `Code`.

## [0.7.0] - 2026-12-25

### Changed

- **Breaking:** `ServeOptions` has a new public field, `tls`. A struct literal
  that names every field needs `tls: None`, or `..Default::default()`.

### Added

- The guard limits wrong tokens per peer address. After ten in a minute it
  answers a wrong token from that address with 429 and `Retry-After` for 30
  seconds, then for twice as long each time, up to 15 minutes. A valid token
  always passes. Attempts refused with 429 are not reported to `on_denied`.
- `ServeOptions::tls` and `Tls::from_pem`, with the new `tls` feature: `serve`
  speaks HTTPS with the app's certificate. Links are then `https://`, the share
  cookies carry `Secure`, and an `Origin` must be `https://`. Requests carry
  `OverTls`, on which a handler checks the `Origin` with
  `origin_matches_public_host`. Experimental.
- Paired devices, each with a token of its own that can be revoked alone:
  `SharingRuntime::pair_device`, `revoke_device` and `devices`. The file holds
  hashes, not tokens. Experimental.
- The README says how to serve over HTTPS without a certificate of your own,
  through Tailscale Serve.

### Deprecated

- `Tokens::with_label`, which was experimental. It still works as `Tokens::with`
  does, and nothing ever read the label. To name a device, pair it with
  `SharingRuntime::pair_device`.

## [0.6.3](https://github.com/osdlc/osdlc/compare/web-access/v0.6.2...web-access/v0.6.3) - 2026-12-25

### Other

- match a read-safe prefix as documented, and prefer a read token in a share link
- keep a visitor signed in beside other apps' cookies, and finish a settings change that closes its own page

### Fixed

- A read-safe rule ending in `/*` no longer matches its own prefix with a
  trailing slash: `POST /notes/*` does not cover `POST /notes/`.
- `Tokens::share_token` prefers a read token to an admin one when there is no
  full token. The admin token is shared only when the set holds no other.

## [0.6.2](https://github.com/osdlc/osdlc/compare/web-access/v0.6.1...web-access/v0.6.2) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.6.1](https://github.com/osdlc/osdlc/compare/web-access/v0.6.0...web-access/v0.6.1) - 2026-11-21

### Other

- refuse HTTP/2 so connection tags stay valid ([#981](https://github.com/osdlc/osdlc/pull/981))

### Fixed

- `serve` refuses an HTTP/2 request with `505 HTTP Version Not Supported`.
  A connection's token tag assumes one request at a time. An app that embeds
  this crate and enables axum's `http2` feature (Cargo unifies features)
  would otherwise let concurrent streams overwrite each other's tag, so
  withdrawing a token could cut the wrong connection or miss one.

## [0.6.0](https://github.com/osdlc/osdlc/compare/web-access/v0.5.0...web-access/v0.6.0) - 2026-11-20

### Other

- close a withdrawn token's connections at once, and only those ([#885](https://github.com/osdlc/osdlc/pull/885))

### Added

- Public names behind a TLS-terminating reverse proxy:
  `GuardState::with_public_hosts` and `ServeOptions::public_hosts`. Each name
  is an allowed `Host`. It is an allowed `Origin` only as `https://<name>`,
  and only on a request whose `Host` is a public name. A share cookie set on a
  public name carries `Secure`. A request for a public name needs a token,
  even from a loopback peer under `loopback_open`.
- `guard::PublicHost`, which the guard puts in the request extensions of a
  request whose `Host` is a public name, and `origin_matches_public_host`, the
  Origin check for a handler on such a request.
- `guard::normalize_public_host`, the rule `with_public_hosts` keeps or drops
  a name by. It drops IP addresses and bad ports, and a written port 80 or
  443.
- `ServerHandle::public_share_urls_for`: `https://<name>/?token=` links for
  the public names.
- `ServeError::BadPublicHost` and
  `ServeError::AdminPublicOnlyWithoutPublicHosts`: `serve` refuses to start
  on a public name `normalize_public_host` drops, or on `admin_public_only`
  with no public name.
- `GuardState::with_admin_over_public_only` and
  `ServeOptions::admin_public_only`: the admin token gives `Admin` only on a
  public name and `Full` elsewhere. Its link is refused there with 401, sets
  no cookie, and is reported as `DenialReason::AdminNotPublic`. The runtime's
  admin share links are then the `https://` links on the public names.
- `GuardState::with_cookie_max_age` and `ServeOptions::cookie_max_age`: a
  `Max-Age` for the share cookie. The default is still a session cookie. The
  admin cookie never gets one.
- `guard::admin_cookie_name`. An admin token's share link sets
  `web_access_admin_<port>`, so opening a full or read link no longer replaces
  it. The guard reads both cookies, and the highest grant wins.
  `is_cookie_name` matches both names.
- `ServerHandle::replace_tokens` and `GuardState::replace_tokens`: a running
  server takes a new set of tokens. Under `serve`, every connection a
  withdrawn token let in closes at once, streams and upgraded WebSockets
  included, and the other connections stay open. A connection counts as let in by
  the token of its latest request. Under `serve`'s default policy, a
  loopback-only server is open to loopback exactly while it holds no token.
- `guard::ConnectionCut`, a handler argument that fires when the request's
  connection is closed that way or by `stop()`.

### Changed

- Breaking: `ServeOptions` has three new public fields. Code that builds it
  with every field named must add them. Code that ends with
  `..ServeOptions::default()` is unaffected.
- An admin token's share link sets the `web_access_admin_<port>` cookie, not
  `web_access_<port>`. An admin token already in `web_access_<port>` still
  works.
- Breaking: `ServerHandle::share_urls` returns a `Vec<String>`, built from the
  tokens the server holds now. It and `share_urls_for` list, for a wildcard
  bind, the addresses the machine has now, not those it had at start.
- `SharingRuntime` restarts the server only when the listen setting or port
  changes. Rotating a token, or turning admin on or off, hands the running
  server its new tokens: the withdrawn token's connections close at once, and
  the others' stay open, on the same port (also with `port: 0`). Turning
  sharing off closes every connection opened with a token at once, before the
  stop's grace period.

## [0.5.0](https://github.com/osdlc/osdlc/compare/web-access/v0.4.1...web-access/v0.5.0) - 2026-11-10

### Fixed

- *(web-access)* cut open connections on stop, admit new interface addresses ([#704](https://github.com/osdlc/osdlc/pull/704))

### Added

- `token::Token`, a type that always holds a well-formed token. Only
  `Token::mint()` and `Token::parse` build one. `mint` gives 32 random bytes in
  base64url. `parse` accepts at least `token::MIN_TOKEN_LEN` (32) characters of
  `A-Z a-z 0-9 - _` and nothing else. Minted tokens and 64-character hex
  digests both pass. `Display` and `as_str` give the text. `Debug` hides it.
  Comparing two tokens takes the same time whatever their contents. Only a
  difference in length ends the compare early.
- `token::TokenError`. It never holds token text. Its variants are
  `Malformed`, `BadFile` (names the file), `BadOverride` (names the override)
  and `Io`.
- `token::override_from_env` and `token::parse_override`. They read an
  override and refuse one that is set but is not a token.
- The `mint_token` example, which prints a new token.

### Changed

- Breaking: tokens must be well formed. A hand-set token of any other form is
  refused. Only a `Token` can join a `Tokens` set: `Tokens::with`,
  `Tokens::with_label` and `Tokens::full_only` take a `Token`, and
  `Tokens::share_token` returns one. A token file or override that holds
  anything else is an error that names the file or variable. This includes an
  empty or whitespace-only file. `SharingRuntime` does not start, and the file
  is left as it is. Before, a new token was minted over an empty file, and any
  text was accepted as a token.
- Breaking: the `token` file helpers (`load_or_mint*`, `resolve*`,
  `rotate*`) return `Result<Token, TokenError>`. `resolve` and
  `SharingRuntime::with_full_token_override` take an `Option<Token>`.
  `RuntimeError::Token` holds a `TokenError`. `share_url` and
  `ServerHandle::share_urls_for` take a `&Token`.
- Breaking: `token::mint` is removed. Use `Token::mint`.
- Breaking: `Tokens::with` and `Tokens::with_label` return
  `Result<Tokens, TokensError>`. They refuse a token that is already in the set
  with a different grant (`TokensError::Duplicate`). The guard gives a token
  its highest grant, so matching read and admin files made the Read link grant
  Admin. The same token with the same grant is ignored. Chain calls with `?` or
  `and_then`. `Tokens::full_only` cannot fail.
- A share link carries the token as written. A `?token=` or cookie value is
  compared as written. A token never needs escaping, so nothing is
  percent-encoded or decoded any more.

### Fixed

- A token file whose bytes are not UTF-8 is now `TokenError::BadFile`, like
  any other malformed file. It used to be `TokenError::Io`, so a caller that
  falls back to a one-process token on `Io` did so for a bad file.
- `ShareUrls` and `WebAccessStatus` no longer print the token in `Debug`. Each
  share link shows `token=<redacted>`.
- `ServerHandle::stop` now ends connections that are still open, such as a
  stream or an upgraded WebSocket. After the grace period for in-flight
  requests, every further read and write on them fails. They used to keep
  running on the old guard after `stop` returned. So turning sharing off, or
  rotating a token through `SharingRuntime`, did not end them.
- With `Listen::AllInterfaces`, the guard now serves an interface address that
  the machine gains after the server started, on the bound port. It used to
  answer 421 until sharing was restarted. `serve` rereads the interface list at
  most every two seconds. Share links still list only the addresses present at
  start.

## [0.4.1] - 2026-11-07

First public release. web-access puts an axum app on the local network
safely: listen settings, minted tokens, a request guard with grants and access
contexts, a route permission table, and a server that can be stopped.

### Added

- `origin_matches_host(origin, host)`, for a handler that must refuse a
  cross-origin request the guard lets through.
- `WebAccessStatus::stopped(&config)`, the status of a config with no server
  running.
- Examples: `serve_with_token`, `guard_and_policy`, `tokens_on_disk`,
  `sharing_runtime` and `local_origins`.

### Changed

- Breaking: the token header is `x-web-access-token`, renamed from
  `x-platform-token`. Send the token in the new header.
- Breaking: a valid `?token=` link now answers 200 with a page that moves to
  the clean URL, instead of a 303 redirect. The `SameSite=Strict` cookie is
  then sent even when the link was opened from another site; with the 303 it
  was not, and the page answered 401.
- Breaking: a protocol upgrade (such as a WebSocket handshake) with a foreign
  `Origin` is refused with 403, as a mutating request is. A desktop webview's
  own origin (`tauri://localhost`, `http(s)://tauri.localhost`) may upgrade.
- Breaking: a read-safe rule is matched against the raw request path, the one
  the router routes. `POST /api/search/` or `/api/%73earch` no longer counts as
  a read-safe `/api/search`, because the router may send it to another
  handler. Below a `/*` rule, an encoded name such as `my%20note` still
  matches.
- Breaking: `Listen`, `AccessContext`, `Grant`, `DenialReason`, `ServeError`,
  `RuntimeError`, `Denial`, `InterfaceAddr`, `ShareUrls` and
  `WebAccessStatus` are `#[non_exhaustive]`. A `match` needs a wildcard arm;
  build a `WebAccessStatus` with `WebAccessStatus::stopped` and set its fields.
- Breaking: the `*_named` token functions refuse a file name that is not a bare
  file name (empty, `.`, `..`, or one with a path separator).
- Breaking: an existing token file that cannot be read (for example, not
  UTF-8) is an error. It used to be replaced with a new token.
- Breaking: a `read` grant may not open a WebSocket (or any protocol upgrade)
  unless a read-safe rule names the route, since a socket can carry writes.
- Breaking: `serve` refuses `Listen::Interfaces` with no address
  (`ServeError::NoAddress`); it used to report the server as running with
  nothing bound.
- Breaking: `guard::COOKIE_PREFIX` is no longer public. Use `cookie_name` and
  `is_cookie_name`.
- `is_local_authority` and `is_local_origin` accept any letter case and refuse
  a port that is not 1 to 5 digits, so `localhost:3000.evil.com` and
  `[::1].evil.com` are not local.
- `share_url` and the share cookie percent-encode characters of the token
  outside `A-Z a-z 0-9 - . _ ~`, and the guard decodes them, so a token with
  `;` or a space works. A minted token has no such character.
- `ServerHandle::stop` waits one grace period in total, not one per listener.
  Its docs now say that it does not end connections already open.
- `Tokens` and its entries leave the tokens out of their `Debug` output.
- The crate uses axum without its default features (`http1` and `tokio`
  only), so it no longer pulls in axum's JSON, form, query or tracing support.

### Removed

- Breaking: `default_port`, a table of application-specific ports.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.4.0] - 2026-10-28 (unpublished)

#### Added

- `Grant::Admin`, ranked above `Full`, for a peer allowed to run commands on
  the host. `WebAccessConfig::admin` (off by default) mints and loads the admin
  token file and publishes `ShareUrls::admin`. While it is off the guard never
  holds the admin token, so presenting it grants nothing, and turning it off
  deletes the file. `token::load_or_mint_admin`, `rotate_admin` and
  `forget_admin`; `SharingRuntime::rotate(Grant::Admin)` works only while admin
  is on (`RuntimeError::AdminOff` otherwise); `WebAccessStatus::admin` reports
  the switch.
- `guard::cookie_name(port)` and `guard::is_cookie_name`.

#### Changed

- Breaking: the share cookie is `web_access_<port>` instead of one fixed name,
  and the guard reads only its own port's cookie, so two servers on one
  address do not overwrite each other's cookie. `guard::COOKIE_NAME` is
  removed.

### [0.3.2] - 2026-10-27 (unpublished)

#### Added

- `is_local_origin` and `is_local_authority`.
- `token::mint` is public: a token that lives for one process and is never
  written.

### [0.3.1] - 2026-10-27 (unpublished)

#### Added

- `SharingRuntime::with_full_token_file`, `with_full_token_override` and
  `with_min_override_len`. Rotating the full token follows the overridden
  token file.

### [0.3.0] - 2026-10-27 (unpublished)

#### Added

- The `runtime` module: `SharingRuntime`, `ConfigStore`, `WebAccessStatus`,
  `ShareUrls` and `RuntimeError`.
- `ServerHandle::share_urls_for(token)`. `InterfaceAddr` is `Serialize`.

#### Changed

- Breaking: `serve_with` is replaced by `serve_opts(router, config, tokens,
  ServeOptions)`.

### [0.2.0] - 2026-10-27 (unpublished)

#### Added

- The `context` module: `AccessContext` and `Grant`, stored on each request
  and read with extractors.
- The `permissions` module: `RouteRule`, `HostPolicy` and `host_policy_layer`.
- `Tokens`, any number of tokens each with a grant;
  `token::load_or_mint_read`, `rotate_read` and `rotate_named`.

#### Changed

- Breaking: `serve`, `serve_with` and `GuardState::new` take `Tokens` instead
  of an optional token.

### [0.1.2] - 2026-10-26 (unpublished)

#### Added

- `token::load_or_mint_named` and `token::resolve_named`, for an app whose
  token file already has a name of its own.

### [0.1.1] - 2026-10-26 (unpublished)

#### Added

- `default_port(app)`, a table of default ports.

### [0.1.0] - 2026-10-26 (unpublished)

#### Added

- `WebAccessConfig` and `Listen`, the guard (`GuardState`, `GuardPolicy`,
  `guard`, `Denial`), `serve`, `serve_with`, `ServerHandle`, `share_url`,
  `interfaces`, and the `token` module (`load_or_mint`, `resolve`, `rotate`).
