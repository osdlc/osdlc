---
'@osdlc/code-stats': patch
---

`countTree` and `count --rev` accept paths on Windows when the working directory is reached through an 8.3 short name such as `RUNNER~1`. The working directory and the repository root are resolved to their canonical form before they are compared, so a path inside the repository is no longer reported as outside it. An absolute path to the repository, or to a file or folder in it, is also accepted on every platform when it is written through a symbolic link or a short name. A tracked symbolic link at the end of the path is still taken as the link itself, not its target, so it adds no lines.
