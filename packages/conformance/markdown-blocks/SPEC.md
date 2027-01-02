# markdown-blocks: what the family follows

`classifyLines` with `rules: 'commonmark'` follows the block phase of the
[CommonMark spec](https://spec.commonmark.org/0.31.2/), version 0.31.2. It
builds no tree and parses no inlines, but reads link reference definitions,
which decide whether a paragraph's first lines are text. Two extensions are on
by default and can be turned off:

- **GFM tables**, as cmark-gfm reads them, since GitHub renders with it:
  the header is a paragraph's last line, cells are counted as cmark-gfm's row
  scanner counts them, a paragraph whose delimiter row did not match is never
  tried again, and a row needs at least one cell.
- **A frontmatter block**: a first line of `---` up to the next `---` line,
  trailing spaces and tabs allowed. With no closing line there is none.

`rules: 'skill-export'` follows no specification. It matches the fence rules
of `markdown-link`'s `SkillExport` code rules, and the package's guide states
them.

## Which source decides

1. The spec's text.
2. Where the text leaves a case open, commonmark.js, the spec author's
   reference implementation, and the parser this family's algorithm follows.
3. For tables, cmark-gfm.

## Departures

Where the spec's text and every implementation disagree, the family follows
the implementations:

- **HTML kind 7 tag names.** The spec leaves open tags named `pre`, `script`,
  `style` and `textarea` out of kind 7. cmark, commonmark.js and micromark all
  start a kind 7 block on `<pre/>`, and so does this family. (`<pre` with a
  space, a tab, `>` or the end of the line after it is kind 1 either way.)

Where cmark-gfm, which decides tables, departs from CommonMark, the family
follows CommonMark:

- **Definitions above a table header.** In `[a]: /u\n| a |\n|-|`, the first
  line is a link reference definition. cmark-gfm leaves the paragraph it
  splits off the header unresolved and renders `[a]: /u` as text, which looks
  like a bug in it: the same line before any other block is a definition.
- **A vertical tab or form feed in a delimiter row.** In `| a | b |\n|-|\v-|`
  there is no table: the family takes only spaces and tabs as whitespace in a
  row, as CommonMark 0.31.2's block rules use only spaces and tabs. cmark-gfm also takes `\v` and
  `\f`, and reads a table.

## Where implementations differ

These are not departures: the family follows the spec's text, and
commonmark.js with it except where a bullet says otherwise, and other
implementations differ.

- **A tab after a definition.** `[c]: /u\t` is a link reference definition:
  the spec allows optional spaces or tabs after the destination. cmark-gfm and
  micromark agree; commonmark.js 0.31.2 reads a paragraph.
- **A kind 7 HTML line after a lazy paragraph.** `<x-y>` after `> a` is a lazy
  continuation line, since kind 7 cannot interrupt a paragraph and so the line
  is paragraph continuation text. cmark and micromark start an HTML block.
- **An empty item after an interruption.** In `a\n* +`, `*` interrupts the
  paragraph because its content is not empty, and holds an empty item `+`.
  micromark reads `+` as text; cmark and commonmark.js agree with the family.
- **A list item of definitions only.** In `- [a]: /u\n\n\n  x`, `x` is in the
  item. The item does not start with a blank line, so the rule that an item
  can start with at most one does not apply. commonmark.js and micromark agree;
  cmark ends the item at the second blank line.
- **A definition, then `---`.** In `[a]: /u\n---`, the second line is a
  thematic break, as commonmark.js has it: once the definition is taken there
  is no paragraph text left to underline. cmark renders `---` as a paragraph.
- **An empty item, a line of spaces, then text.** In `-\n  \n  foo`, the item
  ends at the second line, as the spec says and commonmark.js has it, and
  `foo` is a paragraph. cmark keeps `foo` in the item.
- **A blank line in a fence that ends with its list item.** In
  `+ ```\n\nx`, the blank line is fenced code, as cmark and
  commonmark.js have it; micromark's tree ends the code before it.
