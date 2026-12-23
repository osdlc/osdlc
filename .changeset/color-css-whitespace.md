---
"@osdlc/color": patch
---

Fixed: `parseColor`, and `contrastRatio` and `colorDistance` for a string side, throw on whitespace that CSS does not count as whitespace, such as a no-break space, as a browser rejects it. They read it as a space, so a colour the browser ignores got a contrast number. The README now also says when `compositeOver` throws for `src.a`.
