---
"@osdlc/workstation-cleaner": patch
---

An `XDG_*` folder from the environment is trusted only when the run's home is your account's real home. Before, a run with a throwaway `HOME` that inherited `XDG_CACHE_HOME` from the real home treated the real cache as cleanable. `jetbrains` (its `XDG_*` folders on Linux), `vscode` and `cursor` (`VSCODE_APPDATA`, and `XDG_CONFIG_HOME` on Linux) and `agent-history` (`CLAUDE_CONFIG_DIR`) now use the default under a throwaway `HOME` when the variable points outside it; `vscode` and `cursor` now find their folders under the run's home rather than `HOME` alone. Plans, receipts and the run log are written mode 0600, and the folders workstation-cleaner keeps them in are made 0700; a folder or log an older version left readable by others is narrowed on the next write.
