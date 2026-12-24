---
"@osdlc/system-model": patch
---

Fixed: `runners.collectAndStore` and `runners.collectAndCache` no longer store a runner that had not answered when `signal` aborted. A runner whose tool was killed by the abort can still answer from the files alone, as just does, without docs or parameters, and that partial answer was read back as fresh. An earlier entry for the runner stays, and runners that had answered are still stored.
