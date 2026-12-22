---
"@osdlc/frontmatter-lossless": patch
---

Fixed: the README and the TSDoc; no change in behaviour. `split` accepts a leading BOM too, not only `splitLenient`. With no block, `body` leaves out the BOM, and `shape` has LF fences even for a CRLF note: use `newShape({ eol: '\r\n', bom: shape.bom })` to add a block to one. With `eol: '\r\n'`, the YAML text you pass to `compose` should end in `\r`. The README now says the package is tested on Node.js 26 too.
