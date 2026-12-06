---
'@osdlc/agent-install': patch
---

`agent-install` reads `RUNNER_TEMP` from the environment its context carries,
as it reads `GITHUB_PATH` and `GITHUB_OUTPUT`, rather than from the process
directly. Run as a command the two are the same; an in-process caller of the
command (a test, the conformance suite) now decides where downloads go.
