# @osdlc/markdown-blocks

One per-line block map for markdown. For every line it says what block the
line belongs to (paragraph, heading, fenced code, HTML, table row, and so on),
which block quotes and list items are around it, and where its text starts
past their markers. It is CommonMark's block phase, with GFM tables and a
frontmatter block, and no inline parsing. A filtered line generator sits on
top. No dependencies.

## Why

Tools that read markdown line by line (link scanners, linters, contract
checkers, renderers that slice a note) each need to know which lines are code,
HTML or frontmatter, and each tends to grow its own rules for it. Those rules
drift, and a regex per line cannot be right: a setext underline or a table's
delimiter row is known only from the line after, lazy continuation lines
depend on what came before, and `* * *` is a thematic break, not a list item.
This library is one answer for all of them. Its tests check it on the
CommonMark spec's examples, against micromark, and against the Rust twin, and
it was compared once with commonmark.js and cmark-gfm while it was written
([D-01](./docs/planning/decisions/D-01-own-block-phase.md)).

## Install

```sh
npm install @osdlc/markdown-blocks
```

ESM only, for Node 22 or later and browsers.

## Quick start

```ts
import { classifyLines, lines } from '@osdlc/markdown-blocks'

const note = '> # Title\n> text\nmore\n\n```\n# not a heading\n```\n'

classifyLines(note).map((line) => line.kind)
// ['atx-heading', 'paragraph', 'paragraph', 'blank', 'code-fence', 'fenced-code', 'code-fence']
// The third line is a lazy continuation line: `lazy` is true, and it is
// still in the block quote.

for (const line of lines(note, { skip: ['code-fence', 'fenced-code'] })) {
  console.log(line.index, line.text)
}
// 0 '> # Title'
// 1 '> text'
// 2 'more'
// 3 ''
```

## API

- `classifyLines(source, options?)` returns one `LineInfo` per line:
  - `kind`: a `LineKind`, such as `'paragraph'`, `'fenced-code'` or
    `'table-row'`. `LINE_KINDS` lists all fifteen.
  - `containers`: the block quotes and list items around the line, outermost
    first, each with the line it starts on. A list item also has its marker,
    its number when ordered, and the column its content starts at. Lines of
    one container share its object.
  - `contentStart`: where the line's text starts past its container markers,
    an offset into the line.
  - `lazy`: whether the line is a lazy continuation line.
- `lines(source, options?)` yields each line's `index`, `text`, `start`, `end`
  and `info`, leaving out the kinds in `options.skip`.
- Options: `rules` (`'commonmark'`, the default, or `'skill-export'`),
  `tables` (default `true`) and `frontmatter` (default `true`).

Lines end at `\n`, `\r\n` or `\r`; a leading byte order mark is not part of the
first line.

The [guide](./docs/guide/markdown-blocks.md) lists every kind, how containers
and offsets work, the two rule sets, and where this library sides with one
CommonMark implementation over another.

## Twin

The Rust crate [`markdown-blocks`](../../rust/markdown-blocks/README.md) is
this library's twin. Both run the conformance suite in
[`packages/conformance/markdown-blocks`](../../conformance/markdown-blocks/README.md),
whose expected values this package writes.

## Stability

The library is pre-1.0: a minor release may break the API, and its changelog
says how.

The experimental exports of `@osdlc/markdown-blocks`:

None.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
