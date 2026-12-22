---
"@osdlc/workstation-cleaner": patch
---

The README has a Stability section. The package stays on 0.x. `./plugin`, `./testing` and the rest of the main entry are stable: a change that breaks one comes only in a minor release marked **Breaking:**. The main entry's command-line and web-view parts are marked `@experimental` and may change in any minor release: the plan and receipt file functions, the result summaries (`summarize`, `summaryText`, `outcomeOf`), the selection checks, loading plugins and descriptors as the command line does, and a few helpers the built-in plugins share. Nothing is removed. A test fails when the README's list and the `@experimental` tags disagree.
