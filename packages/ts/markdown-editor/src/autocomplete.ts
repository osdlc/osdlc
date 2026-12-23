/**
 * Async completion sources backed by the injected {@link EditorIndexProvider}:
 * `[[` triggers note completion (titles and aliases; completing an alias
 * inserts the `target|alias` form), `[[#` / `[[Note#` trigger heading
 * completion (current note via {@link extractOutline}, other notes via
 * `provider.searchHeadings`), `#` where the tag dialect lets a tag open
 * triggers tag completion.
 * None fires inside code. The trigger checks are small cursor-context matches;
 * the code-context guard reads the syntax
 * tree.
 */

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  insertCompletionText,
  pickedCompletion,
} from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import { BLOCK_ID_RE } from '@osdlc/markdown-render'
import { DEFAULT_TAG_DIALECT, type TagDialect, tagAt } from '@osdlc/markdown-tags'
import { extractOutline } from './outline.ts'
import { optionsFacet } from './state.ts'
import { inCode } from './tree.ts'
import type { MarkdownEditorOptions } from './types.ts'

/**
 * Applies a wikilink completion that ends in `]]`, swallowing an existing `]]`
 * right after the cursor so completing inside `[[Al]]` reuses its brackets
 * instead of adding a second pair. This happens at apply time, not by
 * widening the result's `to`: CodeMirror filters options against the text in
 * `[from, to]`, so a range reaching over `]]` would filter on `Al]]` and
 * match nothing.
 */
function applyWikilink(text: string): NonNullable<Completion['apply']> {
  return (view, completion, from, to) => {
    const end = view.state.sliceDoc(to, to + 2) === ']]' ? to + 2 : to
    view.dispatch({
      ...insertCompletionText(view.state, text, from, end),
      annotations: pickedCompletion.of(completion),
    })
  }
}

/**
 * A heading's text as a link fragment. `[`, `]` and `|` cannot appear in a
 * wikilink target, so a heading holding one is linked by the words a reader
 * sees: links give their label, escapes and formatting marks go, and what is
 * left of those characters becomes a space. `@osdlc/markdown-render` compares a
 * fragment with its heading the same way. Empty when no words are left.
 */
function headingFragment(heading: string): string {
  if (!/[[\]|]/.test(heading)) return heading
  return (
    heading
      .replace(BLOCK_ID_RE, '')
      .replace(/\\([\p{P}\p{S}])/gu, '$1')
      .replace(
        /\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g,
        (_, target: string, alias?: string) => alias ?? target,
      )
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*`~]/g, '')
      // An underscore inside a word (`snake_case`) is no formatting mark.
      .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
      // A `^` would read as a block id.
      .replace(/[[\]|\\^]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/**
 * `[[#hq` / `[[Note#hq` heading completion. Applying inserts the full
 * `Note#Heading]]` (or `#Heading]]`) target, so `from` sits right after `[[`
 * and the results ship pre-filtered (`filter: false`).
 */
async function headingCompletions(
  context: CompletionContext,
  options: MarkdownEditorOptions,
  match: { from: number },
): Promise<CompletionResult | null> {
  const text = context.state.sliceDoc(match.from + 2, context.pos)
  const hash = text.indexOf('#')
  const note = text.slice(0, hash)
  const query = text.slice(hash + 1)

  let headings: { heading: string; depth: number }[]
  if (note === '') {
    // Current note: its headings are in the open document.
    const q = query.toLowerCase()
    headings = extractOutline(context.state)
      .filter((entry) => entry.text.toLowerCase().includes(q))
      .map((entry) => ({ heading: entry.text, depth: entry.depth }))
  } else {
    if (!options.provider.searchHeadings) return null
    const resolution = options.provider.resolveLink(note, options.notePath)
    if (resolution.kind === 'missing' || !resolution.path) return null
    headings = await options.provider.searchHeadings(resolution.path, query)
  }

  return {
    from: match.from + 2,
    options: headings.flatMap((h) => {
      const fragment = headingFragment(h.heading)
      if (fragment === '') return []
      const apply = applyWikilink(`${note}#${fragment}]]`)
      return [{ label: h.heading, detail: `H${h.depth}`, type: 'heading', apply }]
    }),
    filter: false,
  }
}

/**
 * `[[query` note completion, plus the `#` heading forms above.
 *
 * @experimental
 */
export async function wikilinkCompletionSource(
  context: CompletionContext,
): Promise<CompletionResult | null> {
  const options = context.state.facet(optionsFacet)
  if (!options) return null
  const headingMatch = context.matchBefore(/\[\[[^[\]|#]*#[^[\]|#]*$/)
  if (headingMatch) {
    if (inCode(context.state, context.pos)) return null
    return headingCompletions(context, options, headingMatch)
  }
  const match = context.matchBefore(/\[\[[^[\]|#]*$/)
  if (!match) return null
  if (inCode(context.state, context.pos)) return null

  const query = context.state.sliceDoc(match.from + 2, context.pos)
  const notes = await options.provider.searchNotes(query)
  const completions: Completion[] = []
  for (const note of notes) {
    completions.push({
      label: note.title,
      detail: note.path,
      type: 'file',
      apply: applyWikilink(`${note.title}]]`),
    })
    for (const alias of note.aliases ?? []) {
      completions.push({
        label: alias,
        detail: note.title,
        type: 'alias',
        apply: applyWikilink(`${note.title}|${alias}]]`),
      })
    }
  }
  return {
    from: match.from + 2,
    options: completions,
    // `#` excluded so typing it re-queries into the heading branch.
    validFor: /^[^[\]|#]*$/,
  }
}

/**
 * A `#` plus the tag characters typed after it, per dialect. These are the
 * character sets `@osdlc/markdown-tags` tags with, so the popup stays open
 * for exactly the text the parser will read as a tag.
 */
const TAG_RUN: Record<TagDialect, { before: RegExp; valid: RegExp }> = {
  obsidian: { before: /#[\p{Alphabetic}\p{N}_/-]*$/u, valid: /^#[\p{Alphabetic}\p{N}_/-]*$/u },
  unicode: { before: /#[\p{Alphabetic}\p{N}_/-]*$/u, valid: /^#[\p{Alphabetic}\p{N}_/-]*$/u },
  ascii: { before: /#[A-Za-z0-9_/-]*$/, valid: /^#[A-Za-z0-9_/-]*$/ },
}

/**
 * True when a `#` at `pos` may open a tag: at a line start, or where the
 * dialect's own rule accepts the character before it. The rule is read
 * through `tagAt` on a probe tag, so it cannot drift from the parser's.
 */
function tagMayOpen(context: CompletionContext, pos: number, dialect: TagDialect): boolean {
  const line = context.state.doc.lineAt(pos)
  if (pos === line.from) return true
  const before = line.text.slice(0, pos - line.from)
  return tagAt(`${before}#a`, before.length, dialect) !== null
}

/**
 * `#query` tag completion, only where a tag may open.
 *
 * @experimental
 */
export async function tagCompletionSource(
  context: CompletionContext,
): Promise<CompletionResult | null> {
  const options = context.state.facet(optionsFacet)
  if (!options) return null
  const dialect = options.tagDialect ?? DEFAULT_TAG_DIALECT
  const run = TAG_RUN[dialect]
  const match = context.matchBefore(run.before)
  if (!match) return null
  if (!tagMayOpen(context, match.from, dialect)) return null
  if (inCode(context.state, context.pos)) return null

  const query = context.state.sliceDoc(match.from + 1, context.pos)
  const tags = await options.provider.searchTags(query)
  return {
    from: match.from,
    options: tags.map((tag) => ({
      label: `#${tag.tag}`,
      detail: String(tag.count),
      type: 'keyword',
      apply: `#${tag.tag}`,
    })),
    validFor: run.valid,
  }
}

/**
 * The autocompletion extension wired to the two sources above.
 *
 * @experimental
 */
export function markdownCompletion(): Extension {
  return autocompletion({
    override: [wikilinkCompletionSource, tagCompletionSource],
    icons: false,
  })
}
