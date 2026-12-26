---
id: T-01
type: task
state: done
created: 2026-11-07
---

# T-01: Serve over an encrypted connection

## Goal

A token sent over plain HTTP can be read by anyone on the network who sees the
traffic ([D-04](../decisions/D-04-token-transport.md)). An app should be able
to share itself over an encrypted connection with no browser certificate
warning.

## Proposed

- Document running the app on loopback behind a tunnel that terminates TLS,
  such as Tailscale Serve, so the crate needs no change for that path.
- Then let `serve` take a certificate and key the app provides, and listen
  with TLS. A self-signed certificate comes after that.
- When TLS is on, set `Secure` on the share cookie.

## Done when

- A documented path serves the app to another machine over an encrypted
  connection with no certificate warning.
- With TLS on, the cookie carries `Secure`, and a test shows it.

## Outcome

- The README's HTTPS section documents Tailscale Serve in front of a loopback
  listen, with no certificate warning. It works through `public_hosts`.
- `ServeOptions::tls` takes a certificate and key. The TLS stream sits inside
  the crate's own listener, so withdrawing a token still cuts its connections.
  Tests cover the `Secure` cookies, the `Origin` check and the cut over TLS.
- Only HTTP/1.1 is offered, because the guard refuses HTTP/2.
- Left to the apps: creating and storing a certificate, showing its
  fingerprint, and turning the option on.
- `origin_matches_host` ignores the scheme and reads a portless `Host` as port
  80. So a request over TLS carries `OverTls`, on which a handler calls
  `origin_matches_public_host` instead. `terminal-host` does.
