/**
 * Editor theming, routed entirely onto the `--markdown-*` variable contract
 * defined by `@osdlc/markdown-render/theme.css`. No hardcoded palette: every
 * color is `var(--markdown-*, <neutral fallback>)`, with `&dark` fallbacks so a
 * host that sets no variables still gets a sane dark editor. Hosts theme by
 * setting variables on any ancestor — never by overriding these selectors.
 */

import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/**
 * The live-preview theme: colours, fonts and spacing read from the host's
 * `--markdown-*` CSS variables, with fallbacks that inherit from the page.
 *
 * @experimental
 */
export const markdownEditorTheme: Extension = [
  EditorView.baseTheme({
    '&': {
      color: 'var(--markdown-text, inherit)',
      backgroundColor: 'transparent',
    },
    '.cm-content': {
      caretColor: 'var(--markdown-text, currentColor)',
      lineHeight: '1.6',
    },

    // ---- Headings -------------------------------------------------------
    // Scale and weight kept matched with the renderer's reading-mode (`theme.css`)
    // h1-h6 rule: same six sizes and the same 600 weight, so
    // switching between live and reading mode does not resize the document.
    //
    // `@codemirror/language`'s `defaultHighlightStyle` — wired in as a
    // fallback highlighter in `extensions.ts` — sets `text-decoration:
    // underline` and `font-weight: bold` directly on each heading token's
    // span. An element's own declared value always wins over one it would
    // otherwise inherit, so without a reset `.cm-heading`'s weight never
    // reaches the visible text and every heading renders underlined. `.cm-heading *`
    // resets both at the same specificity as the `.cm-strong` /
    // `.cm-wikilink-missing` / `.cm-task-checked` rules further down, so
    // those still win their own marks inside a heading by source order.
    '.cm-heading *': { textDecoration: 'none', fontWeight: 'inherit' },
    '.cm-heading': { fontWeight: '600' },
    '.cm-h1': { fontSize: '1.6em' },
    '.cm-h2': { fontSize: '1.35em' },
    '.cm-h3': { fontSize: '1.15em' },
    '.cm-h4': { fontSize: '1.05em' },
    '.cm-h5': { fontSize: '1em' },
    '.cm-h6': { fontSize: '0.9em', color: 'var(--markdown-muted, #656d76)' },

    // ---- Inline styling -------------------------------------------------
    '.cm-strong': { fontWeight: '700' },
    '.cm-em': { fontStyle: 'italic' },
    '.cm-strikethrough': { textDecoration: 'line-through' },
    '.cm-highlight': {
      backgroundColor: 'var(--markdown-highlight-bg, #fff8c5)',
      borderRadius: '0.15em',
      padding: '0 0.1em',
    },
    '.cm-inline-code': {
      backgroundColor: 'var(--markdown-code-bg, #f6f8fa)',
      borderRadius: '0.3em',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: '0.9em',
      padding: '0.1em 0.25em',
    },
    '.cm-link': { color: 'var(--markdown-link, #0969da)' },
    '.cm-url': { color: 'var(--markdown-link, #0969da)', opacity: '0.8' },

    // ---- Wikilinks and tags --------------------------------------------
    '.cm-wikilink': { color: 'var(--markdown-link, #0969da)', cursor: 'pointer' },
    '.cm-wikilink-missing': {
      color: 'var(--markdown-link-missing, #bc4c00)',
      textDecoration: 'underline dotted',
    },
    '.cm-hashtag': {
      backgroundColor: 'var(--markdown-tag-bg, #ddf4ff)',
      color: 'var(--markdown-tag-fg, #0969da)',
      borderRadius: '0.75em',
      padding: '0.05em 0.5em',
      fontSize: '0.9em',
      cursor: 'pointer',
    },

    // ---- Tasks ----------------------------------------------------------
    '.cm-task-marker input': {
      margin: '0 0.4em 0 0',
      verticalAlign: 'middle',
      cursor: 'pointer',
      accentColor: 'var(--markdown-link, #0969da)',
    },
    '.cm-task-checked': {
      color: 'var(--markdown-muted, #656d76)',
      textDecoration: 'line-through',
    },

    // ---- Horizontal rule ------------------------------------------------
    '.cm-hr-widget': { display: 'inline-block', width: '100%', verticalAlign: 'middle' },
    '.cm-hr-widget hr': {
      border: '0',
      borderTop: '1px solid var(--markdown-hr, #d0d7de)',
      margin: '0.6em 0',
    },

    // ---- Callouts -------------------------------------------------------
    '.cm-callout-line': {
      '--cm-callout-accent': 'var(--markdown-callout-note, #0969da)',
      backgroundColor: 'color-mix(in srgb, var(--cm-callout-accent) 8%, transparent)',
      borderLeft: '3px solid var(--cm-callout-accent)',
      paddingLeft: '0.75em',
    },
    '.cm-callout-info': { '--cm-callout-accent': 'var(--markdown-callout-info, #0969da)' },
    '.cm-callout-tip': { '--cm-callout-accent': 'var(--markdown-callout-tip, #1a7f37)' },
    '.cm-callout-warning': { '--cm-callout-accent': 'var(--markdown-callout-warning, #9a6700)' },
    '.cm-callout-danger': { '--cm-callout-accent': 'var(--markdown-callout-danger, #cf222e)' },
    '.cm-callout-quote': { '--cm-callout-accent': 'var(--markdown-callout-quote, #656d76)' },
    '.cm-callout-title': { color: 'var(--cm-callout-accent)', fontWeight: '600' },
    '.cm-callout-title-widget': {
      color: 'var(--cm-callout-accent)',
      fontWeight: '600',
      marginRight: '0.35em',
    },
    '.cm-callout-icon': {
      display: 'inline-block',
      width: '1.2em',
      textAlign: 'center',
      marginRight: '0.25em',
    },

    // ---- Code fences ----------------------------------------------------
    '.cm-codeblock-line': {
      backgroundColor: 'var(--markdown-code-bg, #f6f8fa)',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: '0.9em',
    },
    '.cm-codeblock-first': { borderRadius: '0.4em 0.4em 0 0' },
    '.cm-codeblock-last': { borderRadius: '0 0 0.4em 0.4em' },
    '.cm-codeblock-lang': {
      float: 'right',
      color: 'var(--markdown-muted, #656d76)',
      fontSize: '0.75em',
      padding: '0 0.4em',
      userSelect: 'none',
    },

    // ---- Widgets built from rendered HTML -------------------------------
    //
    // `.cm-content` is `white-space: pre-wrap` — it has to be, the document is
    // text — and these four widgets inject a rendered HTML fragment into that
    // inherited context, where the newlines BETWEEN the fragment's elements
    // paint as blank lines instead of collapsing. A table then draws a band of
    // empty space above and below itself and pushes the rest of the note out of
    // the viewport. The widgets are markup, not document text, so they opt back
    // into normal collapsing.
    '.cm-table-widget, .cm-transclusion-embed, .cm-html-block-widget, .cm-details-widget': {
      whiteSpace: 'normal',
    },
    // An image in a cell keeps to the line: it scales down, never up.
    '.cm-table-widget td img, .cm-table-widget th img': {
      maxWidth: '100%',
      maxHeight: '4em',
      width: 'auto',
      height: 'auto',
      verticalAlign: 'middle',
    },
    '.cm-table-cell-editing': {
      outline: '2px solid var(--markdown-link, #0969da)',
      outlineOffset: '-2px',
    },
    // A cell range: the link color, tinted. The outer cursor stays hidden
    // while the range stands in for it.
    '.cm-table-widget .cm-table-cell-selected': {
      backgroundColor: 'color-mix(in srgb, var(--markdown-link, #0969da) 16%, transparent)',
    },
    '&.cm-table-range-active .cm-cursorLayer': { display: 'none' },
    // Hover bars that append a column (right edge) or a row (bottom edge).
    // The widget shrinks to the table so the bars sit on its edges, and keeps
    // room for the column bar when the table is full width; the bars are
    // absolutely placed and fade in, so showing them moves nothing. The row
    // bar's height is reserved as bottom padding, so it never overlaps the
    // line after the table. Each bar touches the table and clips its fill to
    // the content box, so the pointer never crosses a gap that would drop the
    // hover.
    '.cm-table-widget.cm-table-editable': {
      position: 'relative',
      width: 'fit-content',
      maxWidth: 'calc(100% - 1.25em)',
      paddingBottom: '1.25em',
    },
    '.cm-table-add': {
      position: 'absolute',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      margin: '0',
      border: 'none',
      borderRadius: 'var(--markdown-chrome-radius, 0.3em)',
      backgroundColor: 'var(--markdown-chrome-hover-bg, #eaeef2)',
      backgroundClip: 'content-box',
      color: 'var(--markdown-chrome-fg, #656d76)',
      font: 'inherit',
      fontSize: '0.8em',
      lineHeight: '1',
      cursor: 'pointer',
      opacity: '0',
      pointerEvents: 'none',
      transition: 'opacity 0.12s',
    },
    '.cm-table-add:hover': {
      backgroundColor: 'var(--markdown-chrome-border, #d0d7de)',
      color: 'var(--markdown-text, inherit)',
    },
    '.cm-table-add-column': {
      top: '0',
      bottom: '0',
      left: '100%',
      width: '1.25em',
      padding: '0 0 0 3px',
    },
    '.cm-table-add-row': {
      left: '0',
      right: '0',
      bottom: '0',
      height: '1.25em',
      padding: '3px 0 0 0',
    },
    '.cm-table-widget:hover > .cm-table-add': { opacity: '1', pointerEvents: 'auto' },
    '.cm-content[contenteditable="false"] .cm-table-add': { display: 'none' },

    // ---- Embeds ---------------------------------------------------------
    '.cm-image-embed': { padding: '0.25em 0' },
    '.cm-image-embed img': { maxWidth: '100%', height: 'auto', borderRadius: '0.25em' },
    '.cm-transclusion-pill': {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '0.35em',
      border: '1px solid var(--markdown-blockquote-border, #d0d7de)',
      borderRadius: '0.75em',
      backgroundColor: 'var(--markdown-surface, #ffffff)',
      color: 'var(--markdown-link, #0969da)',
      padding: '0.05em 0.6em',
      fontSize: '0.9em',
      cursor: 'pointer',
      userSelect: 'none',
    },
    '.cm-transclusion-missing': {
      color: 'var(--markdown-link-missing, #bc4c00)',
      cursor: 'default',
    },
    '.cm-transclusion-open': { opacity: '0.7' },
    // An expanded embed is content from somewhere else, indented under a rule
    // so the reader can see where the host note stops and resumes.
    '.cm-transclusion-embed': {
      borderLeft: '2px solid var(--markdown-blockquote-border, #d0d7de)',
      paddingLeft: '0.8em',
      margin: '0.2em 0',
    },
    '.cm-transclusion-header': {
      display: 'flex',
      alignItems: 'center',
      gap: '0.4em',
      color: 'var(--markdown-muted, #656d76)',
      fontSize: '0.8em',
      userSelect: 'none',
    },
    '.cm-transclusion-fold': { cursor: 'pointer', lineHeight: '1', opacity: '0.7' },
    '.cm-transclusion-kind': {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '0.25em',
      border: '1px solid var(--markdown-blockquote-border, #d0d7de)',
      borderRadius: '0.75em',
      padding: '0 0.5em',
    },
    '.cm-transclusion-collapsed .cm-transclusion-body': { display: 'none' },

    // ---- Completion tooltip (slash menu and link/tag completion) --------
    '.cm-tooltip.cm-tooltip-autocomplete': {
      backgroundColor: 'var(--markdown-chrome-bg, #ffffff)',
      border: '1px solid var(--markdown-chrome-border, #d0d7de)',
      borderRadius: 'var(--markdown-chrome-radius, 0.3em)',
      color: 'var(--markdown-text, inherit)',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      fontFamily: 'inherit',
      maxHeight: '18em',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
      display: 'flex',
      alignItems: 'center',
      gap: '0.4em',
      padding: '0.2em 0.6em',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'var(--markdown-chrome-hover-bg, #eaeef2)',
      color: 'inherit',
    },
    '.cm-tooltip.cm-tooltip-autocomplete .cm-completionDetail': {
      color: 'var(--markdown-chrome-fg, #656d76)',
      fontStyle: 'normal',
      marginLeft: 'auto',
    },
    '.cm-tooltip.cm-tooltip-autocomplete .cm-completionSection': {
      color: 'var(--markdown-chrome-fg, #656d76)',
      fontSize: '0.75em',
      fontWeight: '600',
      textTransform: 'uppercase',
      letterSpacing: '0.05em',
      padding: '0.4em 0.8em 0.15em',
      borderTop: '1px solid var(--markdown-chrome-border, #d0d7de)',
    },
    '.cm-tooltip.cm-tooltip-autocomplete .cm-completionSection:first-child': {
      borderTop: 'none',
    },
    '.markdown-slash-kbd': {
      color: 'var(--markdown-chrome-fg, #656d76)',
      border: '1px solid var(--markdown-chrome-border, #d0d7de)',
      borderRadius: 'var(--markdown-chrome-radius, 0.3em)',
      fontFamily: 'inherit',
      fontSize: '0.75em',
      padding: '0.05em 0.35em',
    },
  }),
  // Dark fallbacks, active only when the host sets no --markdown-* variables.
  // Mirrors the dark palette in `@osdlc/markdown-render/theme.css`.
  EditorView.baseTheme({
    '&dark .cm-highlight': { backgroundColor: 'var(--markdown-highlight-bg, #4a3c00)' },
    '&dark .cm-inline-code': { backgroundColor: 'var(--markdown-code-bg, #161b22)' },
    '&dark .cm-link': { color: 'var(--markdown-link, #4493f8)' },
    '&dark .cm-url': { color: 'var(--markdown-link, #4493f8)' },
    '&dark .cm-wikilink': { color: 'var(--markdown-link, #4493f8)' },
    '&dark .cm-wikilink-missing': { color: 'var(--markdown-link-missing, #db6d28)' },
    '&dark .cm-hashtag': {
      backgroundColor: 'var(--markdown-tag-bg, #121d2f)',
      color: 'var(--markdown-tag-fg, #4493f8)',
    },
    '&dark .cm-codeblock-line': { backgroundColor: 'var(--markdown-code-bg, #161b22)' },
    '&dark .cm-hr-widget hr': { borderTopColor: 'var(--markdown-hr, #30363d)' },
    '&dark .cm-h6': { color: 'var(--markdown-muted, #8b949e)' },
    '&dark .cm-table-add': {
      backgroundColor: 'var(--markdown-chrome-hover-bg, #30363d)',
      color: 'var(--markdown-chrome-fg, #8b949e)',
    },
    '&dark .cm-table-add:hover': { backgroundColor: 'var(--markdown-chrome-border, #3d444d)' },
    '&dark .cm-table-widget .cm-table-cell-selected': {
      backgroundColor: 'color-mix(in srgb, var(--markdown-link, #4493f8) 24%, transparent)',
    },
    '&dark .cm-task-checked': { color: 'var(--markdown-muted, #8b949e)' },
    '&dark .cm-transclusion-pill': {
      backgroundColor: 'var(--markdown-surface, #0d1117)',
      borderColor: 'var(--markdown-blockquote-border, #30363d)',
      color: 'var(--markdown-link, #4493f8)',
    },
    '&dark .cm-transclusion-embed': {
      borderLeftColor: 'var(--markdown-blockquote-border, #30363d)',
    },
    '&dark .cm-transclusion-header': { color: 'var(--markdown-muted, #8b949e)' },
    '&dark .cm-transclusion-kind': { borderColor: 'var(--markdown-blockquote-border, #30363d)' },
    '&dark .cm-callout-line': { '--cm-callout-accent': 'var(--markdown-callout-note, #4493f8)' },
    '&dark .cm-tooltip.cm-tooltip-autocomplete': {
      backgroundColor: 'var(--markdown-chrome-bg, #21262d)',
      borderColor: 'var(--markdown-chrome-border, #3d444d)',
    },
    '&dark .cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'var(--markdown-chrome-hover-bg, #30363d)',
    },
    '&dark .cm-tooltip.cm-tooltip-autocomplete .cm-completionDetail': {
      color: 'var(--markdown-chrome-fg, #8b949e)',
    },
    '&dark .cm-tooltip.cm-tooltip-autocomplete .cm-completionSection': {
      color: 'var(--markdown-chrome-fg, #8b949e)',
      borderTopColor: 'var(--markdown-chrome-border, #3d444d)',
    },
    '&dark .markdown-slash-kbd': {
      color: 'var(--markdown-chrome-fg, #8b949e)',
      borderColor: 'var(--markdown-chrome-border, #3d444d)',
    },
  }),
]
