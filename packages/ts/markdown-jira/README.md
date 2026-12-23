# @osdlc/markdown-jira

Markdown to Atlassian Document Format (ADF), the JSON that Jira Cloud's REST API v3 takes as a
description or comment. This package is private. It is not published to npm.

It also builds `to-adf.mjs`, a single file that runs under plain `node` 22 or later with nothing
installed. A skill can ship that file to turn a Markdown PR body into ADF.

`toAdf` calls [`marklassian`](https://www.npmjs.com/package/marklassian), then makes the result
schema-valid. A table of what each ADF container may hold, taken from `@atlaskit/adf-schema`'s
`full.json`, drives one pass over the tree. If a container may not hold a child, the child moves
out and the container is split around it. Reading order is kept. Examples are a list under
`- [ ] item`, a task list or rule in a quote, and a table or rule in a list item. A list or task
item whose children all move out stays, empty, so its bullet or checkbox state is kept.

Two cases are fixed in place:

- A heading in a list item or quote becomes a bold paragraph, so the list or quote stays whole.
- An empty table cell or list item gets an empty paragraph.

The pass also parses link text again, so `[**bold** link](u)` keeps its bold. A tag in link text,
such as `Vec<T>` or `<kbd>`, stays as written. An `<adf>…</adf>` tag would pass through
`marklassian` as raw ADF, so it is kept as plain text. To do that, the pass puts the private-use
character U+E000 before the tag's `>` and removes it after. A literal U+E000 between `adf` and `>`
is therefore dropped. Anywhere else it is kept. HTML comments, such as machine footers, never
reach the output.

Known limits, all from `marklassian`:

- An image inside a list or task item is dropped. Put images in their own paragraph.
- A linked image, `[![alt](img)](url)`, becomes its alt text with the link.
- Outside link text, an inline HTML tag such as `<kbd>` is dropped and its text is kept.
  `press <kbd>K</kbd>` becomes `press K`.
- An HTML block is dropped with the text in it. That is a run of lines that starts with a tag,
  such as `<details>` and its `<summary>`, up to the next blank line. Markdown after a blank
  line inside `<details>` is kept.

```ts
import { toAdf } from '@osdlc/markdown-jira'

toAdf('- [x] done') // { version: 1, type: 'doc', content: [{ type: 'taskList', … }] }
toAdf(md, { localId: (n) => `id-${n}` }) // choose the task list and item ids
```

By default, `localId`s look like UUIDs. They are numbered in document order, so a rerun gives the
same ids.

## CLI

```sh
markdown-jira [<in.md>] [-o <out>]
```

It reads `<in.md>`, or stdin if none is given. It writes ADF as pretty JSON to `<out>`, or to
stdout. If the input cannot be read, the conversion fails or the output cannot be written, it
exits 1 with a one-line message. Bad usage exits 2. Run `pnpm run build` first.

## The bundle

```sh
pnpm run bundle
```

This bundles the CLI and its dependencies into `dist/to-adf.mjs`. The script,
`scripts/bundle-package.mjs`, calls `esbuild`.
The file starts with a header that names the package and its version.

`pnpm run bundle:check` fails if `dist/to-adf.mjs` is not what the current source builds.

This repository holds no copy of the file in a skill. To ship it, copy `dist/to-adf.mjs` to where
the skill keeps it. That is a manual step.

## Tests

`pnpm test` checks four PR body examples (`tests/input/kind-*.md`), `tests/input/edge.md` and a
table of small edge inputs against `@atlaskit/adf-schema`'s JSON schema. The edge inputs cover
task lists, tables, rules and headings inside quotes and lists, and empty cells. Each edge input
must also keep its visible text. If `dist/to-adf.mjs` exists, the tests also run it under `node`.
