---
"@osdlc/cli-tool": minor
---

`update` on `defineApp` and `runMain` says when a newer version of the tool is published. `--version` on a terminal adds the latest version and the command that installs it, such as `tool 0.20.5 (0.27.1 available: npm i -g @acme/tool)`. A run with stderr on a terminal ends with a notice on stderr, at most once a day, when the tool is a minor version or more behind, with the upgrade command for how it was installed (npm, pnpm, yarn, bun, volta, mise or npx; none for a project's own dependency). The lookup asks the npm registry at most once a day, is cached in the tool's cache directory, waits at most a second, and is silent when it fails. It is off under `CI`, with `OSDLC_NO_UPDATE_CHECK=1`, and for JSON output.
