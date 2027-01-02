---
id: D-01
type: decision
state: accepted
created: 2026-12-26
---

# D-01: Our own block phase, not a wrapper over a markdown parser

## Decision

Both twins implement CommonMark's block phase themselves, as commonmark.js
does it. They depend on no markdown parser. GFM tables follow cmark-gfm's
rules, and frontmatter and `skill-export` are our own. The TypeScript package
keeps micromark (through `mdast-util-from-markdown`) as a dev dependency
only. Its `tests/commonmark.test.ts` checks every CommonMark spec example
against it.

## Options weighed

The [issue comment](https://github.com/osdlc/osdlc/issues/1671#issuecomment-8102185007)
listed five options:

- micromark with markdown-rs (crates.io `markdown`);
- mdast (remark) with comrak;
- markdown-it, which has no Rust twin;
- pulldown-cmark, which has no TypeScript twin;
- our own block phase.

## What was measured

Each parser's output was turned into the same per-line map: each line's leaf
kind, and for each non-blank line its block quotes and list items, with the
line each starts on.

- Tree parsers: micromark, markdown-rs and comrak by their node positions,
  commonmark.js by its source positions.
- markdown-it by its tokens' `map`.
- pulldown-cmark by `into_offset_iter`.

Lines that are link reference definitions were left out of every comparison,
since only some parsers report them. Two maps agree on a document when every
other line matches.

Three corpora were used. The tables below count, for each pair, how many
documents the two agree on.

**The CommonMark 0.31.2 spec's block-structure examples** (297, the suite's
`commonmark` section):

| vs | ours | commonmark.js | micromark | markdown-it | markdown-rs 1.0.0 | comrak 0.53 | pulldown-cmark 0.13 |
|---|---|---|---|---|---|---|---|
| ours | – | 297 | 297 | 297 | 297 | 272 | 237 |
| micromark | 297 | 297 | – | 297 | 297 | 272 | 237 |
| markdown-rs | 297 | 297 | 297 | 297 | – | 272 | 237 |
| comrak | 272 | 272 | 272 | 272 | 272 | – | 240 |

**The #1617 differences** (5 documents, the suite's first `classify` cases):
our block phase, commonmark.js, markdown-it and markdown-rs get all 5.
micromark misses one: it does not start an ordered list at 2 after indented
code. comrak misses one: a fence inside an HTML block. pulldown-cmark's map
matches on 1.

**3,000 generated documents**, built from block markers (`>`, list markers,
fences, HTML tags, definitions, headings, breaks):

| vs | ours | commonmark.js | micromark | markdown-it | markdown-rs | comrak | pulldown-cmark |
|---|---|---|---|---|---|---|---|
| ours | – | 3000 | 2936 | 3000 | 2949 | 2795 | 2771 |
| micromark | 2936 | 2936 | – | 2936 | 2920 | 2763 | 2733 |
| markdown-rs | 2949 | 2949 | 2920 | 2949 | – | 2764 | 2732 |

markdown-rs 1.0.0 panicked on 7 of the 3,000 generated documents (5 distinct
inputs, all at `to_mdast.rs:1817`). One of them is `* ```<x-y>\n\n1. \n`.
Separately, the commonmark.js comparison over 90,000 more generated documents
found no difference from our block phase. Those documents did not combine a
list item of definitions only with two blank lines. The Fable review of the
pull request did, over about a million documents, and found that case (35 of
80,000 definition-heavy documents) and a U+0000 in a link destination. Both are
fixed, and the suite's `classify` section has a case for each.

**GFM tables against cmark-gfm** (the `cmarkgfm` 2025.10.22 binding, with
`tables` on). Documents were built from table fragments: header and delimiter
rows, pipes, escaped pipes, quotes, list markers and indentation. They were
compared on which lines are table headers, delimiter rows and body rows, read
from cmark-gfm's `data-sourcepos` on `tr` in `thead` and `tbody`. Documents
where cmark-gfm reports a position of `0:0` were left out. It reports one
whenever paragraph text comes before the header, so that shape was not
compared. The Fable review compared it by the rendered `th` and `td` text, and
found two cases there: a lazy header line with spaces before its pipe, now
fixed, and definitions above a header, a departure
[SPEC.md](../../../../../conformance/markdown-blocks/SPEC.md) states. In the two runs
(19,426 and 29,078 documents), 9 documents differed in each. In every one,
cmark-gfm reports the header one line early when paragraph text comes before
it in a list item. The rendered `th` text shows the header is the line this
package names.

**cmark**, through the same binding, was not run over generated documents. It
decided only the cases where the others disagreed. For each case
[SPEC.md](../../../../../conformance/markdown-blocks/SPEC.md) lists, it agrees
with this package, except the kind 7 line after a lazy paragraph:
- cmark agrees on empty items after an interruption.
- cmark agrees on a blank line in a fence that ends with its list item.
- cmark agrees on `<pre/>`.

The comrak and pulldown-cmark numbers measure line maps read from their
positions. Part of the gap is how they report positions, not how they parse:
cmark-gfm also reports some positions off by a line. They are not a judgment of
those parsers' HTML.

## Why

- **The twin pair that fits best does not agree with itself.** micromark and
  markdown-rs, one author's port of one design, agree on every spec example,
  but differ on 80 of 3,000 generated documents (2.7%). Of the 3,000, markdown-rs agrees with commonmark.js on 2,949
  and micromark on 2,936. The twins must agree byte for byte, so wrapping them would
  mean patching their differences in two languages. That is what
  `markdown-contract`'s `code_block_lines` already does to make comrak match
  mdast, and what the issue set out to end.
- **markdown-rs panics on valid input, and is quiet.** It has had no release
  since 1.0.0 (2025-04-23). A panic inside a dependency is not something a
  wrapper can fix.
- **A wrapper would still be most of the work.** No parser gives the per-line
  facts the package exists for: the container stack on every line,
  `contentStart`, `lazy`, which blank lines belong to a block, table header,
  delimiter and body rows, frontmatter, and the `skill-export` rules. A
  wrapper builds those from positions, and the edge cases (lazy lines, blank
  lines in containers, trailing blank lines after indented code) are where the
  positions differ.
- **Weight.** `markdown-link` has no dependencies on purpose, and its `Fences`
  and lexer are meant to sit on this package. micromark with
  `mdast-util-from-markdown` and the table and frontmatter extensions is 35 npm
  packages and 3.3 MB installed. The `markdown` crate is 219 KB packed, plus
  `unicode-id`. Our block phase is about 1,500 lines of TypeScript and 1,900 of Rust,
  and 64 KB of built JavaScript.
- **Our own is checked against the reference implementations.** It agrees with
  commonmark.js, the spec author's reference parser, on every document tried
  once the two cases the pull request's review found were fixed, except a tab
  after a definition, where it follows the spec's text and commonmark.js does
  not (SPEC.md).
  It agrees with micromark on every spec example, which the committed test
  runs. Tables were checked against cmark-gfm, and the two twins agreed on
  30,000 generated documents, tables, frontmatter, CRLF and `skill-export`
  included. Where the parsers disagree with one another, the family's
  [SPEC.md](../../../../../conformance/markdown-blocks/SPEC.md) says which one it
  follows.

## Consequences

- The package owns its correctness. The suite, the micromark test and the
  timed tests keep it right. The comparisons above were run once, while the
  package was written; their scripts are not committed, and this record holds
  their method and numbers. A new spec version means a new `spec.txt` and a
  regenerated suite.
- There are no parser upgrades to track, but no parser fixes come for free
  either.
- The micromark test is a dev dependency only. Where micromark is known to
  differ from the spec (above), the test does not reach those cases: the spec
  examples do not hit them.
