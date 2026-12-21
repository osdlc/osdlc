# Tauri is plugged in by the host

## Decision

`createTauriTransport({ invoke, Channel })` takes the two functions from the host. The package does
not import `@tauri-apps/api` and does not list it as a dependency, optional or peer.

## Why

A browser-only host would otherwise install and bundle the Tauri API for code it never runs, and the
package would have to track Tauri's major versions. The transport needs only two functions, so
passing them costs the host one import. `isTauri()` stays, because it reads a window global.

## Consequences

- A test passes a fake `invoke` and `Channel`, with no module mocking.
- A Tauri host adds `@tauri-apps/api` itself.
