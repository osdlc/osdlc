---
"@osdlc/workstation-cleaner": minor
---

`serve` can clean now. Each row the clean could delete has a tick; group ticks take a plugin's,
a cost's or a default action's rows, and only those that delete by default. A held row is ticked
on its own, and that tick is a yes for that row alone, as in `clean -i`. Clean shows a dry run of
the ticked rows after the re-check (how many, their size by plugin, each held row allowed with its
protests, each `lost` row, and what the re-check left out), and deletes only once you confirm, as
`clean --plan` does: same re-check, receipt and run log. The page shows each step as it runs, then
the receipt. The server takes `POST /api/clean` with the survey's number and the ticked ids, never a
plan; it refuses a stale survey, an id the survey did not find or refused, an allow for a code a row
does not carry, and any request while a survey or another clean runs. For a library caller,
`clean` takes `onProgress` (`CleanEvent`), and `recheck` takes the survey's options.
