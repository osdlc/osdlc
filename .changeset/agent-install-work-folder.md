---
"@osdlc/agent-install": patch
---

Without `RUNNER_TEMP` or a `workDir`, downloads go to a new folder in the system temp folder that only the current user can open, and it is deleted when the install succeeds. Before, they went to one folder with a fixed name. GitHub Actions runners set `RUNNER_TEMP`, so nothing changes there.

A plan's `mkdir` step can have `private: true`, which `--dry-run` prints as `mkdir -m 700`. A `workDir` you pass should be a folder only you can write to.
