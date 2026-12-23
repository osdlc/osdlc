---
'@osdlc/code-stats': patch
---

`countTree` and the `count` command accept paths on Windows when the working directory is reached through an 8.3 short name such as `RUNNER~1`. The working directory, the repository root and the folder of an absolute path are resolved to their canonical form before they are compared, so a path inside the repository is no longer reported as outside it.
