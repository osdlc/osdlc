# Commands declare a scope

## Decision

Every catalogue command carries a scope: `'inline'`, `'block'` or
`'document'` (the default). `'inline'` commands act within one line of inline
markdown, `'block'` commands insert or reshape blocks or line breaks, and
`'document'` commands act on the note or the table as a whole.

While a table cell editor is open, `'inline'` commands run in the cell,
`'block'` commands report disabled, and `'document'` commands run on the outer
view. Keys pressed in a cell route the same way: cell navigation is the cell's
own, the chords of inline commands apply to the cell, and every other outer
binding is forwarded to the outer view.

## Why

A cell holds one line of text. Bold in a cell is meaningful and a heading is
not, and a list item inside a cell would break the table. Naming the scope on
the command lets the catalogue answer "may this run here" without a list of
command ids in the table code, and a host's own command gets the right
behaviour by setting one field.

## Consequences

- A host command that inserts blocks or line breaks sets `scope: 'block'`.
- `commandStates` and `runCommand` read the scope, so a toolbar built from the
  catalogue greys out the right buttons without knowing about tables.
- A new scope is a new rule for the cell editor and for key routing, so it
  needs a decision of its own.
