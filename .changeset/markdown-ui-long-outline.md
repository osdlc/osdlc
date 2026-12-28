---
"@osdlc/markdown-ui": patch
---

Fixed: in the edit modes, the `outline` event of `MdSurface` lists every heading of a long note, and `scrollToHeading` finds each of them by its text. Both stopped about 100,000 characters past the visible part. The later headings come in a second `outline` event, a moment after the first.
