/**
 * The code surface's appearance, taken entirely from `--ds-*` CSS variables,
 * the names of `@osdlc/ui`'s design tokens.
 *
 * There is no palette here: every colour is a `var(--ds-…, <fallback>)`, and a
 * host themes by setting variables on an ancestor, not by overriding these
 * selectors. The tokens carry both colour modes, so there is no dark block:
 * light and dark are one rule set reading two sets of values.
 *
 * Every fallback is `currentColor`, `transparent`, or a `color-mix()` of one
 * of those, because a literal colour is one the host's theme cannot reach.
 * tests/tokens.test.ts checks it. A host that sets no tokens gets a monochrome
 * editor.
 *
 * Syntax colours are the text-safe inks of `--ds-viz-cat-1…8`, the eight
 * categorical steps, which exist to tell unrelated things apart.
 */
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Prec, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags } from '@lezer/highlight'

/** The monospace stack, taken from the token layer with a system fallback. */
const MONO = 'var(--ds-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)'

/** Ink, in the four weights the token layer names. */
const INK = 'var(--ds-text-primary, currentColor)'
const INK_SECONDARY = 'var(--ds-text-secondary, currentColor)'
const INK_MUTED = 'var(--ds-text-muted, currentColor)'
const INK_DIM = 'var(--ds-text-dim, currentColor)'

/**
 * A categorical step as text. The steps are too light to read on their own
 * grounds, so `@osdlc/ui` has a text-safe `-ink` twin of each.
 */
const syntax = (token: string): string => `var(${token}-ink, currentColor)`

/**
 * A wash over whatever the surface is painted with.
 *
 * `color-mix` against `transparent` rather than against a background token:
 * the editor may be mounted over a panel, a stage or a chip, and mixing
 * against `transparent` keeps the wash readable on all three without the
 * surface having to be named. `SELECTION` and `ACTIVE_LINE` mix the current
 * ink; `MATCH_WASH` mixes the accent token instead, so a match reads as a
 * distinct colour rather than a shade of the text.
 *
 * A line wash MUST stay translucent: drawSelection paints the selection in a
 * layer behind the lines, so an opaque one (`--ds-bg-hover` is) hides the
 * selection on the cursor's own line.
 *
 * The active line is washed only while the editor has focus. The wash lowers
 * the contrast of token ink under the 4.5:1 axe wants in the light theme, and
 * an editor at rest, which axe reads, has no cursor line to mark.
 */
const SELECTION = 'var(--ds-accent-wash, color-mix(in srgb, currentColor 18%, transparent))'
const ACTIVE_LINE = 'color-mix(in srgb, var(--ds-text-primary, currentColor) 6%, transparent)'
const MATCH_WASH = 'color-mix(in srgb, var(--ds-accent, currentColor) 22%, transparent)'

/**
 * The chrome: everything that is not a syntax token.
 *
 * `Prec.low`, between the two tiers that matter. A host's own
 * `EditorView.theme` sits at the default precedence above it, so the host
 * overrides these rules without `!important` and without a fork. Every
 * `EditorView.baseTheme` sits at `Prec.lowest` below it, and that includes the
 * ones `foldGutter()`, `highlightSelectionMatches()` and `bracketMatching()`
 * ship with literal colours at these same selectors. A base theme here would
 * tie with those, and extension order would pick the winner.
 */
const chrome: Extension = Prec.low(
  EditorView.theme({
    '&': {
      color: INK,
      backgroundColor: 'transparent',
      fontFamily: MONO,
    },
    '.cm-scroller': {
      fontFamily: MONO,
      lineHeight: '1.55',
    },
    '.cm-content': {
      caretColor: INK,
      padding: '8px 0',
    },
    // Both halves of the caret rule are required: CodeMirror draws its own
    // cursor (`.cm-cursor`) and the browser draws the native one until it does.
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: INK,
    },
    // Unfocused and focused selection are separate selectors in CodeMirror's own
    // base theme, and a rule for only one of them leaves the other on the
    // library's built-in colour. The focused one must repeat the library's full
    // `> .cm-scroller > .cm-selectionLayer` chain: CodeMirror's rule
    // (`#d7d4f0`) is that specific, and a shorter selector loses to it.
    '.cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: SELECTION,
    },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused .cm-content ::selection':
      {
        backgroundColor: SELECTION,
      },
    '&.cm-focused': {
      outline: 'none',
    },
    // The focus ring, drawn inside: the frame's `overflow: hidden` clips the browser's outline.
    // Read-only content takes focus via tabindex (codeReadOnlyExtension). An editable surface with
    // `maxHeight` has its scroller as the tab stop (CodeSurface.applyScrollerAttributes); editable
    // content shows the caret, not the ring.
    '.cm-content[aria-readonly="true"]:focus-visible, .cm-scroller[tabindex="0"]:focus-visible': {
      outline: '2px solid var(--ds-focus-ring-color, currentColor)',
      outlineOffset: '-2px',
    },
    '.cm-activeLine': {
      backgroundColor: 'transparent',
    },
    '&.cm-focused .cm-activeLine': {
      backgroundColor: ACTIVE_LINE,
    },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      color: INK_DIM,
      border: 'none',
      borderRight: '1px solid var(--ds-border-subtle, transparent)',
      fontFamily: MONO,
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'transparent',
      color: INK_SECONDARY,
    },
    '&.cm-focused .cm-activeLineGutter': {
      backgroundColor: ACTIVE_LINE,
    },
    '.cm-foldPlaceholder': {
      backgroundColor: 'var(--ds-bg-chip, transparent)',
      border: '1px solid var(--ds-border, transparent)',
      borderRadius: 'var(--ds-radius-xs, 3px)',
      color: INK_MUTED,
      padding: '0 4px',
    },
    // The marker of a hidden character (`hiddenCharacters.ts`). The outline tells it from a
    // bullet in the text itself.
    '.cm-specialChar': {
      color: 'var(--ds-status-error-ink, var(--ds-status-error, currentColor))',
      outline: '1px solid currentColor',
      outlineOffset: '-1px',
      borderRadius: 'var(--ds-radius-xs, 3px)',
    },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: MATCH_WASH,
      outline: 'none',
    },
    '.cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket': {
      backgroundColor: 'color-mix(in srgb, var(--ds-status-error, currentColor) 22%, transparent)',
      color: 'var(--ds-status-error-ink, var(--ds-status-error, currentColor))',
    },
    '.cm-selectionMatch': {
      backgroundColor: MATCH_WASH,
    },
    '.cm-searchMatch': {
      backgroundColor: MATCH_WASH,
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'var(--ds-accent-wash, color-mix(in srgb, currentColor 30%, transparent))',
    },
    '.cm-panels': {
      backgroundColor: 'var(--ds-bg-elevated, transparent)',
      color: INK,
    },
    '.cm-panels.cm-panels-top': {
      borderBottom: '1px solid var(--ds-border, transparent)',
    },
    '.cm-panels.cm-panels-bottom': {
      borderTop: '1px solid var(--ds-border, transparent)',
    },
    // The search and go-to-line panels' fields and buttons. CodeMirror's own are light whatever the
    // host's theme is, under the panel's ink.
    '.cm-textfield': {
      backgroundColor: 'transparent',
      border: '1px solid var(--ds-border, currentColor)',
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: 'var(--ds-bg-chip, transparent)',
      border: '1px solid var(--ds-border, currentColor)',
      '&:active': {
        backgroundImage: 'none',
        backgroundColor: MATCH_WASH,
      },
    },
    '.cm-tooltip': {
      backgroundColor: 'var(--ds-bg-elevated, transparent)',
      border: '1px solid var(--ds-border, transparent)',
      borderRadius: 'var(--ds-radius-sm, 4px)',
      color: INK,
    },
  }),
)

/**
 * Syntax colours, one categorical step per role.
 *
 * Roles are grouped so that things a reader tells apart at a glance get
 * different hues and things they read as one kind share one: every literal is
 * one step, every declared name another. Eight steps cover the whole set with
 * none reused for two roles that can sit on the same line.
 *
 * @experimental
 */
export const codeHighlightStyle: HighlightStyle = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: INK_DIM, fontStyle: 'italic' },
  {
    tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword],
    color: syntax('--ds-viz-cat-2'),
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    color: syntax('--ds-viz-cat-5'),
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom],
    color: syntax('--ds-viz-cat-4'),
  },
  { tag: [tags.propertyName, tags.attributeName], color: syntax('--ds-viz-cat-1') },
  {
    tag: [tags.typeName, tags.className, tags.namespace],
    color: syntax('--ds-viz-cat-3'),
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName],
    color: syntax('--ds-viz-cat-7'),
  },
  {
    tag: [tags.definition(tags.variableName), tags.definition(tags.propertyName)],
    color: syntax('--ds-viz-cat-8'),
  },
  {
    tag: [tags.meta, tags.processingInstruction, tags.annotation],
    color: syntax('--ds-viz-cat-6'),
  },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: INK_SECONDARY },
  { tag: [tags.variableName, tags.tagName], color: INK },
  {
    tag: [tags.link, tags.url],
    color: 'var(--ds-accent, currentColor)',
    textDecoration: 'underline',
  },
  { tag: tags.heading, color: syntax('--ds-viz-cat-2'), fontWeight: '600' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.invalid, color: 'var(--ds-status-error-ink, var(--ds-status-error, currentColor))' },
])

/**
 * The whole appearance: chrome plus syntax. `CodeSurface` mounts it, and a host with an
 * `EditorView` of its own can mount it to match, anywhere in its extension list.
 *
 * @experimental
 */
export const codeSurfaceTheme: Extension = [chrome, syntaxHighlighting(codeHighlightStyle)]
