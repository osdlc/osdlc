---
"@osdlc/ui": minor
---

Added: `DsDataGrid` shows summaries, such as a sum, for each group and for the whole table, and your app can draw a group's name.

- `groups` gives each group a `label` and `summaries` by column id. The summaries show in the group's heading, each under its own column.
- `summaries` gives the whole table's, in a row that stays at the bottom while the rows scroll.
- The `#group` slot replaces a group's name, for example with a link.
- New types: `DsGridSummary` and `DsGridGroup`. New component: `DsDataGridSummary`, which the grid draws each summary with.
- A focused cell no longer ends up behind the column headers when the grid scrolls to it.
