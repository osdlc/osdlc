# @osdlc/markdown-editor

An Obsidian-style live-preview markdown editor for [CodeMirror 6](https://codemirror.net/), with a
Vue 3 wrapper. Markup hides where you are not editing and reappears on the line you are, and a note
round-trips byte for byte: every command replaces exact ranges, so text outside a change is never
re-serialized or normalized.

**Who it is for.** An app that stores notes as plain markdown (an Obsidian-style vault, a notes
folder) and wants to edit them in the browser without changing the files. `@osdlc/markdown-render`
renders notes, this package edits them, and both resolve links through the same injected contract
(`LinkResolution` / `WikilinkResolver`).

**When not to use it.**

- You want a WYSIWYG editor that owns the document model (it re-serializes on save). This editor
  never does.
- You need a React component. The wrapper is Vue 3, and the core is framework-free CodeMirror
  state, so another framework can mount the extension list itself.
- You need toolbars, popovers or a find bar. The editor ships no chrome; it exposes the command
  catalogue, anchors and find hooks a host builds them on.
- You edit code. Use CodeMirror directly.

## Install

```sh
npm install @osdlc/markdown-editor @codemirror/state @codemirror/view @codemirror/language @lezer/common
```

`@codemirror/state`, `@codemirror/view`, `@codemirror/language` and `@lezer/common` are peer
dependencies, so the app and the editor share one copy of each (two copies break `instanceof`
checks inside CodeMirror). Add `vue` (`^3.5`) to use the `/vue` entry. `katex` and `mermaid` are
optional peers that `@osdlc/markdown-render` also declares and loads for this package. Install them to render math and diagrams. They are listed here so a package manager resolves one copy for the app.

Node `>=22`. This is a browser editor, and Node is for headless use: building an `EditorState`
and calling commands and tree helpers works without a DOM. The test suite runs on Linux, macOS
and Windows under happy-dom; real-browser behaviour is checked outside this package.

Three entry points: `@osdlc/markdown-editor` (framework-free), `@osdlc/markdown-editor/vue` and
`@osdlc/markdown-editor/limits` (the large-file constants, without CodeMirror).

## Alternatives

| Package | What it is | Why you might pick it instead |
|---|---|---|
| [`@atomic-editor/editor`](https://www.npmjs.com/package/@atomic-editor/editor) | CodeMirror 6 live preview for React | You use React. It has no Vue wrapper, tags, math, mermaid, callouts, plugin contract or command catalogue. |
| [`ink-mde`](https://www.npmjs.com/package/ink-mde) | CodeMirror 6 markdown editor with a Vue wrapper | You want a plain markdown editor, not Obsidian-style live preview. |
| [`@mdxeditor/editor`](https://www.npmjs.com/package/@mdxeditor/editor), [Milkdown](https://milkdown.dev), [Tiptap](https://tiptap.dev) | WYSIWYG editors on Lexical or ProseMirror | You want rich-text editing and accept that the document is rewritten on save. |
| `@codemirror/lang-markdown` | The parser this editor builds on | You only need highlighting, with no live preview. |

The editor works on the note body only. Frontmatter splitting, editing, and
re-attachment are the caller's job.

**Design constraint** ([decision](decisions/lezer-tree-only.md)): every live-preview decision comes from
`@codemirror/lang-markdown`'s Lezer syntax tree (`syntaxTree(state)`). The Obsidian dialect —
wikilinks, embeds, `#tags`, `==highlight==` — is a Lezer markdown *extension* of that parser
(`markdownSyntax`, or `markdownSyntaxFor(dialect)` for a `tagDialect` other than `obsidian`), as is
math (`mathSyntax`). The `#tag` rule is `tagAt` from `@osdlc/markdown-tags`. There is no bespoke
markdown parser in this package, and there must not be one. The only regexes touching document text
are small cursor-context matches for autocomplete triggers and classification inside node slices the
tree already found.

**Swap writer** (the rule behind the byte-for-byte round trip): every command edits by replacing
exact ranges that the tree identified. Bytes outside the changed ranges of a command are untouched,
with no re-serialization and no normalization. A matrix test dispatches every catalogue command
across the corpus fixtures and asserts byte identity outside `tr.changes`.

**Table padding** is the one exception, and it is off by default. With the `tablePadding` option on,
a table that the user edited is passed through `padTable` from `@osdlc/gfm-table`. This happens in
the transaction that moves the cursor off its lines. The rewrite stays inside the table's lines:
each row keeps its container prefix (`> `, a list indent), and only spaces, dashes and the outer
pipes change. A table whose rows do not share one container prefix is left unpadded. An example is
a quoted table with a lazy row at column 0. With the option off, edits splice only the bytes they
write.

## The live-preview mechanic

Decorations are computed from the syntax tree over the visible ranges, in
three families:

- **Hides** — `Decoration.replace` over markup: `**` `*` `~~` `==`
  delimiters, inline-code backticks, `#{1,6}` heading prefixes, wikilink
  brackets (and the `target|` half of aliased links), the `[label](url)`
  scaffolding of markdown links, `>` markers inside callouts.
- **Marks / line decorations** — styling that stays in both modes:
  `cm-h1`..`cm-h6` heading lines, `cm-strong` / `cm-em` /
  `cm-strikethrough` / `cm-highlight` / `cm-inline-code`, `cm-wikilink`
  (with `cm-wikilink-resolved` vs `cm-wikilink-missing` via the injected
  resolver), `cm-hashtag`, `cm-link` / `cm-url`. Callout accent lines and
  code-fence backgrounds are line decorations too, but in live mode only.
- **Widgets** — task checkboxes, image embeds as block widgets, `---` as a
  rule, callout chrome, code-fence language labels, rendered tables, math,
  mermaid diagrams, sanitized HTML blocks, `<details>` toggles, and
  transclusion expansions.

Hides and widgets are suppressed on any line intersecting a selection
range, so markup reappears exactly where you edit; marks and heading sizes
stay. Mode `'source'` disables hides and widgets globally, keeping the
styling marks.

## Quick start

```ts
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { markdownEditorExtensions, setMode, getMode, lineSeparatorFor } from '@osdlc/markdown-editor'

const view = new EditorView({
  parent: host,
  state: EditorState.create({
    doc: body,
    extensions: markdownEditorExtensions({
      provider: {
        searchNotes: async (q) => index.notes(q),        // [[ completion
        searchTags: async (q) => index.tags(q),          // # completion
        resolveLink: (target) => index.resolve(target),  // sync, fragment-free
        assetUrl: (target) => index.asset(target),       // null = missing
        // Optional capabilities; each one absent disables just its feature:
        searchHeadings: async (path, q) => index.headings(path, q), // [[note# completion
        loadNote: async (path) => index.load(path),      // transclusion expansion
        saveAttachment: async (file) => store.put(file), // paste/drop attachments
      },
      notePath: 'Journal/2026-08-02.md',
      mode: 'live',
      lineSeparator: lineSeparatorFor(body), // preserve CRLF bodies
      onSave: (doc) => store.save(doc),
      onOpenLink: (resolution, newTab) => router.open(resolution, newTab),
      onPickAttachment: () => filePicker.open(), // insert.attachment without a payload
      renderIcon: (name) => icons.el(name),      // completion-row icons; optional
      sourceModeThreshold: 600_000,              // bytes; large docs pin to source
      mermaidTheme: 'default',
    }),
  }),
})

setMode(view, 'source') // compartment reconfigure: doc/cursor/scroll preserved
getMode(view.state)     // 'source'
```

Resolution is always injected. Per the `WikilinkResolver` contract, the
resolver receives the target minus alias and fragment; `#Heading` /
`#^block` fragments are split off by the editor and re-attached to the
`LinkResolution` it works with. A bare-fragment link (`[[#Heading]]`)
resolves to the current note.

### Vue

```ts
import { useMarkdownEditor } from '@osdlc/markdown-editor/vue'

const host = ref<HTMLElement | null>(null)
const doc = ref(initialBody)
const mode = ref<'live' | 'source'>('live')

const {
  view,            // ShallowRef<EditorView | null>
  focus,
  cursorLine,      // 1-based line of the selection head
  commands,        // ShallowRef<readonly EditorCommand[]> — the compiled catalogue
  commandStates,   // ShallowRef<Record<string, CommandState>> — refreshed on doc/selection change
  anchors,         // ShallowRef<EditorAnchors | null> — live overlay anchor rects
  runCommand,      // (id, payload?) => boolean
  outline,         // ShallowRef<OutlineEntry[]> — refreshed on doc change; a long note's later headings follow shortly
  getOutline,      // kept for compat; prefer `outline`
  modeForced,      // Ref<'large-file' | null>
  vimMode,         // ShallowRef<VimMode | null> — null while unmounted or with vim off
  insertAttachments, // (files: readonly File[]) => void
  setOptions,      // (patch: Partial<MutableOptions>) => void, e.g. { mermaidTheme }
} = useMarkdownEditor(host, {
  doc,
  mode,
  options: { provider, notePath, onSave, onOpenLink },
})
```

Two-way sync: user edits write `doc`. External `doc` writes replace the content only when the text
differs, so there is no update loop. Saves are not debounced here, because that is the concern of
the app store. The editor mounts when the host element appears and is destroyed on scope dispose.
The wrapper detects the line separator on create and again on each external write. The vue entry
re-exports the types that the chrome layer needs (`EditorView`, `Extension`, `EditorCommand`,
`CommandState`, `EditorAnchors`, `MutableOptions`, …), so the chrome layer can type against them
without importing `@codemirror/*` itself.

## Plugins

Every live-preview behavior is an editor plugin, compiled once per
configuration:

```ts
interface EditorPlugin {
  id: string                                  // 'core.callouts', 'host.bases'; duplicates throw
  syntax?: MarkdownExtension                  // Lezer dialect extension
  inline?: Record<NodeName, InlineHandler>    // viewport-scoped decorations
  block?: Record<NodeName, BlockHandler>      // document-wide (StateField) decorations
  commands?: EditorCommand[]                  // catalogue entries, defined beside their construct
  keymap?: KeyBinding[]
  completions?: CompletionSource[]
  clicks?: ClickHandler[]
  theme?: Extension
  extensions?: Extension
  prec?: PluginPrecedence                     // order among plugins; default 'default'
}
```

`defineEditorPlugin` keeps the literal type; `compilePlugins(plugins, omit?)`
merges a plugin set into one `CompiledPlugins` value. The built-ins, in
dispatch order: `core.headings`, `core.emphasis`, `core.inline-code`,
`core.wikilinks`, `core.embeds`, `core.links`, `core.tags`, `core.tasks`,
`core.lists`, `core.hr`, `core.callouts`, `core.tables`, `core.math`,
`core.mermaid`, `core.code-fences` (mermaid sits earlier so it can claim
`mermaid` fences), `core.html-blocks`, `core.slash`, `core.attachments`,
`core.editor`.

```ts
const host = defineEditorPlugin({
  id: 'host.mentions',
  inline: { TestAtAt: (ref, cx) => cx.mark(ref.from, ref.to, 'cm-mention') },
})

markdownEditorExtensions({
  ...options,
  plugins: [host],   // layered after the built-ins
  omit: ['core.hr'], // drop a built-in by id
})
```

Omitting a plugin removes everything it contributes: its decorations, its
completions, its catalogue commands, **and their chords** — the keymap is
derived from the surviving commands, so no orphan binding stays behind.

## Commands

Every plugin defines its commands beside its construct. The catalogue is
the single source toolbars, palettes, and the slash menu hang off:

```ts
allCommands(state)            // readonly EditorCommand[] from the compiled plugins
commandStates(state)          // Record<id, { active, enabled }> — pure, tree-driven
findCommand(state, id)
runCommand(view, id, payload?) // false when unknown or disabled
```

With a `payload`, a command's `runWith(view, payload)` runs
(`insert.attachment` forwards `readonly File[]` to `insertAttachments`);
without one, the plain `run` runs (`insert.attachment` then calls
`options.onPickAttachment`).

`scope` ([decision](decisions/command-scopes.md); `commandScope(command)`, default `'document'`) says where a
command can act while a table cell editor is open: `'inline'` commands
(format, link) run in the cell, `'block'` commands (heading, list, block
inserts, `insert.*`) report disabled, `'document'` commands (editor, table
structure) run on the outer view. A host command that inserts blocks or
line breaks should set `scope: 'block'`.

The roster:

| Group | Ids | Chord |
|---|---|---|
| format | `format.bold`, `format.italic`, `format.strikethrough`, `format.highlight`, `format.code` | `mod+b`, `mod+i` |
| heading | `heading.1` … `heading.6`, `heading.clear` | — |
| list | `list.bullet`, `list.ordered`, `list.task` | — |
| block | `block.quote`, `block.callout`, `block.code`, `block.details` | — |
| block (tables) | `table.row.insert-above`, `table.row.insert-below`, `table.col.insert-left`, `table.col.insert-right`, `table.row.delete`, `table.col.delete`, `table.align.left`, `table.align.center`, `table.align.right` | `mod+enter` (row below) |
| insert | `insert.hr`, `insert.table`, `insert.attachment` | — |
| link | `link.insert`, `link.remove` | `mod+shift+k` |
| editor | `editor.save`, `editor.toggle-mode` | `mod+s` |

Block commands edit only the marker prefixes of the selected lines; every
structural decision reads the Lezer tree, never a regex over document
structure. There is no `link.set` entry — setting a link needs a target the
editor cannot prompt for, so chrome calls the exported helpers
(`setLinkAt`, `removeLinkAt`) directly. They do nothing in a read-only
editor. `editor.toggle-mode` carries no chord; the mode chord belongs to the
hosting chrome.

### Keybindings

Chords live on the commands (`keybinding: 'mod+shift+k'`, in app-frame spelling, such as
`mod+b`). `toCodeMirrorKey` converts a chord to CodeMirror spelling (`'Mod-Shift-k'`).
`keymapFromCommands` derives the editor keymap from the catalogue.

The structural keymap installs unconditionally, because it holds editing mechanics, not commands:

- Enter continues lists, tasks and quotes.
- Backspace deletes markup-aware and takes an empty list item's marker off whole.
- Tab/Shift-Tab indent list items.

`markdownKeymap` remains exported as a standalone convenience for hosts that assemble their own
stack. `markdownEditorExtensions` does not use it.

`mod+shift+k` rather than `mod+k` is deliberate. Hosts commonly claim `mod+k` for a palette or a
quick switcher. An editor that takes it shadows the host's chord whenever a note has focus.

### Clicks

In live mode, a plain click on a wikilink or tag calls `onOpenLink` if its line is not being
edited (`newTab` = mod/ctrl held). A mod+click opens from anywhere. A click on a line you are
editing positions the cursor normally. The editor recovers targets from the syntax tree at the
clicked position, never from DOM text. A tag click synthesizes
`{ kind: 'external', path: '#<tag>', display: '#<tag>' }`, because `onOpenLink` is the single open
callback. Host plugin click handlers fire whether or not `onOpenLink` is set.

## Autocomplete

- `[[` triggers note completion through `provider.searchNotes`: labels are
  titles, `detail` is the path, aliases are their own entries.
- `[[#` completes the current note's headings from the open document, as far
  as CodeMirror has parsed it (about 100,000 characters past the viewport);
  `[[note#` completes another note's headings through the optional
  `provider.searchHeadings`. A link target cannot hold `[`, `]` or `|`, so a
  heading with one of them is linked by its text without them, which
  `@osdlc/markdown-render` still finds.
- `#` triggers tag completion through `provider.searchTags` where the tag
  dialect lets a tag open (the rule `@osdlc/markdown-tags` parses with), and
  never inside `[[#`.
- `/` on an otherwise-empty line prefix opens the slash menu: every enabled
  catalogue command with `slash !== false`, sectioned (heading, list, block,
  insert first), filtered case-insensitively over label plus
  `slash.keywords`. Applying deletes the `/query` and runs the command.
  Icons render through `options.renderIcon` when present.

The `[[` and `#` sources set `validFor`, and no source fires inside code
(checked against the tree).

## Anchors

For overlay chrome — floating toolbars, link popovers — the editor exposes
its geometry instead of hosting any UI:

```ts
anchorContext(state)  // pure: cursor, selection, enclosing link/table/block
readAnchors(view)     // the same, plus a Rect (or null) for each
anchorsListener(cb)   // extension: cb(readAnchors(view)) on doc, selection or viewport change, or when the parse reaches the cursor
```

Rects are meaningful only in a browser; a headless DOM yields `null` or
unlaid-out rects, with the `AnchorContext` still complete. While a table cell
editor is open, positions inside its cell are measured in the cell editor.

## Find and findings

The editor draws no find bar. Setting `onFind` hands the chords in
`NOTE_FIND_CHORDS` to the host instead of CodeMirror's search panel; a host
that leaves it out keeps the stock panel. The host's bar drives the search
with `setNoteSearch(view, query, limit)` (case-insensitive and literal; it
reveals the first match), `stepNoteSearch(view, 1 | -1)`, `noteSearchStatus`
and `clearNoteSearch`. A `NoteSearchStatus` carries `total`, `index` and
`capped`.

`setNoteFindings(view, findings)` marks host-pushed findings (a save-time
validator's, say) on their 1-based lines with `cm-note-finding*` classes and
the messages as a `title`. Markers follow their lines through edits until the
next push; `clearNoteFindings` drops them.

## Widgets

**Tables.** An inactive `Table` renders as a real table widget. With `tableEditing: 'source'`, a
cursor inside the table shows the source with `cm-table-line` marks. A click on a rendered cell
moves the cursor to that cell's source position. The default `'cell'` mode keeps the table
rendered (see below).

A row with fewer cells than the header shows padding cells. A click on one first appends the row's
missing empty cells, in the row's own pipe and padding style, as one undo step.

Inside a table, Tab/Shift-Tab move between cells, Enter moves down a row, and Mod-Enter inserts a
row below. Every binding declines outside a table. All geometry comes from the Lezer table nodes,
and edits rewrite only the table's own lines. A row added to a table in a blockquote, callout or
list item repeats the container prefix (`> `, the indent) of the line it goes next to.

With `core.math` enabled, `$…$` in a cell renders with KaTeX; the cell shows
the raw LaTeX until KaTeX loads. A `\|` inside such math is a literal `|`, as
in GFM cell splitting. Without `core.math`, cells keep the raw text.

Images in cells render too: `![alt](url)` (absolute `http(s)`, `data:` or
`blob:`), `![[img.png]]` and a relative `![alt](img.png)`. Embeds and relative
paths go through `provider.assetUrl`, as images outside tables do; a target
with no asset shows as a missing link. Cell images are capped at about 4em
tall (`.cm-table-widget td img` in the theme). The cell editor shows the
image's markdown source.

Hovering a rendered table shows a thin bar along its right edge ("Add column") and one along its
bottom edge ("Add row"). A click appends a blank column or row through the same splices as
`table.col.insert-right` / `table.row.insert-below` and puts the cursor in the first new cell (with
`tableEditing: 'cell'`, the cell editor opens there). The bars never take focus, are absolutely
placed so showing them moves nothing (the row bar's height is reserved as padding under the table,
so it never covers the next line), and are absent in read-only or non-editable editors.
`tableControls: false` (option or `setOptions`, default `true`) turns them off along with the
reserved padding. Style them through `.cm-table-add`, `.cm-table-add-column` and
`.cm-table-add-row`; colors use the `--markdown-chrome-*` tokens.

`tableEditing: 'cell'` (option or `setOptions`; the default, with `'source'` as the alternative)
keeps an active table rendered. A click on a cell mounts one nested `EditorView` in it. The nested
view holds the cell's text, with the markdown language and the inline live-preview marks. The
cell's single line always holds the cursor, so hides stay off.

Each inner change is dispatched to the outer document inside that cell's range, so bytes outside the
cell are untouched. The range is mapped through every outer change and re-checked against the Lezer
tree. Outer changes to it (undo, other edits) are pushed back into the cell. A keystroke in the cell
renders nothing else: the other cells did not change, so the table is rendered again only when the
cell closes or another edit reaches the table. Every outer transaction that carries a cell edit has
the editor's own annotation (undo/redo run from a cell do not), as does every write to a cell
range. See [the decision](decisions/table-cell-editing.md).

An escaped pipe `\|` shows as `|`, and a typed `|` writes `\|`. A pipe typed after a trailing
backslash also doubles that backslash (`\\\|`), so it never splits the cell. If a cell text ends in
an odd run of backslashes, it gets a space before a tight closing pipe (`|c\ |d|`), so the
backslash never escapes that pipe. Paste and typing over a range do the same.

The outer selection mirrors the cell selection, so command states and anchors read it (anchor rects
are measured in the cell). A read-only or non-editable view opens no cell editor, and a view that
becomes read-only closes its open cell. In such a view:

- A drag still selects cells, and a range copies.
- Cut copies without emptying.
- Delete, paste and typing change nothing.

Keys in a cell route by scope:

| Keys | Handled by |
|---|---|
| Tab/Shift-Tab, Enter, Mod-Enter | the table commands above; the cell editor reopens on the target cell |
| Escape | closes the cell; the outer cursor goes to the start of the line after the table |
| Arrow keys at a cell edge | Left/Right to the previous/next cell, Up/Down to the same column one row over; past the table edge, to the adjacent line |
| Shift+Arrow at a cell edge | starts a cell range with the neighbouring cell |
| Mod-A | selects the cell text; again, every cell of the table |
| Text editing (`defaultKeymap`, less `Mod-/`) | the cell |
| Chords of `scope: 'inline'` commands | the cell (`mod+b` wraps the cell selection) |
| Every other outer binding (save, find, undo/redo, host plugin chords) | forwarded to the outer view, derived from its `keymap` facet |

Leaving the table at the start or end of the document adds a line break to land on. The landing
line is the blank line under the table. GFM ends a table only at a blank line, so a text line
without a pipe directly under the last row is a row.

In live mode, text inserted on that empty or whitespace-only line (typing, paste, completion, drop)
gets a line break at the line start. This keeps a blank line between the table and the new
paragraph. When a paragraph follows that line, a line break also goes at its end, so the two stay
apart. Text that starts with `|` is left alone, as is a table that shows its source. IME composition
is left alone too: text composed directly on that line joins the table as a row.

Keydown always bubbles to host chrome. While a cell is open, `'block'` commands report disabled. A
cell is always in vim insert mode, and leaving it by key puts the outer view in normal mode. A cell
has no completion. Find does not highlight inside rendered tables. Pasting or dropping files does
not attach them.

**Cell ranges** (both `tableEditing` modes). Dragging from one
rendered cell into another selects the rectangle between them; a drag that
leaves an open cell editor closes it. Shift+click extends from the range
anchor or the open cell. The selected cells carry `cm-table-cell-selected`,
tinted from `--markdown-link`.
While a range is set, no cell editor is open, the outer view has focus, the
outer cursor sits at the anchor cell's source, and the table stays rendered.

| Keys in a range | Effect |
|---|---|
| Shift+Arrow | moves the head cell |
| Arrow | collapses onto the head cell (opens its editor with cell editing) |
| Escape | clears the range; the cursor goes to the line after the table |
| Delete, Backspace | empties every selected cell, one undo step |
| Mod-A | selects every cell |
| A printable key | replaces the anchor cell's text and keeps editing there |

Copy writes `text/plain` as TSV (escaped pipes unescaped, tabs and line
breaks as spaces) and `text/html` as a `<table>` of the shown text, each
cell also carrying its markdown in `data-markdown-cell`. Cut copies, then
empties the cells.

Paste with a cell editor open or a range set reads the clipboard as a grid. It tries four formats
in this order:

1. An HTML `<table>` with no other text beside it. It is parsed with `DOMParser`, as text only, and
   is never inserted into the page.
2. TSV: the same tab count on every line, and some line with two non-empty cells.
3. Markdown table rows, parsed by the Lezer markdown parser: a whole table, or rows that each start
   with a pipe.
4. CSV with CRLF line breaks: two or more records of the same width, at least two fields wide, and
   no field with spaces around it.

Tab-indented code and a shell pipeline stay text. The grid fills from the open cell or the top-left
cell of the range. A one-cell clipboard fills every cell of a larger range. When the grid overflows,
the table grows through the row and column splices. The paste is one transaction and one undo step
(`input.paste`), and the pasted block becomes the range. A plain paste in a cell editor stays a text
paste, and a tabular paste outside a table is ordinary text.

**Math.** `mathSyntax` (a `MarkdownConfig` beside `markdownSyntax`) parses
`$inline$` and `$$display$$`; KaTeX renders them. A display block that
fills its lines renders as a block widget; a mid-line `$$…$$` stays inline
in display mode. Pending renders show the raw LaTeX. Hosts must import
`katex/dist/katex.min.css` themselves; nothing is bundled.

**Mermaid.** ` ```mermaid ` fences render as diagrams; a render error shows
the fenced source with an error affordance and never throws into the update
cycle. The render theme is runtime-mutable: `setOptions(view, { mermaidTheme })`
re-renders under the new theme.

**HTML blocks and `<details>`.** HTML blocks render sanitized — no raw
document text ever reaches `innerHTML`. `<details>`/`</details>` pairs get
a chevron-and-summary toggle; the body folds and unfolds as ephemeral view
state, and the `open` attribute picks only the initial fold — it is never
written back to the document. Broken markup (unclosed openers, stray
closers) stays visible as plain text.

**Transclusion.** With `provider.loadNote`, a non-image `![[Note]]` /
`![[Note#Heading]]` / `![[Note#^block]]` expands to the rendered note (or
slice), depth 1 — nested embeds inside the expansion stay pills. Without
`loadNote` (or on a miss) the embed stays a collapsed pill with an open
affordance.

**Attachments.** With `provider.saveAttachment`, pasting or dropping files
inserts a pending marker ("Uploading …") that maps through concurrent
edits; on resolve, `![[target]]` lands at the marker's position, and a
batch stacks one embed per line. On reject the marker disappears.
`insertAttachments(view, files)` runs the same flow at the cursor —
chrome's file-picker path. Without `saveAttachment`, paste/drop falls
through to CodeMirror's defaults.

Async widget renders coalesce through `requestRedraw(view)`, behind bounded LRU caches. The
rendered-table cache is also capped at 4 million characters. A host can call `requestRedraw` after
it invalidates external state that the widgets read.

## Large documents

A document whose UTF-8 byte size exceeds `sourceModeThreshold` (default
`DEFAULT_SOURCE_MODE_THRESHOLD`, 600 000) is pinned to source mode: `getMode`
reports `'source'` whatever mode is stored, and every decoration layer
returns nothing before any tree walk.
`setMode` still records the mode asked for. `modeForced(state)` reports
`'large-file'` (or `null`) so chrome can explain the pinned toggle. The force
is derived per transaction — deleting below the threshold restores the last
stored mode.

`@osdlc/markdown-editor/limits` exports `DEFAULT_SOURCE_MODE_THRESHOLD` and
`utf8ByteLength` without importing CodeMirror, so a host can size a note
before loading the editor.

## Vim

`vim: true` installs `@replit/codemirror-vim` ahead of the editor's own
keymaps. `vimModeListener(view, onChange)` reports `VimMode` changes; the Vue
wrapper exposes them as `vimMode` and turns vim on or off when a reactive
`options.vim` changes.

## Line separators

The document's separator is framing, detected — never normalized. Pass
`lineSeparator: lineSeparatorFor(body)` when creating the editor; a CRLF
body then round-trips byte-exact through edits and saves. When unset,
emissions join with `'\n'`.

## Out of scope

- Block drag handles.
- Table editing beyond the `tableEditing: 'cell'` default and
  cell ranges (see Tables): selecting part of one cell's text together with
  other cells.
- Toolbar, bubble menu, and link-popover chrome. That is a host's chrome
  layer; this package only exposes the catalogue and anchors it builds on.
- Frontmatter UI. The editor sees the body only.
- Recursive transclusion beyond depth 1.

## Hosting and chrome

The editor ships no chrome. Toolbars, palettes, mode toggles, and popovers
live in a host's chrome layer, built on the seams above: the command
catalogue (`toCommandContributions` adapts it to palette shape, and
`toChordRows` lists its chords for a shortcut list, plus `NOTE_FIND_CHORDS`
when passed `{ find: true }`), the derived keymap, `anchorsListener`, and
`setOptions`. Hosts extend the editor itself through the plugin seam:

```ts
const callsigns = defineEditorPlugin({
  id: 'host.callsigns',
  inline: { HashTag: (ref, cx) => cx.mark(ref.from, ref.to, 'cm-callsign') },
  clicks: [{ selector: '.cm-callsign', run: (view, pos) => openCallsign(view, pos) }],
})
```

## Theming

All colors read the `--markdown-*` variable contract defined by
`@osdlc/markdown-render/theme.css` (text, muted, link, link-missing, tag,
highlight, code, blockquote-border, hr, surface, per-type callout accents)
through `EditorView.baseTheme`, with the same neutral light/dark fallbacks.
Hosts theme by setting variables — importing markdown-render's `theme.css` next
to the editor gives renderer and editor one palette. Dark fallbacks follow
CodeMirror's `&dark` scoping.

## Known deviations and notes

- Code-fence backtick markers stay visible in live preview; the fence gets
  a background and a language label (not Obsidian's full fence-hiding).
- Setext headings are left to the default markdown highlighter; only ATX
  headings get live-preview treatment and outline entries.
- `[!type]` on a blockquote's first line also parses as a shortcut-reference
  Link in Lezer's grammar; the callout chrome claims it explicitly, so it
  never renders as a link.
- Markdown images: absolute `http(s):`/`data:`/`blob:` URLs are used
  directly; anything else goes through `provider.assetUrl`. Wikilink image
  embeds always go through `assetUrl`.
- Multi-line replace widgets (tables, block math, mermaid, HTML blocks) are
  computed document-wide from StateFields (CodeMirror requires it); inline
  decorations are viewport-scoped in a ViewPlugin.
- The syntax tree may be partially parsed for very large documents;
  decorations recompute as the parse progresses. Builders accept partial
  trees rather than forcing a full parse.

## Stability

The package is 0.x. Within it, an item is **stable** or **experimental**.

**Stable** items are the ones hosts build on. A breaking change to one comes only in a new minor
version and is marked **Breaking** in the changelog:

`markdownEditorExtensions`, `MarkdownEditorOptions`, `EditorMode`, `LinkResolution`,
`WikilinkResolver`, `NoteSearchResult`, `TagSearchResult`, `OutlineEntry`, `NoteSearchStatus`,
`scrollLineToTop`, `vimModeListener`, `DEFAULT_SOURCE_MODE_THRESHOLD`, `utf8ByteLength`,
`EditorPlugin`, `defineEditorPlugin`, `compilePlugins`, `BUILTIN_PLUGINS`, `EditorCommand`,
`CommandState`, `toChordRows`, `toCodeMirrorKey`, `enclosing`, `setLinkAt`, `removeLinkAt`,
`anchorContext`, `readAnchors`, `AnchorContext`, `EditorAnchors`, `useMarkdownEditor`.

**Experimental** is every other export. Each carries an `@experimental` tag in its doc comment,
and one may change or go in any release. A test compares the tags with this list. The decoration
builders, the block-widget field, the redraw effect, the structural keymap,
the table cell-editor probes, the findings line probe and the plugin facet are not exported at
all.

## Development

```sh
pnpm install
pnpm --filter @osdlc/markdown-editor... build   # the siblings it uses, then this package
pnpm --filter @osdlc/markdown-editor test
pnpm --filter @osdlc/markdown-editor typecheck
pnpm --filter @osdlc/markdown-editor bench      # vitest bench; the repository's perf gate runs it on pull requests
```

Decoration builders, completion sources, commands, and mode switching are
tested headless at the state level. A swap-writer matrix
dispatches every catalogue command across the corpus and asserts byte
identity outside the changed ranges. The Vue wrapper mounts a real
`EditorView` against happy-dom, registered first through the dynamic imports
in `tests/setup-dom.ts`. `examples/` holds runnable usage that imports the package by name.

`npm audit --omit=dev` on a clean install reports low advisories for `katex` (a
prototype-pollution range through `mermaid` and `remark-math`, pulled in by
`@osdlc/markdown-render`); the fix is outside this package.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
