---
"@osdlc/workstation-cleaner": patch
---

The web view and `report` show the raw data. In `serve`, a Raw JSON button on the survey and on each receipt shows the plan (as `plan -o` would save it) or the receipt's file, pretty-printed, with Copy and Download .json; it is fetched only when asked for. Each row has a `raw` fold with its own JSON: a candidate with the objections to it, or a receipt's step. `report` puts the same folds in the file and ends with the whole file; `report --no-raw` leaves them out for a smaller file.
