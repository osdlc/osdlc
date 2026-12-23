---
id: D-08
type: decision
state: accepted
created: 2026-11-08
---

# D-08: Claim, update and release are exported helpers

## Decision

`claim`, `updateWithRetry` and `release` are exported functions. They were guide recipes that each
caller copied. They are built from the five operations (D-01) and add only the bounded retry that
re-reads after a lost swap.

Every payload rule is a callback: `claim` takes `build`, `isLive` and `isMine`, and
`updateWithRetry` takes `change`. The library still never reads a payload (D-04). It passes the
caller's decoded value to the caller's functions and writes what they return. A lease with no payload
file, or one that is not JSON, counts as not live, and `change` sees it as `null`. A read that git
fails is a `GitFailed`, never an empty lease.

This amends D-01 only above the five operations: each operation stays one attempt and reports a
lost swap as `CasFailed`. The helpers retry by calling them again, a bounded number of times, and
throw `CasFailed` when every pass lost. A caller that wants another policy uses the operations.

`renew`, listing and release-with-archive stay recipes: they are one call, or depend on policy.

Two more generic parts follow the same rule. `refKey(prefix, key)` makes a safe, readable ref name
for any string (sanitized, cut, with a short sha256 of the key to keep distinct keys apart).
`refStore<T>` is a keyed store of records, one ref per key under a prefix: `load` fetches the
namespace once, `get` and `entries` read that view, `update` is `updateWithRetry` that keeps the
view in sync, and `prune(isStale)` deletes a record only after reading it again and only at the sha
it read (`release`). `decode`, `change` and `isStale` are the caller's, so the payload is still the
caller's (D-04). The store owns everything under its prefix.

## Why

Two callers (a lock and a record store) wrote the same read, decide, swap, read-again loop, and the
loop is where the mistakes are: an unpinned delete, a retry that does not re-read, no bound.
Callbacks keep the payload the caller's while the loop is shared and tested once.
