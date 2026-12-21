# Token mode and cookie mode for the browser transport

## Decision

`connectBrowserTransport(origin)` asks `GET <origin>/api/terminal/token`. A 200 with a token is token
mode: the token goes in a header, or in the WebSocket URL, which cannot carry headers. A 404 is
cookie mode: nothing is sent but the page's same-origin cookies. Any other answer is an error.

## Why

A loopback dev server has no web login, so it guards each call with a per-boot token that the page
fetches once and holds in memory. A host behind a web-access server already authenticates the page
with a cookie, and a second secret would add nothing. One probe lets the same page run in both
without configuration. The token changes on every boot, so a 401 fetches it again.

## Consequences

- The token is in the WebSocket query in token mode, which is why it is only for loopback hosts.
- A host with another scheme implements `TerminalTransport` itself.
