# Tables edit one cell at a time

## Decision

With `tableEditing: 'cell'` (the default), an active table stays rendered.
Clicking a cell mounts a small nested editor holding that cell's text, and each
change in it is written to the outer document inside the cell's range.
`'source'` is the alternative: the cursor shows the table's markdown.

Writes to tables are whole-cell writes: a planner turns values for a block of
cells into exact changes that replace the cells' text and nothing else. Dragging
across rendered cells selects a cell range, which can be copied as tab-separated
text and HTML, emptied, or replaced by a paste that reads the clipboard as a
grid.

## Why

Editing a table as raw pipes is the most common complaint about markdown
editors, and rewriting the whole table on every keystroke would break the rule
that bytes outside a change stay untouched. Editing in the cell keeps the table
readable while it is edited, and mapping the cell's range through every outer
change, then checking it against the tree, keeps the outer document the single
source of truth: undo and other edits reach the cell.

## Consequences

- The outer selection mirrors the cell selection, so command states and anchors
  read it.
- A pipe typed in a cell is written escaped, and a cell's trailing backslashes
  are guarded, so the cell never splits.
- The `tablePadding` option, off by default, is the one place a table's other
  bytes change: when the cursor leaves an edited table, its lines are padded.
- A read-only view opens no cell editor.
