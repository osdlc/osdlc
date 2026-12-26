/** Which block rules {@link classifyLines} follows. */
export type BlockRules = 'commonmark' | 'skill-export'

/**
 * What a line is, by the leaf block it belongs to. Container markers (`>`,
 * list markers) are not a kind: they are in {@link LineInfo.containers}.
 *
 * - `blank`: nothing after the container markers, or only spaces and tabs,
 *   outside fenced code, an indented code block's inner lines and an HTML
 *   block that runs to a closing string. A list item's marker line with
 *   nothing after the marker is `blank` too.
 * - `paragraph`: a line of paragraph text, lazy continuation lines included.
 * - `atx-heading`: a `#` heading.
 * - `setext-heading`: a text line of a heading underlined on a later line.
 * - `setext-underline`: the `===` or `---` line under it.
 * - `thematic-break`: `***`, `---` or `___`.
 * - `code-fence`: a fence's opening or closing marker line.
 * - `fenced-code`: a line inside fenced code.
 * - `indented-code`: a line of indented code, blank lines inside it included.
 * - `html`: a line of an HTML block.
 * - `table-header`, `table-delimiter`, `table-row`: a GFM table's lines.
 * - `frontmatter`: a line of the frontmatter block, its `---` lines included.
 * - `link-reference-definition`: a line of a link reference definition.
 */
export type LineKind =
  | 'blank'
  | 'paragraph'
  | 'atx-heading'
  | 'setext-heading'
  | 'setext-underline'
  | 'thematic-break'
  | 'code-fence'
  | 'fenced-code'
  | 'indented-code'
  | 'html'
  | 'table-header'
  | 'table-delimiter'
  | 'table-row'
  | 'frontmatter'
  | 'link-reference-definition'

/** Every {@link LineKind}, in the order the type lists them. */
export const LINE_KINDS: readonly LineKind[] = [
  'blank',
  'paragraph',
  'atx-heading',
  'setext-heading',
  'setext-underline',
  'thematic-break',
  'code-fence',
  'fenced-code',
  'indented-code',
  'html',
  'table-header',
  'table-delimiter',
  'table-row',
  'frontmatter',
  'link-reference-definition',
]

/** A block quote around a line. */
export interface BlockQuote {
  readonly kind: 'block-quote'
  /** The index of the line the block quote starts on. */
  readonly line: number
}

/** A list item around a line. */
export interface ListItem {
  readonly kind: 'list-item'
  /** The index of the line the item starts on, the line of its marker. */
  readonly line: number
  /** The bullet (`-`, `+`, `*`) or, for an ordered item, its delimiter (`.`, `)`). */
  readonly marker: '-' | '+' | '*' | '.' | ')'
  /** An ordered item's number, or `null` for a bullet item. */
  readonly start: number | null
  /**
   * The column the item's content starts at, counted from the start of the
   * line with a tab moving to the next multiple of four. A later line belongs
   * to the item when it is indented this far.
   */
  readonly contentColumn: number
}

/** A container block: a block quote or a list item. */
export type Container = BlockQuote | ListItem

/** What {@link classifyLines} says about one line. */
export interface LineInfo {
  readonly kind: LineKind
  /**
   * The block quotes and list items the line is in, outermost first. Lines
   * of one container share its object, so `===` tells whether two lines are
   * in the same one.
   */
  readonly containers: readonly Container[]
  /**
   * Where the line's text starts, past the markers of its containers and the
   * spaces they take, as an offset into the line. Every character before it
   * is ASCII, so it is the same count in UTF-16 units, UTF-8 bytes and
   * characters. When a container takes part of a tab, it points at the tab.
   */
  readonly contentStart: number
  /**
   * Whether the line is a lazy continuation line: paragraph text that leaves
   * out the markers of some of its containers, such as `b` in `> a\nb`.
   */
  readonly lazy: boolean
}

/** Options for {@link classifyLines}. */
export interface ClassifyOptions {
  /**
   * `'commonmark'` (the default) is CommonMark's block phase.
   * `'skill-export'` reads one line at a time with no containers, as the
   * renderers `markdown-link`'s `'skill-export'` rules match do: a line is a
   * fence marker, fenced code, blank or paragraph text.
   */
  readonly rules?: BlockRules
  /** Read GFM tables. Default `true`. */
  readonly tables?: boolean
  /**
   * Read a frontmatter block: a first line of `---` and every line up to the
   * next `---` line, trailing spaces and tabs allowed on both. With no closing
   * line there is no frontmatter. Default `true`.
   */
  readonly frontmatter?: boolean
}
