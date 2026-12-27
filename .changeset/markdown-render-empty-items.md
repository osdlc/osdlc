---
"@osdlc/markdown-render": patch
---

Fixed: a link or embed to a heading or block (`sourceHeadings`, `sliceByHeading`, `sliceByBlockId`) no longer finds one that the page does not have next to a list item with no text.

- `<br>`, or any other HTML tag alone on its line, right under an empty item opens raw HTML, so a `---` or `===` below it makes no heading. The same goes for one right under indented code.
- After an empty item and a blank line, a tab-indented line is code, not a title.
- An empty item right under a rule or a `#` heading is an item, so its text is not a title.
- An empty item over an indented `---` is not a heading with no text.
- A block id alone in an empty item, on the line below its bullet, is text and names no block, as in `- ^id`. In a quote, or under an empty task, it still names one.
