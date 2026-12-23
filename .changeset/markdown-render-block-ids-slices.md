---
"@osdlc/markdown-render": patch
---

Fixes in block ids, note slicing and a few edge cases, and corrections to the README and TSDoc. Some notes render and embed differently: the first three items say how.

- The first `^id` in the document owns the id, as documented. A standalone marker further down used to take it from an inline one.
- A block holds one id, and any other marker for it stays text. A standalone marker after a block that has an id (`para ^abc`, blank line, `^def`) used to vanish without giving an anchor, and of two standalone markers after one block the last won; now the first does. Of two marker lines that end a quote, only the last is an id; the first used to anchor the paragraph inside.
- A marker with nothing to own keeps its text in more places: a heading that is only the marker, a marker after raw HTML at the end of a quote, and one after a paragraph that is itself only a marker.
- `sliceByBlockId` (and so `sliceEmbed`) follows the same rules: it returns `null` for a marker the page leaves as text, skips markers in indented code and raw HTML outside a container, and takes in a quote's lazy lines. It also finds a marker right above a nested list item indented by a tab or four spaces (`- parent ^x`, then a tab and `- child`), and one right above a table, which used to give `null`.
- `sliceByHeading` and `sourceHeadings`: a setext title no longer takes in the indented code or HTML comment right above it, `---` right under a table is not a heading, a `---` at the margin under a later paragraph of a list item is not one either, a title right under an empty `>` line is found, so is a heading right under a list item that ends in raw HTML, and a byte order mark no longer hides a heading on the first line.
- A wikilink whose alias carries markup (`[[Note|the *key* idea]]`) links in a note that starts with a byte order mark, and beside a `%%comment%%` in the same text.
- Callout titles and block ids read lone CR line endings, and a callout title no longer keeps the CR of a CRLF.
- `extractOutline` trims the entry text, so `# Title %%hidden%%` gives `Title`.
- `remarkWikilinks`: behind `remarkEscapes`, `buildNode` gets `target`, `rawTarget`, `heading` and `blockId` without the escape sentinels.
