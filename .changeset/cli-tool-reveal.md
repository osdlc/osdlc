---
"@osdlc/cli-tool": minor
---

`reveal` and `revealLine`, experimental, from the root entry, re-exported from `@osdlc/ux`: untrusted text with each hidden character shown as `\u{XXXX}` (uppercase hex, at least four digits) instead of removed, so `ESC [31m` shows as `\u{001B}[31m`. They cover the C0, DEL and C1 controls, the bidirectional controls, the zero-width characters, the invisible format and filler characters, the line and paragraph separators and the tag characters. `reveal` keeps line feeds and tabs. `revealLine` shows them, and carriage returns, as `\n`, `\t` and `\r`, so the text stays on one line. The Rust twin has `reveal` and `reveal_line`, and both run the same conformance cases.
