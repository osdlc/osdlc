---
"@osdlc/markdown-render": patch
---

`sliceByHeading`, `sourceHeadings` and `sliceByBlockId` count a tab at the start of a line as the page does, to the next multiple of four, when they work out which list item a line is in. A `---` under a line indented by a tab below an empty bullet (`-`, a tab and `text`, `---`) is no longer read as a heading's underline.
