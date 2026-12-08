---
"@osdlc/cli-tool": patch
---

`safeLine` removes terminal controls before it shows line feeds and tabs as `\n` and `\t`. Before, an unfinished CSI such as `ESC [31` ended on the `\` of an escaped line feed, and the line break vanished from the output.

`renderError` and `renderFailure` make the name, the message and the hint safe each by itself, then join them. Before, an escape sequence left unfinished in one part could take the next part, as an unfinished title in the message took the hint.

These follow the Rust twin, `osdlc-cli-tool`. Both now run the shared `cli-tool` conformance suite.
