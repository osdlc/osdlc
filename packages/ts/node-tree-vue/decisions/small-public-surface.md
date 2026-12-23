# Keep the public surface small, and mark what is not settled

## Decision

- `useNodeTree`, `defineNodeSource` and `NodeTreePane` are stable, with the types they use. Every other export is `@experimental`.
- `branchKey` is not exported. It is a cache-key helper that no host needs.
- `setFanOutPolicy` stays public and `@experimental`. It sets module state, for everything on the page that uses the same copy of the package, and its TSDoc and README say so.

## Why

The three stable exports are what the known consumers use, unchanged for months. The rest is newer or serves fewer hosts. Marking it keeps the freedom to change it before 1.0.

`branchKey` returns a string key that nothing splits apart again. A host that holds an address does not need the key.

A global policy is easy to misuse in a test or in two libraries. A per-call option would be safer, but it would change the shape of `useScopedRead`. That change waits for a user who asks for it.

## Consequences

- The README lists the experimental exports, and a test compares the list with the `@experimental` tags.
- A change to a stable export is listed in the CHANGELOG under "Breaking".
