---
"@osdlc/cli-tool": minor
---

Added: `stripEach`, experimental, from the root entry, re-exported from `@osdlc/ux`: a template tag that removes terminal controls from each value on its own.

Fixed: `config list`, `set`, `unset`, `path` and `explain` print the whole line, and `unset` its whole error, when a file, key or note ends in an unfinished escape sequence. Such a value used to hide the text after it.

Fixed: `config` prints a value's DEL, C1 and bidirectional controls as `\uXXXX`, so `config get` still prints JSON that parses to the value. They used to be removed, and one in a list could hide the items after it.
