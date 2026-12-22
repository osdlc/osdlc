---
"@osdlc/cli-tool": patch
---

Fixes, and corrections to the README, guides and TSDoc.

- A command tree reads clusters of short flags as the parser does. `-fh` shows the help; it used to run the command. In `tool -vC ../x branch`, `../x` is the value of `-C`; it used to be reported as an unknown command. Before the command word, only the app's global flags are read this way.
- `defineCli`: a `valueAfterEquals` flag's name given as another flag's value (`--message --remote`) is passed on as written, not as `--remote=`.
- The document schema of a strict or loose output, or one with a catchall, keeps that, so `schema`, `App.documentContract`, `checkOutput`, `runApp` and the MCP and HTTP schemas say which other fields are allowed.
- `config get` of a key above settings that have no value exits 1 instead of printing `{}`, and naming two layers names the flags as they are typed (`--project-local`).
- `runMain` reports an error thrown by the `devlink` hook as one line and exit 1, as it does for `main`. It used to end with an unhandled rejection and a stack trace.
- `./http`: with `port` 80, a `Host` with no port is accepted. `serveHttp` sends every `Set-Cookie` of a response, not only the last, and the request URL's host is always `127.0.0.1`, also for a target such as `//name/path`.
- `./devlink`: `dev --help` lists the project layer for a spec that has it. `renderLauncher` with `cwdLayer` and no `suppressors` writes a whole sentence in its header comment; such a tool renders its committed launcher again.
