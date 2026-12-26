---
title: The per-line block map
description: Every line kind, containers and offsets, the two rule sets, tables and frontmatter, and where markdown-blocks sides with one CommonMark implementation over another.
---

`classifyLines` reads a markdown source once and says, for each line, what
block it belongs to and what is around it. This page lists every kind, says
how containers and offsets work, and covers the options.

## Line kinds

A line's kind is the leaf block it belongs to. Block quote and list item
markers are not a kind: they are the line's containers.

| Kind | Lines |
| --- | --- |
| `blank` | Nothing after the container markers, or only spaces and tabs. A list item's marker line with nothing after the marker is `blank` too. Blank lines inside fenced code, between indented code lines and in an HTML block of kinds 1 to 5 take that block's kind instead. |
| `paragraph` | Paragraph text, lazy continuation lines included. |
| `atx-heading` | A `#` to `######` heading. |
| `setext-heading` | The text lines of a heading underlined on the line after them. |
| `setext-underline` | The `===` or `---` line under them. |
| `thematic-break` | `***`, `---` or `___`, with spaces between if any. |
| `code-fence` | The opening and the closing line of fenced code. |
| `fenced-code` | The lines between them, or to the end of the container when the fence is never closed. |
| `indented-code` | Indented code. Blank lines between its lines are part of it; blank lines after it are `blank`. |
| `html` | A line of an HTML block, of any of CommonMark's seven kinds. |
| `table-header`, `table-delimiter`, `table-row` | A GFM table's header row, delimiter row and body rows. |
| `frontmatter` | The frontmatter block, its `---` lines included. |
| `link-reference-definition` | The lines of a `[label]: destination "title"` definition. |

The kinds of some lines are known only later: a setext underline turns the
paragraph lines above it into heading text, a delimiter row turns the line
above it into a table header, and a paragraph's leading definitions are found
when it ends. `classifyLines` returns once the whole source is read, so every
line has its final kind.

## Containers

`containers` lists the block quotes and list items around a line, outermost
first.

```ts
import { classifyLines } from '@osdlc/markdown-blocks'

const [first] = classifyLines('> 1. a')
first.containers
// [
//   { kind: 'block-quote', line: 0 },
//   { kind: 'list-item', line: 0, marker: '.', start: 1, contentColumn: 5 },
// ]
```

- `line` is the index of the line the container starts on, so two items of
  one list have different `line`s. Lines of one container share its object:
  `a.containers[0] === b.containers[0]` tells whether two lines are in the
  same one.
- A list item's `marker` is its bullet (`-`, `+`, `*`) or, when ordered, its
  delimiter (`.`, `)`), and `start` is its number or `null`.
- `contentColumn` is the column its content starts at, counting a tab to the
  next multiple of four. A later line belongs to the item when it is indented
  that far, or when it is a lazy continuation line or blank.
- A lazy continuation line (`lazy: true`) keeps the containers of the
  paragraph it continues, though it leaves out some of their markers:
  in `> a\nb`, `b` is in the block quote.
- A blank line is in the list items it continues. It is in a block quote only
  when it has the quote's `>`: a line with nothing on it ends a block quote.

## Offsets

`contentStart` is where a line's text starts past its container markers and
the spaces they take: 2 for `> a`, 4 for `> - a`. Every character before it is
ASCII, so the number is the same in UTF-16 units, UTF-8 bytes and characters.
When a container takes part of a tab, as `>` does in `>\tcode`, it points at
the tab. It does not skip a leaf's own indentation: in a list item,
`contentStart` of an indented code line is where the item's content starts,
four columns before the code.

`lines` gives each line's `start` and `end` in the source, as UTF-16 indices,
without the line ending. Lines end at `\n`, `\r\n` or `\r`. A line ending at
the end of the source starts no further line, so `'a\n'` is one line and `''`
none. A byte order mark at the start is not part of the first line.

## Options

```ts
classifyLines(source, { rules: 'commonmark', tables: true, frontmatter: true })
```

### `tables`

On by default. A table starts where a paragraph line is followed by a
delimiter row with as many cells, as GFM has it. The rules follow cmark-gfm,
which GitHub uses:

- The paragraph's last line is the header; the lines before it stay a
  paragraph.
- A pipe right after a backslash is text. A closing pipe adds no cell, and a
  lone `|` has none.
- Every line after the delimiter row is a row, with or without pipes, until a
  blank line, a line with no cells or another block's start. An indented line
  there is indented code.
- A paragraph whose delimiter row did not match is never tried again, so in
  `a\n-|-\nb\n|-|` nothing is a table.

With `tables: false` those lines are paragraph text, as in CommonMark.

### `frontmatter`

On by default. A first line of `---` opens a frontmatter block, and the next
`---` line closes it; trailing spaces and tabs are allowed on both. A block
that never closes is not frontmatter, and its lines are read as markdown. With
`frontmatter: false` the first line is markdown, which CommonMark reads as a
thematic break.

### `rules`

`'commonmark'`, the default, is CommonMark 0.31.2's block phase.

`'skill-export'` matches the looser renderers that `@osdlc/markdown-link`'s
`'skill-export'` code rules match. It reads one line at a time and knows no
containers:

- A fence opens on up to three spaces and a run of three or more backticks
  or tildes, with or without a backtick in its info string.
- Any run of the same character, at least as long, closes it, whatever
  follows the run.
- Every other line is `blank` or `paragraph`, and `containers` is empty.

Frontmatter is read first under both, when it is on. `tables` has no effect
under `'skill-export'`.

## The line generator

```ts
import { lines } from '@osdlc/markdown-blocks'

for (const line of lines(note, { skip: ['frontmatter', 'code-fence', 'fenced-code', 'html'] })) {
  // line.index, line.text, line.start, line.end, line.info
}
```

`lines` takes the options of `classifyLines` and `skip`, the kinds to leave
out. It classifies the whole source before it yields the first line, since a
line's kind can depend on the lines after it.

## Where CommonMark implementations differ

The package's tests check `'commonmark'` against micromark on every example
of the CommonMark spec. During development it was also compared, once, with
commonmark.js on generated documents, with cmark-gfm on generated tables, and
with cmark on the cases where those parsers disagree. The package's
[D-01](../planning/decisions/D-01-own-block-phase.md) records how and the
numbers. Where those parsers differ, it does this:

- **An HTML tag after a lazy paragraph.** A line such as `<x-y>`, which could
  start an HTML block of kind 7, after `> a` is a lazy continuation line of
  the quoted paragraph, as the spec's definition of laziness and commonmark.js
  have it, since kind 7 cannot interrupt a paragraph. cmark and micromark start
  an HTML block.
- **`<pre/>` and `</pre>`.** The spec leaves open tags named `pre`, `script`,
  `style` and `textarea` out of HTML kind 7. cmark, commonmark.js and micromark
  all start a kind 7 block on `<pre/>` anyway, and so does this.
- **Empty items after an interruption.** In `a\n* +`, the item `*` holds an
  empty item `+`, as cmark and commonmark.js read it; micromark reads `+` as
  text.

## What it does not do

It parses no inlines: code spans, emphasis and links inside a line are not
its business, though it reads link reference definitions, which decide
whether a paragraph's first lines are text. It does not keep a line's
content, and it builds no tree.
