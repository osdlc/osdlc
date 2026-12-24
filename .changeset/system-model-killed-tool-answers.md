---
"@osdlc/system-model": patch
---

Fixed: `runners.collectAndStore` and `runners.collectAndCache` no longer store a runner that had a tool killed by its timeout or by a signal, or that answered while command-seam's `installGroupSignalForwarding` was stopping the host. Such a runner can still answer from the files alone, as just does, without docs or parameters, and that partial answer was read back as fresh. An earlier entry for the runner stays.
