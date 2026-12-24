---
"@osdlc/markdown-tags": patch
---

The `obsidian` dialect finds the tags it lost and drops the ones it made up around some links and reference definitions:

- a backslash right before a blank line no longer hides the end of the paragraph, so `[a](#x\`, a blank line, then `#y)` gives `x` and `y`
- a definition whose label is only an escaped character or code, such as `` [`run`]: #run ``, or that follows a setext heading or a thematic break, gives no tag
- a line that holds only a code span, or only white space other than spaces and tabs, no longer counts as a blank line
- code at the start of a line no longer counts as its indentation, so `` `c`[x]: #tag `` gives `tag`
