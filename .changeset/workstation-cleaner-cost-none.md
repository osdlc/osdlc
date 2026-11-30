---
"@osdlc/workstation-cleaner": minor
---

A fourth cost label, `none`: deleting the candidate costs nothing you would miss, because the data is unused or belongs to something already gone. Of the cost labels, only `lost` holds a candidate, as before; `none` holds nothing. Plans, receipts and descriptors may say `none`. A descriptor may use it only on a prune (`removes: unused`); anywhere else, or on a build folder, the descriptor is refused. `status` shows it in the cost column, and the web page and report give it a quiet pill of its own, apart from "not said".

Plans written before `none` still load. A plan that has a `none` row is refused by an older workstation-cleaner, which says it cannot read the plan: sweep again with that build.

These now say `none`, where they said `re-download`: `vscode` storage for a folder that is gone and holds no chat history, and the shipped `uv` cache, which `uv cache prune` prunes. The `pnpm` store stays `re-download`: its prune also removes packages a lockfile needs when that project has no `node_modules` right now. What is deleted, held or refused does not change.
