# Table rendering — `DsDataGrid`

Status: in use. Notes opens CSV and TSV files in the grid, editable, and
draws its Bases table with it. Polish shows a CSV or TSV as a read-only grid
in the note pane's Read mode. Editing writes real files for CSV and TSV in
Notes; Bases editing is not built.

The grid is the table renderer of the shared file view
([D-0053](../../../../solutions/determined/docs/decisions/D-0053-vault-files-open-in-one-shared-viewer.md)),
in its Table and Source modes. D-0053 decides when a host lets it edit and how
findings reach its cells; this page stays the authority on the grid itself.

One grid component renders every table the determined apps show: a CSV or
TSV file opened in Notes or Polish, a markdown table inside a note, and a
Bases view (`.base` file or embedded `base` fence). The component is
presentational. A source adapter reads the file and builds typed columns
and rows; the grid draws them and emits sort, width and edit changes.

- Component: [`DsDataGrid.vue`](../app/components/DsDataGrid.vue),
  [`DsDataGridCell.vue`](../app/components/DsDataGridCell.vue)
- Model and helpers: [`utils/dataGrid.ts`](../app/utils/dataGrid.ts)
- Read data to grid: [`utils/dataGridSources.ts`](../app/utils/dataGridSources.ts);
  an edit back into the file's text: [`utils/dataGridEdit.ts`](../app/utils/dataGridEdit.ts)
- A file view's save banners: [`DFileSaveBanners.vue`](../app/components/DFileSaveBanners.vue)
- A table file, with its read problems, read-only unless `editable`:
  [`DsDataGridFile.vue`](../app/components/DsDataGridFile.vue); the Table /
  Source switch a host puts beside it:
  [`DsDataGridViewSwitch.vue`](../app/components/DsDataGridViewSwitch.vue)
- Readers and edits: `readDelimited`, `rereadDelimited`, `setDelimitedField`,
  `applyDelimitedChanges` and `tableGrid` in
  [`@osdlc/gfm-table`](https://github.com/osdlc/osdlc/tree/main/packages/ts/gfm-table#readme)
- Fixtures, a mock Bases source and mock frames:
  [`_explorations/table-rendering/`](../app/components/_explorations/table-rendering/)
- Screenshots: [`screenshots/table-rendering/index.html`](screenshots/table-rendering/index.html);
  the apps before and after, in [`screenshots/tables-in-apps/`](screenshots/tables-in-apps/)
- Open questions: the decision board
  [`boards/table-rendering.board.yaml`](boards/table-rendering.board.yaml). Serve it with
  `bun run decision-board serve packages/ts/ui/docs/boards/table-rendering.board.yaml --storybook http://localhost:14791`.
  Question ids are cited below in backticks.

## Survey: what exists today

| Piece | Where | What it does | Reuse |
|---|---|---|---|
| `DsTable` | `packages/ts/ui/app/components/DsTable.vue` | Thin wrapper over Nuxt UI `UTable` (TanStack Table). Density and striping only. | Keep for short record lists. Not for files: no windowing, no typed cells, no resize. |
| `TableBlock` | `@osdlc/markdown-render-vue` (npm, from osdlc/osdlc) | Markdown tables in the reading view. Click-to-sort header, sticky header, copy as CSV. Sorts the rendered VNodes; never writes. | Stays for tables in a note's reading view (cells keep rich inline markdown). See `tr-markdown-tableblock`. |
| Table editing in the editor | `packages/ts/markdown-ui` (`MdTableMenu`, `mdTableCommands.ts`), `packages/ts/markdown-editor` | Row/column/alignment commands in the CodeMirror table widget. | Unchanged. |
| `@osdlc/gfm-table` | npm, developed in `osdlc/osdlc` | GFM pipe tables as strings: `readTable`, `rowCellTexts`, `renderTable`, `tableGrid`; clipboard grids: `gridFromCsv` (strict RFC 4180, null on bad input), `gridFromTsv`, `toCsv`; delimited files: `readDelimited` (tolerant, problems by line). | The readers behind the CSV and markdown sources. |
| `@osdlc/markdown-vault-query` | `packages/ts/markdown-vault-query` | Bases query engine: `parseBase`, `runView` (filters, formulas, sort, `groupBy`, `limit`, summaries), `toDisplayString`, typed `Value` classes. | The Bases adapter maps `ViewResult` rows and `Value`s onto grid rows and cells. |
| `NotesBaseView` | `solutions/determined/experiences/notes/app/components/NotesBaseView.vue` | Renders a `.base` page and embedded base fences: view tabs, the table as a `DsDataGrid`, card view. | Uses the grid. Tabs and cards stay its own. |
| Bases demo | `packages/ts/markdown-vault-query/demo/app/app.vue` | Standalone Nuxt demo with its own results table. | None. |
| Row windowing | [`virtual-lists.md`](../../../../solutions/determined/docs/virtual-lists.md), backlog [B-6GR8](../../../../solutions/determined/docs/planning/backlog/B-6GR8-shared-virtual-list-tasks.md) | Recommends `@sksizer/row-window` (spacer layout over `@tanstack/virtual-core`) and `DVirtualList`. Neither exists yet. `useRowWindow` lives in `node-tree`. | `DsDataGrid` uses the same spacer layout, inline, at a fixed row height. It moves to `@sksizer/row-window` when that lands. |

What a CSV gets now:

- **Notes** (`pages/apps/notes/[...path].vue`): `.csv` and `.tsv`
  (`isDelimitedPath` in `markdown-render`) open in `NotesTableFileView`: the file
  read with `readDelimited`, shown in an editable `DsDataGridFile`. The file
  tree lists them. A link cell opens a URL in a new tab, or a wikilink's note.
  See [Writing a CSV or TSV](#writing-a-csv-or-tsv).
- **Polish**: opening a CSV from the tree shows it in the note pane, as for any file, with a Table /
  Source switch (`DGRID_FILE_VIEWS`): Table is a read-only `DsDataGridFile` grid, Source its raw
  text. The overview's file view (`PolishFileView.vue`) still shows only the file's stats and
  findings; showing contents there waits for the shared file view.
- **`.base`** in Notes: `NotesBaseView`, as above. Polish has no Bases view.

## The component family

| Part | Role |
|---|---|
| `DsDataGrid` | The grid: frame, toolbar slot, sticky header, sort, resize, windowing, focus, editing, footer, states. |
| `DsDataGridCell` | Draws one value by column type. A host's `#cell` slot can fall back to it, passing the slot's `grouping` so a number column groups as one. |
| `utils/dataGrid.ts` | Types (`DsGridColumn`, `DsGridRow`, `DsGridValue`, `DsGridSort`), `dsGridSortRows`, `dsGridCompare`, `dsGridInferType`, `dsGridFits`, `dsGridCoerce`, `dsGridText`. Pure, no Vue. |

### Data model

```ts
type DsGridColumnType = 'text' | 'number' | 'date' | 'checkbox' | 'list' | 'link'
interface DsGridLink { label: string; target?: string }
type DsGridValue = string | number | boolean | string[] | DsGridLink | null

interface DsGridColumn {
  id: string
  label: string
  type: DsGridColumnType
  width?: number                       // starting width; the widths model wins
  align?: 'start' | 'end' | 'center'   // default: end for number, center for checkbox
  sortable?: boolean                   // default true
  editable?: boolean                   // default true when the grid is editable; link never
}

interface DsGridEdit {
  rowKey: string
  columnId: string
  value: DsGridValue                    // the draft parsed by type (trimmed, a number, a list)
  text: string                         // the draft as typed; a file host writes this
}

interface DsGridRow {
  key: string
  cells: Record<string, DsGridValue>
  group?: string                       // rows sharing a group render under one header
  issue?: string                       // a problem with the whole row
  cellIssues?: Record<string, string>  // problems with single cells, by column id
}
```

A date is an ISO string. A cell whose text does not fit its column type
keeps the text and shows as mistyped (italic, warning colour), so nothing
is lost or coerced wrongly.

### API

```vue
<DsDataGrid
  :columns="columns"
  :rows="rows"
  v-model:sort="sort"          <!-- { column, dir } | null -->
  v-model:widths="widths"      <!-- Record<columnId, px> -->
  :editable="false"
  :edit-text="(row, col) => raw"   <!-- the text an edit opens with -->
  editable-header                  <!-- header labels rename; emits editHeader -->
  :header-text="(col) => raw"
  status="success"             <!-- 'pending' | 'error' | 'success' -->
  :error="err"
  empty-title="No rows"
  :row-height="30"
  :virtualize-at="200"
  overflow="ellipsis"          <!-- 'wrap' applies only while not windowed -->
  row-numbers
  fit                          <!-- shrink the frame to the columns -->
  label="reading-list.csv"
  @edit="({ rowKey, columnId, value, text }) => …"
  @edit-header="({ columnId, text }) => …"
  @open-link="(link, rowKey) => …"
  @retry="…"
>
  <template #toolbar>…</template>
  <template #cell="{ column, row, value, grouping }">…</template>
  <template #footer="{ rows, windowed, range }">…</template>
</DsDataGrid>
```

Exposed: `scrollToRow(n)`.

### Behaviour

- **Sort.** Click a header: ascending, descending, off. Stable. Empty cells
  sort last both ways. Numbers and booleans compare as values, the rest
  with a numeric-aware collator. Grouped rows stay in their groups. Sort is
  a model, so the host decides whether it persists (`tr-persist-view`).
- **Resize.** Drag the header edge, or focus it and press ←/→. Double-click
  resets. Widths are a model. Starting widths fit the content of the first
  200 rows, clamped per type.
- **Sticky header and row-number gutter.** Both stay in view while the body
  scrolls in either direction.
- **Windowing.** From `virtualizeAt` rows (default 200), only the rows in
  view plus 8 either side are mounted. Two spacers keep them in normal
  flow, as `virtual-lists.md` recommends. Rows have a fixed height. The
  50,000-row story mounts about 45 rows. Parsing that file takes about
  70 ms in Bun.
- **Overflow.** Cells are one line with an ellipsis and the full text in a
  tooltip. `overflow="wrap"` wraps, but only while the grid is not
  windowed, because wrapped rows need measured heights (`tr-row-height`).
- **Numbers.** A number column groups digits only when a sampled value
  reaches 10,000, so years read as `1969` and a column never mixes styles.
- **States.** `pending` and `error` use `DsDataState`. Zero rows shows the
  header and a `DsEmptyState`. Rows with an `issue` get a warning tint and a
  marker in the gutter; cells with an issue get an underline. The footer
  counts rows, columns, the sort and rows flagged (a row issue or a
  mistyped cell).
- **Editing.** Double-click, Enter or F2 opens an input; Enter or blur
  commits, Escape cancels and returns focus to the cell. Blur commits
  without taking focus back. A cell whose text holds a line break opens a
  textarea instead (an input would drop the break): Enter commits,
  Shift+Enter or Alt+Enter adds a line, and the committed text keeps the
  cell's own break (CRLF stays CRLF). The row being edited stays mounted
  while it scrolls out of the window, drawn at its own offset. An open edit
  is cancelled, not committed, when the host's rows change under it so its
  cell no longer opens with the text it opened with (a reload, a change on
  disk): row keys are positions, and the key may now name another record.
  The same goes for an open header edit. The input opens with `editText(row, column)` when
  the host gives it (a file host passes the field as written), else the
  value's text. `edit` carries the parsed `value` and the `text` as typed,
  untrimmed, so a file host writes `1.50`, not `1.5`. Space toggles a
  checkbox; its `text` is the toggled value in the cell's own words
  (`dsGridCheckboxText`: `true`↔`false`, `yes`↔`no`, `y`↔`n`, case kept;
  `x` and `✓` pair with an empty cell; an empty cell takes the column's most
  used words, else `true`/`false`). A date picker opens only for a plain
  `YYYY-MM-DD`; a date with a time edits as text. The grid only emits; the
  host writes the file. Link, `file.*` and `formula.*` columns are read-only.
- **Header editing.** With `editableHeader`, F2 on a header's sort button,
  or a double-click on it, opens an input with `headerText(column)` (else the
  label). Enter or blur commits (`editHeader`), Escape cancels; focus goes
  back to the header. The second click of a double-click does not sort, and
  the double-click puts back the sort its first click changed, so a rename
  leaves the sort alone. The resize handle is separate and unaffected.
- **Keyboard and ARIA.** `role="grid"` with `aria-rowcount`,
  `aria-colcount` (the row-number gutter counts), `aria-rowindex` and
  `aria-sort`. One cell is the tab stop. Arrows, Home/End, Ctrl+Home/End and
  Page Up/Down move it, and the grid scrolls a windowed row into view before
  focusing it. An editable grid is described (`aria-describedby`, visually
  hidden) as "Enter or F2 to edit a cell, Escape to cancel", plus the header
  rename with `editableHeader`, and its editable cells carry
  `aria-keyshortcuts`. The editors draw the focus ring the view switch uses.

## Sources: what is shared, what each adds

Everything in the grid is shared. Each source supplies an adapter that
returns `{ columns, rows, issues, meta }`.

| | CSV / TSV | Markdown table | Bases view |
|---|---|---|---|
| Rows | records | body rows | notes matching the view |
| Columns | header cells, or `Column N` | header cells | the view's `order` (property ids) |
| Types | inferred: a type wins when 80% of non-empty samples fit it; user or sidecar overrides (`tr-csv-types`) | inferred the same way | from the property's values (`Value` class); `file.*` is a link |
| Adds | delimiter sniffing (`,` tab `;` `|`), header detection, tolerant parsing with per-line issues, ragged rows (short rows padded, long rows add unnamed columns) | alignment row → column `align`; `\|` escapes; `[[link]]` cells | `displayName` labels, `groupBy` → `group`, the view's sort as the starting sort, `limit`, summaries (`tr-bases-summaries`), several views (tabs stay in the host) |
| Writes back | one field's bytes with `setDelimitedField` (built, Notes) | `renderTable` / cell splices in `gfm-table` (later) | set a frontmatter property on the row's note (later) |
| Lives | `readDelimited` in `@osdlc/gfm-table` (`src/delimited.ts`), then `dsGridFromDelimited` | `tableGrid` over `readTable` in `@osdlc/gfm-table`, then `dsGridFromTable` | `utils/baseGrid.ts` in the Notes experience over `@osdlc/markdown-vault-query`; promote if Polish shows bases |

The readers return plain data: header cells, rows of raw text with their
line and issue, and the list of problems. `utils/dataGridSources.ts` does
not call `gfm-table`: it declares those shapes itself and does the typing: inferring column types,
coercing cells, marking mistyped cells and prefixing row issues with their
line. The readers do not recurse or spread rows into calls, so a 300,000-row
file reads without a stack overflow.

Header detection: the first record is a header when its cells are
non-empty, unique and not numbers. A file of one such record is a header
with no rows.

`dsGridFromDelimited` keeps a reference to the read's header and records in
the source's `raw` (no copy). `dsGridRawField` and `dsGridRawHeader` give a
cell's or header's text as written, for `editText` and `headerText`;
`dsGridRowIndex` and `dsGridColumnIndex` map a row key (`r3`) and column id
(`c2`) back to the record and field. `dsGridApplyEdit(text, read, edit)` in
`utils/dataGridEdit.ts` is the write: it does that mapping and the
`gfm-table` splice, so `@osdlc/ui` depends on `@osdlc/gfm-table`.

## Writing a CSV or TSV

`NotesTableFileView` in Notes reads the file from the docs store and writes
back through `docs.edit`, the etag-guarded autosave the markdown editor and
the canvas board use. Its save-error, changed-on-disk and conflict banners are
the canvas board's: `NotesFileSaveBanners` binds `DFileSaveBanners`, the
presentational banners in this layer, to the docs store. The stale and
conflict banners sit in one persistent polite live region; a save error is
an alert. A button that removes its own banner hands focus to the view's
heading.

- **A cell or header edit** is one splice, `dsGridApplyEdit(text, read,
  edit)`: `setDelimitedField` on the record the row key names (the header is
  `read.headerRecord`), applied with `applyDelimitedChanges`. Only that
  field's bytes change. The delimiter, line endings, BOM and the quoting of
  every other field stay; a field that was quoted keeps its quotes.
- **A padding cell** of a short row fills the row out with empty fields up to
  it.
- **The new text is read with `rereadDelimited`**, which keeps the delimiter
  and header decision, so clearing a header cell or setting it to a number
  does not turn the header into a row and shift every row key. A change from
  elsewhere (Source, the disk) is read fresh.
- **The grid is not remounted**, so its sort, widths and focus hold, across
  an edit and across a reload ("Discard mine and reload", "Take the disk
  version"): while the store reads the file again the grid keeps its last
  source.
- **Source.** `DsDataGridViewSwitch` swaps the grid for the raw text in
  `CodeSurface` (the shell's code-editor layer), also saved through
  `docs.edit`, so a file the reader cannot parse cleanly can still be fixed.
  `CodeSurface` hands back the text with the file's own line breaks: a file
  with one kind is joined back with it, and a file that mixes them (a CRLF
  CSV with a bare LF in a quoted field) has each edit applied by offset, so
  every break the edit did not touch stays byte for byte. While Source
  shows, the hidden grid is not rebuilt; the text is read again on the way
  back to Table.
- A view-only link (`useAccess().readOnly`) edits nothing.

Not built: adding or deleting rows and columns (`gfm-table` has the splices:
`insertDelimitedRow`, `deleteDelimitedRow`, `insertDelimitedColumn`,
`deleteDelimitedColumn`), a column-type menu, Bases editing, editing in
Polish, link cells (read-only; edit them in Source).

Known limits:

- A single-column file gives the sniffer no delimiter to find, and the
  grid keeps the first read's decision after an edit, so a second column
  typed into a cell is not picked up as one. Re-sniffing such a file is a
  `gfm-table` change.
- The header decision (is the first row a header?) is the first read's and
  lasts for the session only: reopening the file, or a change from Source or
  the disk, decides it again.

## Bases overlap

A Bases table view is the grid with rows = notes and columns = properties.
The overlap is large, so the plan is one grid, not two:

- `NotesBaseView`'s table branch is `DsDataGrid`. The 500-row cap is gone,
  because the grid windows; cards keep it.
- `groupBy` maps to `DsGridRow.group`. Group headers are full-width rows.
- Rows arrive in the query's order, which already applies the view's
  `sort`. The grid's `sort` model starts empty; a header click sorts for the
  session. Whether that writes back to the `.base` file is `tr-persist-view`.
- File cells and `FileValue`s are links to the note (⌘/Ctrl-click opens a
  new tab). Summaries show under the grid, as the host's own line.
- Column widths: Obsidian stores them in the view as `columnSize`. The
  `widths` model is the hook for that (`tr-persist-view`).
- Edit = set a property in the row note's frontmatter. That needs a write
  path through the notes write model (`tr-editing`).
- Card and list views stay in `NotesBaseView`.

A CSV can also be seen as a base whose rows come from a file (`tr-csv-source`). That
would give CSVs filters, formulas and views from the same engine. That is
not built; CSV is a plain source.

## Stories

`Components/DsDataGrid`: SmallCsv, LargeCsv (50,000 rows), RaggedCsv,
MarkdownTable, BasesView, Editable, EditableHeader (its editor open),
EditWithTypedDraft, SortedAndResized, WrappedCells, Empty, Loading,
ReadError. The CSV and markdown stories read their fixtures with
the real readers.

`Components/DsDataGridFile`: SmallCsv, RaggedCsv, Tsv, LargeCsv, HeaderOnly,
ReadOnly (the default; a double-click opens no editor), and a file host that
writes (`dsGridApplyEdit`): Editable (the playground, with an edit log and
the file's text under the grid), EditingCell, EditingHeader,
EditingMultilineCell (the textarea), LongText, EmptyFile (zero bytes),
EditableWithSaveError (the banner in the toolbar's actions) and
EditableNarrow (also shot at the narrow width).

`Components/DsDataGridViewSwitch`: OnTable, OnSource, Focused.

`Components/DFileSaveBanners`: SaveError, Stale, Conflict, StaleAndConflict,
LongError.

`Components/DsDataGridFile/Perf`: editable-50k and read-only-50k, the perf
scenes below. They are tagged `perf`: no baselines, no axe.

`Explorations/Table rendering/In Notes` and `…/In Polish`: PresentCsv (what
each app showed before the grid), SmallCsv, LargeCsv, RaggedCsv, MarkdownTable,
BasesView. The frames are static mocks, labelled MOCK. The Notes frame
follows the Notes file pane. The Polish frame follows the file-view
prototype (`solutions/determined/experiences/polish/stories/explore/file-view/`):
vault, check nav (Overview, Formatting,
Frontmatter, Duplicate notes, Empty files, Duplicate images), file tree,
the file's summary column, and the viewer pane that holds the grid.

### Read problems in Polish

A CSV's read problems (ragged rows, bad quoting) are not Polish findings.
Polish's findings come from its checks, and no check reads CSV files. In
the note pane's Read mode the problems show under the grid, as in Notes.
In the file-view mock, the summary column keeps "No check reads this kind of
file. Nothing to fix." and shows the read problems on their own line
("4 read problems"), with the same count as the grid's toolbar. Rows with a
mistyped cell are counted apart in the grid's footer as rows flagged.
Whether read problems should become findings of a CSV check is
`tr-polish-read-problems` on the board.

The screenshot runner shoots every story in light and dark.

## Performance budgets

Two layers, both over generated fixtures (`perfCsv` in
`app/components/_explorations/table-rendering/perfCsv.ts`; nothing is
committed). The file has eight columns of every inferred type, a quoted
title with a comma every 5th row, a quoted note with a line break every
11th, doubled quotes every 13th, and a short row every 97th.

### Logic: `tests/dataGridPerf.test.ts`

The vitest `perf` project. The package's `test` script runs it after the
other suites, on its own so nothing competes with it, and so it runs in CI.
It times three cycles at 10,000 and 50,000 rows, as a file host runs them:

- **read**: `readDelimited`, then `dsGridFromDelimited`.
- **cell edit** near the end: `dsGridApplyEdit`, `rereadDelimited`,
  `dsGridFromDelimited`.
- **header edit**: the same, on the header record.

What is asserted where:

- **Always, so in CI:** the growth ratios below. Both sizes run on the same
  machine, so they hold on any machine.
- **With `PERF_ASSERT=1`:** the absolute budgets in ms, which depend on the
  machine; the same convention as `PW_PERF_ASSERT=1` for the rendering
  layer. Without it they are skipped, unless `PERF_LOG=1` runs them to
  print the figures.
- **Never:** the interactive target below, a `test.todo`.

Each budget is checked against the median of 7 runs after a warm-up. The
budgets are about 3× the highest median from five runs on the dev box
(Linux x86-64, Node 24, vitest's node environment, load average 6 to 10),
2026-11-02:

| cycle       | 10k measured | 10k budget | 50k measured | 50k budget |
|-------------|-------------:|-----------:|-------------:|-----------:|
| read        | 43–72 ms     | 220 ms     | 333–414 ms   | 1,250 ms   |
| cell edit   | 43–93 ms     | 280 ms     | 286–377 ms   | 1,150 ms   |
| header edit | 46–86 ms     | 260 ms     | 364–454 ms   | 1,400 ms   |

One bar is missed, and the test says so rather than hide it:

- **Interactive edit, 100 ms at 50k rows.** A `test.todo` that names the
  measured 286–377 ms; it is never asserted and never scaled by
  `PERF_SLACK`. An edit re-reads the whole file and rebuilds every grid row,
  so it costs as much as a first render. The fix is an incremental path:
  shift the spans after the change by the length delta, re-coerce only the
  edited cell, and keep every other `DsGridRow` by reference. When that lands
  it becomes a budget.

The growth bar holds 50k to at most 12× the 10k cost, on the fastest of 11
interleaved runs. A quadratic step grows 25× over that range and linear
work 5×. The bar sits well above 5× because the garbage collector adds to
the larger runs: allocating the same 50k row objects with no reading at all
grows 5.0 to 8.0× there, and the cycles measured 5.6 to 7.6 (10.4 beside
other test workers). Fewer objects per row would bring it toward 5: rows
built on demand for the window, or columns of values instead of a `cells`
record per row.

`PERF_SLACK=2` doubles every asserted limit, the growth bar included, for
a slow runner. `PERF_LOG=1` prints the figures; vitest hides console
output, so add `--disableConsoleIntercept`:

```sh
PERF_ASSERT=1 bunx vitest run --project perf                      # assert the ms budgets
PERF_LOG=1 bunx vitest run --project perf --disableConsoleIntercept
```

`bun run test <file>` passes the file to both runs of the `test` script;
the one with no matching file passes with no tests.

### Rendering: `tests/stories/dataGrid.perf.ts`

The perf scenes of S-0019 rule 11, built on `@osdlc/story-harness` as
`packages/ts/node-tree` does. `DsDataGridFile.perf.stories.ts` mounts a
50,000-row file in an 800 px frame, editable with the Editable stories'
host splice (`dsGridApplyEdit`), and read-only for comparison. The spec opens
each scene with the harness's `openPerfStory` and budgets long tasks with
its `noLongTasks`, as node-tree's spec does. The spec runs on host Chromium
against the static build, one worker:

```sh
bun run storybook:build && bun run storybook:perf   # or moon run ui:storybook-perf
```

It records to `test-results/story-perf.json` by default. `PW_PERF_ASSERT=1`
asserts and `PW_PERF_SLACK` multiplies the limits. Two runs on the dev box
(Linux x86-64 QEMU VM, Chromium 151, load average 9 to 12), 2026-11-02:

| figure                                       | measured           | limit  |
|----------------------------------------------|-------------------:|-------:|
| first rows (`story:mount` to `story:first-rows`) | 940–1,036 ms   | 2,000 ms |
| most rows mounted, scroll and key walk       | 35–36              | 60     |
| long tasks, 41 wheel steps top to bottom     | 39–40, 53–234 ms each | 0   |
| long tasks, ArrowDown held for 300 rows      | 1, 52–69 ms        | 0      |
| cell edit near the end, Enter to painted     | 477–529 ms, one long task | 100 ms, none |
| header rename, Enter to painted              | 537–642 ms, one long task | 100 ms, none |

First rows include reading the file and building the grid source. The
read-only scene scrolls no better than the editable one: a wheel step that
lands on a fresh window remounts every row and cell in it, about 290 cell
components. Keying the mounted rows by their slot in the window instead of
by row would let Vue patch them in place. The edit figures are the
incremental-edit miss above, seen from the page.

## Not built yet

- Writing edits to files other than CSV and TSV in Notes (Bases, markdown
  tables), row and column add and delete, and any editing in Polish.
- Polish's overview file view showing contents (waits for the shared file
  view), and Bases in Polish.
- Markdown tables in notes stay on `TableBlock` and the editor's table
  widget (`tr-markdown-tableblock`).
- Column reorder, hide, filter, search within the table, multi-sort, row
  selection, copy as CSV from the grid, summaries row.
- Measured row heights while windowed.
- Persisting sort and widths (`tr-persist-view`).
