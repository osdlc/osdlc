---
"@osdlc/cli-tool": patch
---

`safeLine` removes terminal controls before it shows line feeds and tabs as `\n` and `\t`. Before, an unfinished CSI such as `ESC [31` ended on the `\` of an escaped line feed, and the line break vanished from the output.

`renderError` and `renderFailure` each make their own parts safe by themselves, then join them: the name and the message for `renderError`, and the hint too for `renderFailure`. Before, an escape sequence left unfinished in one part could take the next part, as an unfinished title in the message took the hint.

`renderError` and `renderFailure` leave out the `<name>: ` prefix when the name is empty once made safe. Before, a name of controls alone, such as `ESC [31m`, left the line starting with `: `. `renderFailure` likewise leaves out a hint that is empty once made safe, where it used to leave a trailing space.

The first two follow the Rust twin, `osdlc-cli-tool`, which has the name fix too. Both now run the shared `cli-tool` conformance suite.
