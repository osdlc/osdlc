---
"@osdlc/agent-seat": minor
---

The Orca and Herdr app builders and parsers load on their own, and take the inputs a caller driving those apps needs.

- `@osdlc/agent-seat/orca` and `@osdlc/agent-seat/herdr-app` hold each host's argv builders and reply parsers. They load neither zod nor the root of `@osdlc/detect-harness`, so a caller that only borrows them does not pay for importing the rest of the package. The parsers that were not exported before are exported from these paths: `parseOrcaCreatedHandle`, `parseOrcaSendResponse`, `parseOrcaFindResponse`, `isOrcaHandleStale`, `parseHcRunAddress`, `parseHcTerminals`, `hcSendReceipt` and `parseHerdrAppSpaces`, among others. The root still exports what it did.
- `orcaCreateArgv` opens a plain shell for an empty `argv` (no `--command`), and leaves out `--title` when the title is missing or empty, so Orca names the tab. Its request type is `OrcaCreateRequest`. The Orca host still refuses an empty `argv`, as every host does.
- `orcaCloseArgv(handle, { tab: true })` closes the terminal's tab too (`--tab`).
- `orcaSendArgv(handle, text, { waitSubmitSecs })` sets how long the send waits for the turn to start; it is still 10 seconds by default (`ORCA_SEND_WAIT_SUBMIT_SECS`), and a wait that is not a whole number of seconds, or is negative, throws a `RangeError`.
- `parseOrcaTerminalList` reads every field of an `orca terminal list --json` entry, `tabId`, `title`, `connected`, `writable` and `preview` included, and `parseOrcaTruncatedTotal` reads a truncated listing's `totalCount`.
- `herdrAppDoArgv` takes any JSON value as an argument (`JsonValue`), such as `focus: false` and an `argv` array for `space.new`.
- The Orca host keeps a truncated listing's first page, marked incomplete, when the re-list with `--limit` is not a listing. It used to return no terminals, marked complete.
