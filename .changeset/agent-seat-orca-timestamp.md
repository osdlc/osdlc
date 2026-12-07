---
'@osdlc/agent-seat': patch
---

The Orca host no longer throws when `orca terminal list` reports a
`lastOutputAt` number past the range a JavaScript `Date` holds; the terminal's
`lastOutputAt` is then `null`, as for a value that is not a number.
