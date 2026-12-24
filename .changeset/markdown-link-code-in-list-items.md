---
'@osdlc/markdown-link': patch
---

Fixed code in list items, for `stripCode`, `codeRanges` and every scan. Links that were missed are found, and links in code are no longer found:

- Text after a fence that opens on a marker line is text. In an item whose text starts at column 4 or later, such as `10. ` and a fence, a paragraph after the fence read as indented code, and its links were lost. The same held for text under items nested on one line, `- - - x`.
- `<pre>`, `<script>`, `<style>` and `<textarea>` open a raw HTML block on a marker line too: `- <pre>`.
- Text five or more columns after a list marker is indented code, and so is a line indented that far under a heading on a marker line.
- A line such as `2. b` inside an item's paragraph goes on with it.
- A lone `-` or `=` under a paragraph is a heading underline only inside the item that the paragraph is in. As a new, empty item, `-` no longer hides the text below it.
- An ordered item that does not start at 1 opens, with the fence on its line, right after a raw HTML block or comment.
- An item with nothing on its marker line ends at a blank line right after it.
