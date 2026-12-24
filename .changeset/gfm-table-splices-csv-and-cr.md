---
'@osdlc/gfm-table': patch
---

`deleteCellSplice` keeps a pipe that the rest of the row needs. Deleting the first cell of a row with no opening pipe keeps the pipe after it as the opening pipe: `a | | b` gives `| | b`, where it lost the empty cell, and `a | - | b` gives `| - | b`, not a list item. Deleting the last cell of `| | b` gives `| |`, and of `--- | ---` gives `--- |`. A row that is one cell and no pipe becomes a lone `|`, not a blank line, which would end the table.

Fixed: `padRowSplice` adds a space before the closing pipe of a compact row whose last backslash would escape it: `|a\` padded to 2 cells is `|a\ ||`. `insertCellSplice` and `padRowSplice` do the same after a filler that ends that way.

Fixed: `toCsv` writes a record of one empty field as `""`. A blank last line adds no record, so `gridFromCsv` lost it.

Fixed: `sniffDelimiter`, `parseDelimited` and `readDelimited` count a CR alone as a line break inside quotes and when sniffing, as they do between records. In a file with only CR line breaks, the sniffed delimiter and the line numbers after a quoted line break could be wrong. A quoted field with more than 50 CR line breaks, or with one and then text after its closing quote, now reads as an unclosed quote, as it did with LF.
