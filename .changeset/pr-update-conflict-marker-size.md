---
"@osdlc/pr-update": patch
---

The check for conflict markers a repair left, and for markers in a path rerere
says it replayed, reads each file's `conflict-marker-size` from
`.gitattributes` and matches markers of exactly that length, as
`git diff --check` does. Before, it matched only 7-character markers, so a file
with longer ones passed it. A longer run of `<` or `>`, such as a divider line,
is still not taken for a marker. The value is read as each supported git reads
it: git 2.48 and later take only a whole number from 1 to 2147483647, and
earlier git takes the leading digits, so `8abc` gives 8-character markers there
and 7-character ones from 2.48. A whole number in that range is read the same
by both, so only markers of that length match, and a file whose size is raised
may hold 7-character lines. Any other value matches every length either git
could write, 7 among them.
