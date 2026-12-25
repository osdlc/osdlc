---
'@osdlc/workstation-cleaner': minor
---

Added: a shipped `bun` descriptor, and two descriptor fields it needs.

- `bun` prunes bun's package cache with `bun pm cache prune --max-age 30`, which removes the package versions bun downloaded more than 30 days ago. The cache is found as bun finds it: `BUN_INSTALL_CACHE_DIR`, `install.cache.dir` in the global bunfig, `BUN_INSTALL`, `XDG_CACHE_HOME`, then `~/.bun/install/cache`. Its cost is `re-download`, since bun does not record when an install last used a version. A running `bun` or `bunx` refuses it as `in-use`.
- `removes: old` marks a command that removes only what is older than an age it sets. It runs with no idle check, as `removes: unused` does, but may not say `costDescription: none`.
- `minVersion` names the first version of the command's program that has the command. The program's `--version` is read once per survey, and an older program, one that prints no version, or one whose `--version` fails or times out, counts as not on PATH: a prune is listed with a `no-prune-tool` protest and left alone. bun before 1.4.4 reads `bun pm cache prune` as `bun pm cache` and removes nothing, so the `bun` descriptor sets `minVersion: 1.4.4`.
