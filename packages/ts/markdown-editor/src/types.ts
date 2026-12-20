/**
 * Public types for the Obsidian-style live-preview editor.
 *
 * The editor never resolves links, searches an index, or maps assets itself —
 * all of that is injected through an {@link EditorIndexProvider}, so the same
 * editor serves a live vault, a fixture, and a test stub. The resolver
 * types come from `@osdlc/markdown-render`, which is the contract both the
 * renderer and this editor share.
 */

import type {
  LinkResolution,
  LoadedNote,
  MermaidTheme,
  WikilinkResolver,
} from '@osdlc/markdown-render'
import type { TagDialect } from '@osdlc/markdown-tags'
import type { EditorPlugin } from './plugin.ts'
import type { TablePadding } from './plugins/table-writes.ts'

export type { LinkResolution, WikilinkResolver } from '@osdlc/markdown-render'

/**
 * `'source'` — plain markdown with syntax-highlight marks, no hiding and no
 * widgets. `'live'` — Obsidian-style live preview: markup hidden and widgets
 * rendered except on lines intersecting the selection.
 */
export type EditorMode = 'source' | 'live'

/**
 * A document's line separator, as `lineSeparatorFor` detects it from the body.
 *
 * @experimental
 */
export type LineSeparator = '\n' | '\r\n'

/** One note as the completion index reports it. */
export interface NoteSearchResult {
  path: string
  title: string
  aliases?: string[]
}

/** One tag as the completion index reports it. */
export interface TagSearchResult {
  tag: string
  count: number
}

/**
 * Everything the editor needs from the host's vault index: note and tag
 * search for autocomplete, wikilink resolution for live preview, and asset
 * URL mapping for image embeds.
 *
 * @experimental
 */
export interface EditorIndexProvider {
  searchNotes(q: string): Promise<NoteSearchResult[]>
  searchTags(q: string): Promise<TagSearchResult[]>
  /** Synchronous wikilink resolver — the same contract the renderer uses. */
  resolveLink: WikilinkResolver
  /** Map an embed target (or relative image path) to a loadable URL. `null` = missing. */
  assetUrl(target: string, fromPath?: string): string | null
  /**
   * Search another note's headings for `[[Note#` completion. `notePath`
   * is the resolved path of the target note; `q` is the text typed after `#`.
   * When absent, cross-note heading completion is disabled (the current
   * note's own `[[#` completion still works — it reads the open document).
   */
  searchHeadings?(
    notePath: string,
    q: string,
  ): Promise<{ heading: string; depth: number; line: number }[]>
  /**
   * Load a note's body for transclusion expansion. `null` = missing.
   * When absent, non-image embeds stay collapsed pills.
   */
  loadNote?(path: string): Promise<LoadedNote | null>
  /**
   * Persist a pasted/dropped attachment and return the embed target to write
   *, e.g. `'attachments/img.png'`. When absent, paste/drop of files is
   * left to CodeMirror's defaults.
   */
  saveAttachment?(file: File, notePath?: string): Promise<string>
}

/**
 * Options for {@link markdownEditorExtensions}.
 *
 * `mode`, `lineSeparator`, and `vim` are compartment-backed at runtime
 * (`setMode`, `setLineSeparator`, `useMarkdownEditor`'s internal vim watch)
 * — a future whole-options reconfigure must not treat this facet as their
 * source of truth.
 */
export interface MarkdownEditorOptions {
  provider: EditorIndexProvider
  /** Path of the note being edited, forwarded to the resolver/assetUrl. */
  notePath?: string
  /** Initial mode. Default `'live'`. */
  mode?: EditorMode
  /**
   * Document line separator; framing, detected from the body, never
   * normalized. When unset, emissions join with `'\n'` — a CRLF doc is
   * silently normalized on save — so callers building their own state must
   * pass `lineSeparatorFor(body)`. CodeMirror's line model round-trips only a
   * uniform separator: `lineSeparatorFor` picks the first break, and a
   * mixed-endings body is emitted uniformly with it.
   */
  lineSeparator?: LineSeparator
  /** Called on mod+s with the current document. The key event is consumed. */
  onSave?: (doc: string) => void
  /**
   * Called on a find chord (`NOTE_FIND_CHORDS` in `search.ts`). Setting it
   * claims those chords from the stock `searchKeymap`; a host that leaves it
   * out keeps CodeMirror's own search panel. The host then drives the editor
   * from `setNoteSearch` and friends; nothing here opens any UI.
   */
  onFind?: () => void
  /**
   * Called when a wikilink, tag, or transclusion pill is opened: mod+click
   * anywhere, plain click when the line is not being edited, or the pill's
   * open affordance. `newTab` is true for mod/ctrl clicks. Tag clicks
   * synthesize `{ kind: 'external', path: '#<tag>', display: '#<tag>' }`.
   */
  onOpenLink?: (r: LinkResolution, newTab: boolean) => void
  readOnly?: boolean
  /**
   * Modal (vim-style) editing. Installs `@replit/codemirror-vim` ahead of the
   * editor's own keymaps, so a vim-mapped key (e.g. normal-mode `Enter`)
   * wins over a plugin chord bound to the same key. Runtime-mutable via its
   * own compartment, like `mode` and `lineSeparator`.
   */
  vim?: boolean
  /** Initial mermaid render theme; runtime-mutable afterwards via `setOptions`. */
  mermaidTheme?: MermaidTheme
  /**
   * Initial table editing style, `'cell'` (default) or `'source'`;
   * runtime-mutable afterwards via `setOptions`.
   */
  tableEditing?: 'source' | 'cell'
  /**
   * Initial table hover bars (add row / add column), default `true`;
   * runtime-mutable afterwards via `setOptions`. `false` also drops the
   * space reserved under the table for the row bar.
   */
  tableControls?: boolean
  /**
   * Initial table padding, default `false`; runtime-mutable afterwards via
   * `setOptions`. See `MutableOptions.tablePadding`.
   */
  tablePadding?: TablePadding
  /**
   * UTF-8 byte size above which the document is pinned to source mode,
   * re-checked on every change. Default `DEFAULT_SOURCE_MODE_THRESHOLD`.
   */
  sourceModeThreshold?: number
  /**
   * Called when `insert.attachment` runs without a `File` payload, so
   * chrome can open a file picker and feed `insertAttachments`. The command
   * is enabled whenever this or `provider.saveAttachment` exists; without a
   * payload and without this callback its `run` returns `false` and inserts
   * nothing.
   */
  onPickAttachment?: () => void
  /**
   * Render an icon element for `name` (an icon token, e.g. `'i-lucide-bold'`)
   * in the chrome this engine draws as plain DOM: completion rows such as the
   * slash menu, and a transclusion's kind badge. Absent — or returning null —
   * means icon-less chrome, which renders cleanly without it.
   */
  renderIcon?(name: string): HTMLElement | null
  /**
   * Which inline `#tag` rule live preview applies: `obsidian` (the default),
   * `unicode` or `ascii`, as `@osdlc/markdown-tags` defines them. Fixed for
   * the view's life: a change takes a new view.
   */
  tagDialect?: TagDialect
  /** Host plugins, compiled after the built-ins on the same contract. */
  plugins?: EditorPlugin[]
  /** Built-in (or host) plugin ids to leave out, e.g. `['core.callouts']`. */
  omit?: string[]
}

/** One entry of the document outline, from `getOutline`/`extractOutline`. */
export interface OutlineEntry {
  /** 1-6, matching `#`-`######`. */
  depth: number
  /** Heading text without the `#` prefix. */
  text: string
  /** 1-based line number. */
  line: number
}
