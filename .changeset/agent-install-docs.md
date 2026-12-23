---
"@osdlc/agent-install": patch
---

Corrections to the README, the guide and the TSDoc; the behaviour is unchanged.

- `AgentInstallError` is thrown for refused options, a failed program and a wrong checksum. A folder, file or link that cannot be made, removed or read throws Node's own error, which the command reports as code `error`, exit 1. The docs called `AgentInstallError` the one error thrown.
- The TSDoc of `home` and `workDir` asks for absolute paths, and says that for claude `home` must be the folder `$HOME` names, since claude's installer reads that.
- HTTPS only with TLS 1.2 or later holds for the downloads this package makes, claude's install script and cursor's tarball, not for those that claude's installer and npm make. claude's install script has no checksum.
- The guide lists the programs each harness needs on the runner: bash and curl for claude, npm for codex, curl and tar for cursor.
