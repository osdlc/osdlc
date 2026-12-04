---
"@osdlc/pr-update": minor
---

`standaloneTargetHome(cfg, { env, git })` is the standalone run's `Ports.targetHome` on its own, for a library host: each repository's run worktrees, kept trees and attempt records go where `pr-update` itself puts them, so `pr-update kept push` finds a host's kept tree. It reads only `attempts`, `lease` and `repair.timeout_seconds` from `cfg`. `standalonePorts` builds its `targetHome` with it.
