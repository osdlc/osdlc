---
"@osdlc/markdown-render": patch
---

Fixed: links and embeds to a heading or block (`sourceHeadings`, `sliceByHeading`, `sliceByBlockId`) now read list items, quotes, indented code and raw HTML much closer to how the page does. They no longer find a heading or block that the page does not have there, or miss one that it has.

- An empty item has no text, so an indented `---` in it makes no heading, and neither does one below a sibling: `- a`, `- `, `  ---`. Text under the item at the margin starts a paragraph of its own.
- Right under indented code, an empty bullet or a `2.` is text, as on the page.
- Any HTML tag alone on its line, such as `<br>`, opens raw HTML right under an empty item, under indented code, and at the margin under a quote's or an item's paragraph.
- Code, rules and headings in a list item are read past the item's own indent, tabs included. A heading four spaces deep in a `1.` item is found.
- A link or footnote definition above `---` is no heading.
- A block id alone in an empty item or task, on the line below its bullet, is text and names no block, as in `- ^id`. Out of the item, it names the list.
- The slice of a block starts where the page starts that block: not with the text above its list, the quote or code above its paragraph, or another list above its own.
