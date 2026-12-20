/**
 * `@osdlc/markdown-editor` — an Obsidian-style CodeMirror 6 live-preview
 * markdown editor.
 *
 * Framework-free: this entry never imports Vue. The Vue 3 wrapper lives at
 * `@osdlc/markdown-editor/vue`.
 *
 * Design constraint: every live-preview decision comes from
 * `@codemirror/lang-markdown`'s Lezer syntax tree. The Obsidian dialect
 * (wikilinks, embeds, tags, `==highlight==`) is a Lezer markdown *extension*
 * of that parser. There is no bespoke markdown parser in this package, and
 * there must not be one. See `decisions/lezer-tree-only.md`.
 *
 * Stability: the items the README lists as stable follow semver. Every other
 * export is tagged `@experimental` and may change in a minor release.
 */

export { markdownEditorExtensions } from './extensions.ts'
export {
  getMode,
  lineSeparatorFor,
  modeForced,
  requestRedraw,
  scrollLineToTop,
  setLineSeparator,
  setMode,
} from './state.ts'
export { DEFAULT_SOURCE_MODE_THRESHOLD, utf8ByteLength } from './limits.ts'
export { getOptions, type MutableOptions, setOptions } from './options.ts'
export { insertAttachments } from './plugins/attachments.ts'
export { activeCellEditor, type TableEditing } from './plugins/table-cell-editor.ts'
export type { TablePadding } from './plugins/table-writes.ts'
export { extractOutline } from './outline.ts'
export { vimModeListener, type VimMode } from './vim.ts'
export {
  clearNoteSearch,
  NOTE_FIND_CHORDS,
  noteSearchStatus,
  setNoteSearch,
  stepNoteSearch,
  type NoteSearchStatus,
} from './search.ts'
export { clearNoteFindings, setNoteFindings, type NoteFinding } from './findings.ts'

export type {
  EditorIndexProvider,
  EditorMode,
  LineSeparator,
  LinkResolution,
  NoteSearchResult,
  MarkdownEditorOptions,
  OutlineEntry,
  TagSearchResult,
  WikilinkResolver,
} from './types.ts'

// Plugin contract, shared by built-ins and host plugins.
export {
  compilePlugins,
  defineEditorPlugin,
  type BlockContext,
  type BlockHandler,
  type ClickHandler,
  type CompiledPlugins,
  type EditorPlugin,
  type InlineContext,
  type InlineHandler,
  type NodeName,
  type PluginPrecedence,
} from './plugin.ts'
export { BUILTIN_PLUGINS } from './plugins/index.ts'

// Command catalogue.
export {
  allCommands,
  commandScope,
  commandStates,
  findCommand,
  runCommand,
  type CommandGroup,
  type CommandScope,
  type CommandState,
  type EditorCommand,
} from './commands/catalogue.ts'
export {
  toChordRows,
  toCommandContributions,
  type EditorChordRow,
  type EditorCommandContribution,
} from './commands/contributions.ts'
export { keymapFromCommands, toCodeMirrorKey } from './keys.ts'

// Pure syntax-tree helpers, usable by host plugins and commands.
export {
  blockAt,
  enclosing,
  inCode,
  isImageTarget,
  resolveTarget,
  splitTarget,
  wikilinkTarget,
} from './tree.ts'

// Anchor context for overlay positioning (toolbars, popovers).
export {
  anchorContext,
  anchorsListener,
  readAnchors,
  type AnchorContext,
  type EditorAnchors,
  type AnchorRect,
} from './anchors.ts'

// Building blocks, individually usable by hosts assembling their own stack.
// The decoration builders, the block-widget field and the redraw effect are
// internal and not exported.
export { markdownSyntax, markdownSyntaxFor } from './markdown-extension.ts'
export { markdownEditorTheme } from './theme.ts'
export {
  insertLink,
  markdownKeymap,
  removeLinkAt,
  saveDocument,
  setLinkAt,
  toggleBold,
  toggleHighlight,
  toggleInlineCode,
  toggleItalic,
  toggleStrikethrough,
} from './commands.ts'
export {
  wikilinkCompletionSource,
  tagCompletionSource,
  markdownCompletion,
} from './autocomplete.ts'
