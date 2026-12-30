# @osdlc/markdown-link

Wikilink parsing that follows documented link-resolution conventions, with no dependencies. It is
the TypeScript twin of the parsing half of the Rust
[`markdown-link`](https://crates.io/crates/markdown-link) crate, which sits beside it in
[`packages/rust/markdown-link`](https://github.com/osdlc/osdlc/tree/main/packages/rust/markdown-link).
Each function gives the same answer as its Rust counterpart.

Resolution (`LinkIndex`) is not here yet.

## Why

Notes link to each other with `[[Note]]`, `[[Note#Heading|alias]]`,
`![[image.png]]` and relative markdown links. A tool that builds a link graph,
indexes a folder of notes or rewrites links on a rename must find every one of
them, skip the ones inside code, and know exactly where each sits in the text.
A regular expression gets code spans, escaped pipes and embed sizes wrong.

This package finds them with the same rules as the Rust crate, so a TypeScript
tool and a Rust tool that read the same notes agree on every link.

## Who it is for

Programs that read or change a folder of notes in TypeScript: link graph
builders, search indexers, renderers, linters and rename tools.

## When not to use it

- You render markdown with remark or micromark and only want wikilinks turned
  into links. A remark or micromark wikilink plugin fits the pipeline better.
- You need a full markdown parser or an editor model. This package only finds
  links and blanks code.
- You need to resolve a link to a file. That is the Rust crate's `LinkIndex`,
  which has no TypeScript twin yet.

## How it compares

- remark and micromark plugins, such as
  [`@moritzrs/micromark-extension-ofm-wikilink`](https://www.npmjs.com/package/@moritzrs/micromark-extension-ofm-wikilink)
  and
  [`@sgawarat/remark-obsidian-wikilink`](https://www.npmjs.com/package/@sgawarat/remark-obsidian-wikilink),
  parse wikilinks as part of a markdown syntax tree. They need the unified
  toolchain, and they do not share a case file with a Rust implementation.
- This package works on the plain text, with no dependencies. It returns spans
  into the original string, so a caller can rewrite a link in place.
- The same author's Rust [`markdown-link`](https://crates.io/crates/markdown-link)
  crate is the reference. Use it from Rust; use this package from TypeScript.

## Install

```sh
npm install @osdlc/markdown-link
```

`pnpm add @osdlc/markdown-link` and `yarn add @osdlc/markdown-link` work too.

## Quick start

```ts
import { bodyLinksSpanned } from '@osdlc/markdown-link'

bodyLinksSpanned('See [[Note#h|alias]] and `[[not a link]]`')
// [{ kind: 'wikilink', raw: 'Note#h|alias', target: 'Note', heading: 'h', title: null,
//    block: null, alias: 'alias', size: null, start: 4, end: 20 }]
```

## Fenced code, one line at a time

`Fences` is the lexer's fence scan on its own, for a tool that reads a note
line by line and must know which lines are fenced code: one that finds
headings or `^block` markers outside code, for example. Give it each line
without its `\n`, in order. `line` says whether the line is a fence's
`'marker'` line, `'inside'` a fence or `'outside'` every fence, and
`contentStart()` says where that line's text starts, past the block quote and
list item markers it is in. It does not know raw HTML blocks or HTML comments:
a fence line inside one opens a fence here, though `stripCode` ignores it.

```ts
import { Fences } from '@osdlc/markdown-link'

const fences = new Fences('commonmark')
fences.line('- ~~~') // 'marker'
fences.line('  ## not a heading') // 'inside'
fences.contentStart() // 2, past the list item's indent
fences.line('## a heading') // 'outside': the list item ends, and its fence with it
```

Under `'commonmark'` it follows block quotes and list items, as `stripCode`
does. `'skill-export'` reads one line at a time and knows no containers, and
`'none'` finds no fence.

## Link reference definitions

`[label]: path "Title"` is not a link in the text, so the body scans do not
report it, but a rename or a link checker has to see its path.
`linkDefinitions(body, options)` finds each one as a `LinkDefinition`: its
`label`, URL (`raw`) and `title` as written, its `start` and `end`, and where
the URL is (`url`), for a caller that rewrites it.

```ts
import { linkDefinitions } from '@osdlc/markdown-link'

const note = 'See [the plan][1].\n\n[1]: <Old plan.md> "Q3"\n'
const [found] = linkDefinitions(note)
// { label: '1', raw: 'Old plan.md', title: 'Q3', url: { start: 26, end: 37 },
//   start: 20, end: 43 }
note.slice(0, found!.url.start) + 'New plan.md' + note.slice(found!.url.end)
// 'See [the plan][1].\n\n[1]: <New plan.md> "Q3"\n'
```

It reads a definition much as CommonMark does, but only on one line, and also
right after a line of a paragraph, and a no-break space ends a URL. External URLs are reported too, and a
footnote, `[^1]: …`, is not one. It does not resolve `[text][label]`. Of the
options, `codeRules` and `skipHtmlComments` apply.

## Exports

- Code: `stripCode` blanks code to spaces, keeping every `\n` and the code
  point count, so links in code are not harvested. Code is fenced and
  indented code, inline spans, math (`$…$`, `$$…$$`), `<pre>`, `<script>`,
  `<style>` and `<textarea>` blocks, and autolinks. A backtick or `$` in an
  HTML comment opens nothing. `stripCodeWith(text, rules)` takes
  `'commonmark'` (the default), `'skill-export'` or `'none'`. `'commonmark'`
  finds a fence inside a list item or a block quote, with the item's indent,
  and keeps a code span inside its cell of a table row: a `|` not escaped as
  `\|` ends the cell, backticks or not. A fence in a container ends, closed
  or not, with the container; a line of a paragraph that is not indented to
  its list item ends the item here, where CommonMark keeps it (lazy
  continuation is not tracked). `'skill-export'` reads one line at a time and
  knows no containers for fences. Indented code and raw HTML blocks follow
  list items under both, and do not know block quotes. `'none'` finds no code
  and returns the text unchanged: use it to scan a run of text that a
  markdown parser, such as remark, has already taken the code out of.
  `codeRanges(text, rules)` returns where the code is, as `TextRange`s, for a
  caller that must know without scanning again. `commentRanges(text, rules)`
  returns where the HTML comments are, by the same pass, so a `<!--` in code
  opens none. `Fences` is the fence scan
  alone, one line at a time; each line gives a `FenceLine`.
- One link: `parseInner` splits a wikilink body into target, heading, block
  (`#^id`), alias and, for an embed, size; `targetRange` is where the target
  sits in it. `splitAlias` splits it at the first `|`, without the `\` that
  escapes the pipe in a table cell: the destination as written, and the
  alias. `parseInnerSelf` also reads a body with no target and a `#`
  fragment, `#Heading`, as a link to the note it is in, with an empty target.
  `isSizeSpec` and `parseSize` read `300` or `300x200`.
- Markdown link URLs: `isVaultLinkUrl` says whether a URL is a note or an
  attachment; `mdLinkTarget` percent-decodes it and drops `.md`.
  `percentDecode` is that decoding alone: `percentDecode('My%20Note')` is
  `'My Note'`. A `%` with no two hex digits after it stays as written, and so
  does the whole string when the result is not UTF-8.
- A body: `bodyLinksSpanned` finds every wikilink, embed and relative markdown
  link, with its span; `bodyLinks` is the same scan without spans.
  `bodyLinksSpannedWith(body, options)` takes `ScanOptions`: `codeRules`
  (`'none'` turns code rules off),
  `skipHtmlComments` (links in `<!-- -->` are not links), `selfLinks`
  (`[[#Heading]]` is a link with an empty target) and `allMarkdownLinks`
  (every relative Markdown link, whatever its target). A markdown link's
  destination is read much as CommonMark reads it, with its `title`,
  balanced parentheses in the path and spaces in a `<…>` URL. Unlike
  CommonMark, a title stays on one line, no line break comes before an
  unbracketed URL, and backslash
  escapes stay in the URL and title as written. The defaults are
  `bodyLinksSpanned`'s. `scanBodyWith(body, options)` returns those links
  and `abandoned`, each `[[` the scan gave up on as an `AbandonedLink`
  (`reason`, `embed`, `start`, `end`), so a caller can flag link syntax left
  in the text. The reasons (`AbandonReason`) are `'bracket'` (a `[` or `]`
  before `]]`), `'code'` (it holds code, and no target is left once that is
  blanked), `'empty-target'` and `'unclosed'`. Its result is a `BodyScan`. A
  `[[` whose first or second `[` opens a Markdown link, such as
  `[[WIP] Fix](https://example.com)`, is not one. A `!` after an odd run of
  `\` is escaped: `\![[Note]]` is a `'wikilink'` whose span starts at the `[[`,
  so a renderer shows a literal `!` and a normal link. `\\![[Note]]` is still
  an embed.
- Definitions: `linkDefinitions` finds every `[label]: url "Title"`, as above.
- Display text: `displayText` replaces each wikilink and embed with what a
  reader sees, its alias or else its target. An embed's `|300` or `|300x200`
  is a size, not text, so `![[img.png|300]]` shows `img.png`.
- Typed references: `parseTypedRef` reads a whole `[[type/slug]]` or
  `[[type/slug|Alias]]` value into `{ kind, slug, alias }`, or `null`.
- `ATTACHMENT_EXTENSIONS`: the extensions that count as vault attachments.

Spans and ranges are UTF-16 offsets, so `body.slice(start, end)` is the link.
The Rust crate reports byte offsets.

## Twin

The Rust crate `markdown-link` has the parsing functions above under their
snake_case names, except that `parseSize` is `Size::parse` there, and
`Fences` and `FenceLine` are in its `code` module, where `contentStart` is
`content_start` and counts bytes. It also
resolves links (`LinkIndex`, with `candidates` and `resolve_strict`), writes
relative links (`relative_link`, `encode_uri_component`,
`encode_uri_fragment`, `escape_label`), reads links in frontmatter and has
smaller helpers, which this package does not have yet.
Both suites run one conformance suite,
`packages/conformance/markdown-link/suite.json` in the repository, whose
expected values the Rust crate writes, so they agree on every case in it.

## Stability

This is a 0.x package. Every export is stable in 0.x. No export is
experimental, beta or alpha, and `tests/stability.test.ts` fails if one is
tagged so. A breaking change comes only in a new minor version, and the
CHANGELOG marks it.

## Runtimes and platforms

Node.js 22 or later, ESM only. The built package is tested on Node.js 22 and
24. The code is ES2022 string handling plus `TextEncoder` and `TextDecoder`,
with no imports and no DOM, but other runtimes, such as Bun, Deno or a
browser, are not tested. It has no file system or platform code. Its tests run on Linux
and macOS.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
