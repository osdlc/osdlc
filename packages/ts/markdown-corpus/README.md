# @osdlc/markdown-corpus

Reads a folder of Markdown notes and returns a model of it: each note's frontmatter, tags, links,
embeds and backlinks. The folder can be an Obsidian vault. The Obsidian app is not involved.

This is the TypeScript side of the [`markdown-corpus`](../../rust/markdown-corpus) Rust crate. Both
read a corpus, which is a folder of notes. The two differ in some rules. See
[How it relates to other libraries](#how-it-relates-to-other-libraries).

```ts
import { scanVault } from '@osdlc/markdown-corpus'

const vault = await scanVault('/path/to/vault')
for (const note of vault.notes) {
  console.log(note.file.path, note.tags, note.links, note.backlinks)
}
```

## Who it is for

Use it in a Node program that reads a vault once and needs its links in both directions: a link
checker, a report, an export, or a query tool. You can also build the same model from data that you
already hold, with no disk scan.

## When not to use it

- You need a model that stays current as files change, or you run in Rust. Use the crate.
- You only need the links in one note. Use `@osdlc/markdown-link`.
- You only need a list of files, with Obsidian's hide rules. Use the `markdown-vault-fs` crate.
- You need Astro to render wikilinks. Use `@osdlc/markdown-vault-astro`.
- The folder is not yours. The scanner follows symbolic links and reads every file whole. See
  [SECURITY.md](./SECURITY.md).

## Install

```sh
npm install @osdlc/markdown-corpus
```

ESM only. Node 22 or later. The package is tested on Linux and macOS. Windows is not tested.
`createVaultIndex` and the helpers use no Node module.

## Use

Scan a folder. A scan returns every file in the folder, except dot entries and `node_modules`. A
file with the extension `md`, in any case, is markdown. Any other file has empty properties, tags,
links and embeds. It can have backlinks, such as an image that a note embeds.

```ts
import { scanVault } from '@osdlc/markdown-corpus'

const vault = await scanVault('/path/to/vault')
const plan = vault.byPath.get('Plan.md')
console.log(plan?.backlinks) // paths of the notes that link to Plan.md
```

Leave out files that are not markdown, or pick the tag rule (`obsidian`, `unicode` or `ascii`):

```ts
const vault = await scanVault(root, { includeNonMarkdown: false, tagDialect: 'ascii' })
```

Build an index from note data, with no disk scan. Set `resolveLinks` to resolve the links and fill
in the backlinks:

```ts
import { createVaultIndex } from '@osdlc/markdown-corpus'

const index = createVaultIndex(
  [
    { path: 'a.md', links: ['b'], tags: ['x'] },
    { path: 'b.md', frontmatter: { title: 'B' } },
  ],
  { resolveLinks: true },
)
console.log(index.byPath.get('b.md')?.backlinks) // ['a.md']
```

Resolve a link target that you found elsewhere, such as a frontmatter value, by the scanner's rules:

```ts
import { createLinkResolver } from '@osdlc/markdown-corpus'

const resolve = createLinkResolver(index)
resolve('plan')?.file.path // the note named plan, or null
resolve('./sub/other', fromNote) // a relative target is read from fromNote's folder
```

Read the parts of one file:

```ts
import { extractInlineTags, extractLinks, parseFrontmatter } from '@osdlc/markdown-corpus'

parseFrontmatter('---\ntitle: Plan\n---\nBody') // { title: 'Plan' }
extractInlineTags('a #idea and `#not`') // ['idea']
extractLinks('See [[Plan|the plan]] and ![[diagram.png]]')
// { links: [{ target: 'Plan', path: null, display: 'the plan' }],
//   embeds: [{ target: 'diagram.png', path: null, display: null }] }
```

Each snippet is run as a test in [`examples/api.test.ts`](./examples/api.test.ts).

## What it exports

| Export | What it does |
| --- | --- |
| `scanVault(root, options?)` | Walks a folder and returns a `VaultIndex`. |
| `createVaultIndex(notes, options?)` | Builds a `VaultIndex` from `ExternalNote[]`. |
| `createLinkResolver(index)` | Returns a function that resolves a link target to a note. |
| `parseFrontmatter(content)` | Returns the YAML frontmatter as an object, or `{}`. |
| `extractInlineTags(body, dialect?)` | Returns the inline `#tags` of a body. |
| `extractLinks(body)` | Returns the wikilinks and the embeds of a body. |
| `VaultIndex`, `VaultNote`, `LinkRef`, `FileMeta` | The model, as plain interfaces. Any provider that fills them in can stand in for the scanner. |
| `ScanOptions`, `ExternalNote`, `CreateVaultIndexOptions` | The options and the input type of the functions above. |

Every export has a TSDoc comment in [`src/`](./src).

## Stability

The version is 0.x. A minor release can change or remove any export. Each change that users can see
is in the [CHANGELOG](./CHANGELOG.md). Every export has an `@experimental` tag in its TSDoc.

The experimental exports:

- `scanVault`, `ScanOptions`
- `createVaultIndex`, `ExternalNote`, `CreateVaultIndexOptions`
- `createLinkResolver`
- `parseFrontmatter`, `extractInlineTags`, `extractLinks`
- `VaultIndex`, `VaultNote`, `LinkRef`, `FileMeta`

A test checks that this list and the tags agree. The first exports to become stable are `scanVault`,
`createVaultIndex`, `VaultIndex` and `VaultNote`.

## How it relates to other libraries

- **`markdown-corpus` (Rust crate).** The crate is the same idea in Rust. It also keeps the model
  current as files change. This package is a one-time scan. The two differ in known ways, listed
  below, and the family is in `packages/conformance/families.json` with these differences recorded.
  They are not fixed in this release. See [decisions/link-rules.md](./decisions/link-rules.md).
  - **Walk.** This package never reads `node_modules` or `.trash`, and it skips dot entries. It
    keeps folders that start with an underscore. It ignores Obsidian's excluded-files setting. The
    crate sets its walk rules in `LoadOptions` and its default link walk lists `node_modules`.
  - **Link resolution.** This package resolves with its own rules, in `createLinkResolver`. The crate
    uses the `LinkIndex` of `markdown-link`. The known differences are in
    [decisions/link-rules.md](./decisions/link-rules.md): which of several same-name files wins, a
    target with no file at the place it names, and how a target is read. The crate also counts a
    relative Markdown link (`[x](b.md)`) as a link. This package reads wikilinks and embeds only.
  - **Symbolic links.** This package follows them, also out of the root. The crate can refuse them.
- **`markdown-vault-fs` (Rust crate).** It walks files and applies Obsidian's hide rules. It parses
  nothing. This package walks and parses.
- **`@osdlc/markdown-vault-astro`.** It rewrites embeds and wikilinks for Astro at build time. It
  does not scan a vault and does not use this package.
- **`vault-graph-core`.** It builds its own note and link graph, with different link rules. This
  package moved on its own. A merge of the two is a later change.
- **`@osdlc/markdown-link` and `@osdlc/markdown-tags`.** This package uses them to read links and
  tags, so a scan and the renderer agree on what is a link.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
