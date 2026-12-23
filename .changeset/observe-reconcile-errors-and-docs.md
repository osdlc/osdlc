---
'@osdlc/observe': patch
---

Five fixes, and corrections to the README, the guide and the TSDoc.

- `decideReconcile` answers `unknown` when `quietMs` or `graceMs` is `NaN`. It used to answer `lost`. When `lastEvidence` came from a `startedAt` that does not parse, `reconcileSessions` threw at that record and did not look at the ones after it. A grace period of `NaN` ended every session with no process and no pane. Evidence that is no valid time, such as `-Infinity`, no longer stops the run when the `startedAt` does not parse either.
- `runInteractiveSession` finishes the record when `afterAttach` throws, then rethrows, as `runHeadlessSession` does for `afterExit`. A session whose host had already returned used to stay `starting`.
- `redactJson` keeps the `errors` of an `AggregateError`. They were dropped, and with them the reason that a connection or a `Promise.any` failed. A `cause` that is one of the `errors` is now written there alone.
- `appendRedactedJsonl` writes the envelope's fields when a getter on the line throws, and counts `redactor-error`. It used to reject and write nothing.
- `newSortableId` and `newRunId` drop a fraction of a millisecond in `now`. It used to put the word `undefined` in the id.

The docs now say that the envelope's strings in `appendRedactedJsonl` still pass the text filter, what a failed pass replaces, which events still apply after a session ended, that a `resumed` event leaves `ended`, when a record that reconcile ended is digested, and that `readJsonlFrom` reads nothing from a file it cannot open.
