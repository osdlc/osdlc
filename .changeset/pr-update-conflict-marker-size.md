---
"@osdlc/pr-update": patch
---

The check for conflict markers a repair left, and for markers in a path rerere
says it replayed, reads each file's `conflict-marker-size` from
`.gitattributes` and matches markers of exactly that length, as
`git diff --check` does. Before, it matched only 7-character markers, so a file
with longer ones passed it. A longer run of `<` or `>`, such as a divider line,
is still not taken for a marker. A value git does not take, such as `8abc` or
one past 2147483647, means 7, as it does for git, and 7-character markers are
always matched as well.
