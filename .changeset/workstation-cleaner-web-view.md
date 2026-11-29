---
"@osdlc/workstation-cleaner": patch
---

A prototype web view. `workstation-cleaner report <plan.json|receipt.json> -o out.html` writes a saved plan or a receipt as one HTML file (styles inline, no script): each plugin's candidates with cost, size, idle time, default action and objections, and what a plain `clean` would delete; or each step of a clean and the space freed. `workstation-cleaner serve` opens a read-only page on 127.0.0.1, signed in by a one-time link: the plugins and their settings, the survey on a button with filters and live progress per plugin, and the receipts and run log. Nothing on the page deletes. `scripts/demo-home.mjs` builds a demo home to try them on.

`survey` takes an optional third argument, `{ onProgress }`, called with each step as it happens: a hook running, done or failed with its time and what it found, and each warning.
