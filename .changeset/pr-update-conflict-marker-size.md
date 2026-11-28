---
"@osdlc/pr-update": patch
---

The check for conflict markers a repair left, and for markers in a path rerere
says it replayed, reads each file's `conflict-marker-size` from
`.gitattributes` and matches markers at least that long. Before, it matched
only 7-character markers, so a file with longer ones passed it.
