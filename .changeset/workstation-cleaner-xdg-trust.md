---
"@osdlc/workstation-cleaner": patch
---

An `XDG_*` folder from the environment is trusted only when the run's home is your account's real home. Before, a run with a throwaway `HOME` that inherited `XDG_CACHE_HOME` from the real home treated the real cache as cleanable. `jetbrains` (its `XDG_*` folders on Linux) and `agent-history` (`CLAUDE_CONFIG_DIR`) now use the default under a throwaway `HOME` when the variable points outside it. Plans, receipts and the run log are written mode 0600, and the folders made for them 0700, since they list paths in your home; a log an older version wrote is narrowed to 0600 on the next run.
