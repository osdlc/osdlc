# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.3](https://github.com/osdlc/osdlc/compare/signed-request/v0.1.2...signed-request/v0.1.3) - 2026-12-25

### Other

- read the clock again under the cache lock
- refuse a client path that would lose a part, and correct the docs

### Fixed

- `SignedClient` sent another request than the one asked for when the path held a part that `Url`
  drops: `/orders?note=a#1` went out as `/orders?note=a`, and a tab was left out. It now refuses a
  `#`, a tab, a line break, and a space or control character at the end, with `ClientError::Sign`
  and without sending anything. Percent-encode them.
- `Verifier::verify` could accept a replay when another call dropped the nonce between its reading
  of the clock and its use of the replay cache. This took a request in the last second of its
  window and a full cache or key quota. It now reads the clock again while the cache is locked, and
  checks the window with that reading too.

### Documentation

- The audience and the key id take printable ASCII characters without spaces; the docs and the
  error texts did not say that a space is refused.
- The README says that the `reqwest` feature turns on no TLS backend, and which captured requests a
  restarted verifier accepts again.
- `SignedClient::new` says how a path is rewritten before it is signed and sent.
- A redirect that reqwest follows hands over all five signing headers, and the signature can still
  be good for one request to the real server. The docs said that only the key id and epoch leak.
- A protected router that is `nest`ed accepts a request signed for the target without the prefix.
  The docs said that it refuses every request.
- The README says that an outsider can tell a known key id from an unknown one, and `Clock` that a
  verifier reads it while its replay cache is locked.
- Corrections to what `ReplayCache` is for, what `SystemClock` does before 1970, how much memory the
  replay cache takes, and what the signature covers.

## [0.1.2](https://github.com/osdlc/osdlc/compare/signed-request/v0.1.1...signed-request/v0.1.2) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.1.1] - 2026-12-05

First public release. HMAC-SHA256 signing and verification of requests between two services that
share a per-peer key, with a clock-skew window, a bounded replay cache and optional axum and
reqwest integrations.

### Changed

- Breaking, on the wire: the signed string starts with `signed-request/v1` (was
  `det-signed-request/v1`) and the headers are `x-signed-id`, `x-signed-epoch`, `x-signed-ts`,
  `x-signed-nonce` and `x-signed-sig` (were `x-det-*`). The `HEADER_*` constants carry the new
  names, and `tests/vectors.json` is regenerated. Both peers must upgrade together.
- `SignedClient` refuses a path that does not start with `/`, and a target whose origin differs
  from the base's, with `ClientError::Sign` and without sending anything. Before, a path such as
  `@other-host/x` sent a valid signature to another host.

### Added

- `SignedClient::put_json` (feature `reqwest`): sends a PUT with an already serialised JSON body and
  a JSON content type, like `post_json`.
- `#![forbid(unsafe_code)]`.
- Tests for the `429` and `503` answers, the reject hook, `StaticKeys`, `SignedClient::put_json`,
  `SystemClock`, secret redaction in `Debug` output, concurrent duplicate requests and nesting.

### Fixed

- `Verifier::verify` read the clock twice (once for the window, once for the replay cache), so
  a request replayed in the last second of its window could be accepted. It reads the clock once
  and uses that reading for both.
- A negative `VerifierConfig::window_secs` was treated as 0 for the window check but not for how
  long a nonce is remembered, which switched replay protection off. Both now use 0.
- The axum middleware now calls the reject hook for the `413` answers (a body over the limit,
  declared or found while reading, and a body that cannot be read). The status codes are unchanged.

### Documentation

- README with install, a worked example, the `axum` and `reqwest` features, a comparison with
  other crates, limits and residual risks, and the platforms and stability notes. It states that the
  scheme is neither RFC 9421 nor AWS SigV4, and that no HTTP header other than the signing headers
  is covered by the signature.
- A doc comment on every public item, with `# Errors` and `# Panics` sections; the accepted range
  of `Signer::sign_at` (timestamps and epochs the verifier refuses); corrections to the stated
  verification order and the default per-key quota.
- Examples (`sign_and_verify`, `key_rotation`, `protect_router`, `signed_client`) that the test
  suite runs; the `ignore`d doc example of the middleware is now a running doc-test.
- `LICENSE-MIT`, `LICENSE-APACHE`, `SECURITY.md` and `CONTRIBUTING.md`.
- docs.rs builds with all features.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.1.0] - 2026-11-07 (unpublished)

#### Added

- First version: canonical signing string (`det-signed-request/v1`) over direction,
  audience, key id, epoch, method, the request target as sent, timestamp, nonce and the body's
  SHA-256; `Signer`; `Verifier` with a clock-skew window, a bounded nonce replay cache and a
  constant-time compare; golden vectors in `tests/vectors.json`; feature `axum` (middleware and
  `KeyResolver`); feature `reqwest` (`SignedClient`).
- Strict header parsing (lowercase hex, plain-digit epoch and timestamp); a per-key-id replay quota
  (`VerifierConfig::replay_per_key`, 429 in the middleware); cheap checks (header shape, window,
  declared size, key lookup) before the body is read; `SignedClient` signs the `Url` it sends.
- `tests/gen_vectors.py` regenerates `tests/vectors.json` independently of the crate.
