# @osdlc/markdown-render-vue

## [Unreleased]

## [0.8.2] - 2026-12-23

### Changed

- 2818a10: Embeds:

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
- Updated dependencies:
  - @osdlc/markdown-render@0.8.6

### Security

- a036f0a: with the sanitizer off (`sanitize: false`), its schema widened to allow such markup, or a tree a host built itself, seven ways to get script past the walker's own checks are closed. Notes rendered with the default sanitizer were not affected.

  - An attribute name that starts with `^` or `.` is refused. Vue strips the mark, so `^onclick` and `^href` arrived as `onclick` and `href` unchecked.
  - `protocol` is refused. Vue set it as a property, which turned a `mailto:` link into a `javascript:` one.
  - A property named `__proto__`, in any case, is refused. It gave the element inherited props that nothing checked. Only a tree a host builds, from stored JSON for example, can hold one.
  - A tag name with a space, a slash or `>` in it is refused. Vue's server renderer wrote it out as markup. Only a tree a host builds can hold one.
  - A prefixed element name, such as `svg:script`, is checked by the part after the prefix.
  - SVG animation of an `href` or an `on*` attribute is refused.
  - `<base>` is refused, since it moves where the page's own relative scripts load from. So is `<webview>`.

  A URL held as an object, such as a `URL`, is now checked too.

## 0.8.1

### Patch Changes

- 48bad7e: Export `NoteSourceKey` and `EmbedAncestorsKey` again, for a host that provides the note source app-wide or injects the embed chain outside `setup`. A PDF embed's `href` takes the asset URL check again, so a host that serves attachments as `blob:` URLs gets a working PDF link; every other link, note-authored ones included, still refuses `blob:`.

## 0.8.0

### Minor Changes

- 258384e: First release. Vue 3 components for `@osdlc/markdown-render`: `MarkdownRender`, which walks the renderer's hast into VNodes (never `v-html`), the built-in components for wikilinks, tags, embeds, callouts, tasks, math, mermaid, code blocks and tables, and the `NoteSource` context. It was the `./vue` entry of `@osdlc/markdown-render`, which no longer ships it. `vue` `^3.5` is the only peer: `katex` and `mermaid` are optional peers of `@osdlc/markdown-render`, which loads them, and this package never imports them. `package.json` was set to 0.7.0 by hand so the package starts at 0.8.0, the same line as `@osdlc/markdown-render`.
  
  Hardening: the walker also refuses `script`, `iframe`, `object` and `embed` elements, `srcdoc`, and `href`, `src`, `action` and `formaction` values with a script scheme, so a tree that skipped the sanitizer (`sanitize: false`) cannot run code. "Copy table as CSV" clamps `colspan` to 1000 and `rowspan` to 65534 and keeps columns aligned when a row is shorter than a rowspan above it. A foldable callout's toggle is now a button beside the title, so a link in the title no longer folds the callout. A Mermaid redraw after a failure keeps the source fallback until it succeeds. Two headings with the same id no longer share a fold key.

### Patch Changes

- Updated dependencies [258384e]
  - @osdlc/markdown-render@0.8.0
