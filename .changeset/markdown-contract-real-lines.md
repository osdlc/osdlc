---
"@osdlc/markdown-contract": patch
---

A `text/forbids` finding is on the line its phrase is on in these cases, where it was one or more lines too high:

- after a hard line break in the same paragraph;
- after an image or a footnote reference that starts the paragraph;
- after a link with a line break in its parentheses;
- in a later paragraph of a list item;
- in a list item whose text starts on a line below its marker or its checkbox.

The same holds for the paragraphs of a quote or a footnote definition. A line break written as `&#10;` no longer moves the finding a line down.

`ListItem.raw` leaves out the task checkbox when it is on the line after the marker, as it does on the marker's line.
