---
'@osdlc/markdown-render-vue': patch
---

Embeds:

- While the next note renders, the embeds of the one still on screen stay as they are. A changed `notePath` used to reload them at once, or turn one into "Circular embed" when the reader followed it.
- `options.resolveLink` and `options.notePath` count in cycle detection, as they already did in the pipeline, so a note that embeds itself stops on the first hop under them too. `assetUrl` gets an `options.notePath` as `fromPath`.
- Without a `notePath`, an embedded note's own path is no longer run through the resolver a second time, which could name another note and report a false cycle.

Links, callouts, lists and tables:

- `link-hover` reports `null` when the hovered link is removed from the page or an edit turns it into another, so a host's preview does not stay open.
- A click on a host's own button or field, or on a `<summary>`, in a foldable callout's title no longer folds the callout, and one on a `<summary>` in a table header no longer sorts.
- Folding a list item hides its nested list when the host routes `ul` or `ol` to a component of its own. The toggle used to do nothing.
- A table header that holds only empty elements, such as `<br>`, gets the hidden `Column N` name.
- Copy and sort read a cell's whitespace as a browser draws it: a run of it is one space, and each block, such as a `<dt>` or a `<summary>`, is on its own line. A raw-HTML cell wrapped over several lines in the note copied its line breaks and indentation.
- Copy as CSV keeps the columns below a cell whose `colspan` lies over a `rowspan` from above.

Attributes, for a tree with the sanitizer off or its schema widened:

- SVG's hyphenated and namespaced names reach the page as SVG spells them, such as `stroke-width`, `stop-color` and `xlink:href`. They were lowercased without the hyphen or colon and had no effect.
- `data-a-b-c` keeps every hyphen. It became `data-abc`.
- A bare `download` no longer saves the file as "true".

`RENDER_CHROME_SELECTOR` also matches a callout's fold toggle, `.callout-fold-toggle`.

Docs corrected: a table with more than one `<tbody>` is not sortable, server rendering emits an empty wrapper, `MermaidBlock`'s `node` also gives the block id, and the package's tests need the workspace packages built first.
