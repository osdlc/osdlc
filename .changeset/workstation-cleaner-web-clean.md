---
"@osdlc/workstation-cleaner": minor
---

`serve` can clean now. Each row the clean could delete has a tick; group ticks take a plugin's or a
cost's rows that the filters show and that delete by default. A held or protested row is ticked on
its own, and that tick is a yes for that row alone, as in `clean -i`. Clean shows a dry run of the
ticked rows after the re-check (every row it would delete, the size by plugin, each held or
protested row you say yes to with its protests, each `lost` row, and what the re-check left out),
and deletes only once you confirm, as `clean --plan` does: same re-check, receipt and run log. A real
clean saves the plan of the ticked rows (the survey's plan with them as its selection, and none of
the page's yeses) in the state folder's `plans/` as `plan-<time>.json`, and the receipt names that
file, so History sizes and explains a web clean's rows as it does a CLI one. The page shows each step as it runs, then the receipt. The server takes `POST /api/clean` with the
survey's number and the ticked ids, never a plan; it refuses a stale survey, an id the survey did not
find or refused, an allow for a code a row does not carry, a real clean of rows the last dry run did
not show, and any request while a survey or another clean runs. Ctrl-C during a clean stops it after
the current row, with a `failed` receipt, and `serve` exits once it has stopped; a third Ctrl-C quits at once. For a library
caller, `clean` takes `onProgress` (`CleanEvent`, with `checked` sent once the first receipt is saved) and
`signal`, and `recheck` takes the survey's
options.
