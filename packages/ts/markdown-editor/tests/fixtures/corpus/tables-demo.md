# Tables demo

A friendly tour of table editing. Click a cell to edit it in place when the Tables picker is set to `cell`.

## Tool globs

Each tool picks up files by glob. The commands below are the ones most people reach for.

| Tool | Globs |
| --- | --- |
| `eslint` | `**/*.ts`, `**/*.tsx` |
| `prettier` | `**/*.{md,json,css}` |
| `oxlint` | `src/**/*.ts` |
| `playwright` | `tests/**/*.e2e.ts` |

Add a row, change a glob, and watch the source stay in step.

## Feature comparison

The editor has two ways to change a table. Source mode shows the raw lines. Cell mode edits the rendered cell.

| Feature | Source | Cell |
| --- | :---: | :---: |
| Edit raw pipes | yes | no |
| Edit in the rendered table | no | yes |
| Tab and Enter navigation | yes | yes |
| Undo and redo | yes | yes |
| Stable for daily use | yes | yes |

Notes on the table above:

- Both modes write to the same document.
- Undo and redo always run on the document, not the cell.
