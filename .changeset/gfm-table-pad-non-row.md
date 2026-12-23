---
'@osdlc/gfm-table': patch
---

Fixed: `padRowSplice` returns `null` for a line with no pipe and no cell, such as an empty line. It threw a `TypeError`.

Fixed: `rectangular` no longer overflows the stack on very large grids, from about 100,000 rows.
