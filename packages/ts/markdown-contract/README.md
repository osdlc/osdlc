# @osdlc/markdown-contract

Say what a markdown document of a given type must contain, and check it.

Markdown files are used as data: notes, planning docs, decision records,
runbooks. People edit them by hand, so they drift from the shape the tools
that read them expect. A required section goes missing, a table loses a
column, a frontmatter field has the wrong type. Each tool then checks for this
in its own way, or not at all.

This package gives each document type one **contract**:

1. **One parse.** A markdown file is parsed once into frontmatter, sections and
   blocks (tables, lists, code blocks, paragraphs, quotes, HTML and the rest),
   each with its source line.
2. **One contract per document type.** A contract has a structure plane (which
   sections and block kinds appear, and in what order), a content plane (Zod
   schemas over the frontmatter and each block's data) and named rules for
   checks a grammar cannot express.
3. **Validate gives findings.** `validate` returns findings with a path and a
   line. It does not throw on a bad document.
4. **A typed model.** The contract that checks a document also types it.
   `read` returns the frontmatter, the sections and the table rows as typed
   values, or throws `ContractError` when the document has errors.
5. **Code or YAML.** Write a contract in TypeScript, or as YAML loaded through
   `@osdlc/markdown-contract/declarative`.
6. **A folder runner and a command.** `runCorpus` and the
   `markdown-contract` command check a folder against a config that maps globs
   to contracts.

It is not a markdown renderer or editor, and it does not rewrite YAML. It
never changes the documents it checks. Only `markdown-contract init` and
`migrate --write` write files, and only the ones you ask for.

## Install

```sh
npm install @osdlc/markdown-contract zod
```

`pnpm add @osdlc/markdown-contract` and `yarn add @osdlc/markdown-contract` work too.

ESM only. Node.js 22 or later. `zod` 4 is a peer dependency, so your schemas
and the package use the same copy.

## Quick start

```ts
import { contract, section, sections, table } from '@osdlc/markdown-contract'
import { z } from 'zod'

const decision = contract({
  frontmatter: z.object({
    title: z.string(),
    status: z.enum(['proposed', 'accepted', 'rejected']),
  }),
  body: sections({ order: 'strict', allowUnknown: false }, [
    section('Context'),
    section('Decision'),
    section('Options', {
      content: table({ columns: ['Option', 'Cost'], cells: { Cost: z.coerce.number() } }),
    }),
  ]),
})

const source = `---
title: Use zod for config
status: accepted
---

## Context

Config is checked by hand.

## Decision

Use zod.

## Options

| Option | Cost |
| ------ | ---- |
| zod    | 1    |
| ajv    | 2    |
`
```

```ts
const result = decision.validate(source, { path: 'decisions/zod.md' })
// result.findings is []

const doc = decision.read(source, { path: 'decisions/zod.md' })
const status = doc.frontmatter.status
const costs = doc.body.Options.column('Cost')
// status is 'accepted'; costs is [1, 2], as numbers
```

Change `status` to `done` and a cost to `lots`, and `validate` returns two
findings: `frontmatter/enum` on line 3 and `content/table/cell` on line 19.
`read` then throws `ContractError`, which carries the findings.

The files in [`examples/`](./examples) run as tests and use every export.

## Contracts

`contract({ frontmatter, body, rules, description })` takes:

- **frontmatter**: a Zod schema for the YAML frontmatter.
- **body**: a grammar from `sections(levelOptions, specs)`. A spec is
  `section(name, options)`, `optional(spec)`, `oneOf(names)`,
  `anyOrder(members)` or `gap()`.
  `order` is `strict`, `recognized-relative` or `none`, and `allowUnknown`
  says whether undeclared sections may appear. Where they may not, each one
  is a `structure/section-unknown` finding. A declared section out of its
  declared order is `structure/section-order`. `LENIENT`, `STRICT`,
  `lenientBody`, `strictBody` and `optionalSection` are shorthands.
- **content leaves**, in a section's `content`: `table({ columns, cells,
  minRows })`, `list({ everyItem, minItems })`, `code({ lang })` and
  `maxWords(n)`. A `content` record of leaves binds each one to a block by its
  `^anchor` id, or, with `label`, to the block after a label paragraph (see
  [Labelled parts of a section](#labelled-parts-of-a-section)). A leaf reads
  one block, so other blocks in the section are allowed unless the section
  sets `extraBlocks: 'error'` (see [Extra blocks](#extra-blocks)). A `list`
  or `table` leaf with `orNone` accepts a `None.` paragraph in its place (see
  [None in place of a list or table](#none-in-place-of-a-list-or-table)).
- **rules**: `rule(id, fn)` on a section and `docRule(id, fn)` on the whole
  document, for checks a grammar cannot express. `requires`, `forbids` and
  `textRule` check that a phrase or a regular expression appears, or does
  not. They read the text of paragraphs, list items, table cells, code
  blocks and block quotes, and `textRule` (the YAML `requires:` and
  `forbids:` on `body:`) reads footnote definitions too. Footnote definitions
  are usually written at the end of the document, which puts them in its last
  section, so a section's `requires` and `forbids` leave them out. None of them read nested list
  items, heading text, HTML, thematic breaks or link reference definitions,
  so a `forbids` aimed at those finds nothing.
- **description**: guidance for authors. A finding carries the nearest
  `description` as its `hint`.

### Sections in any order

`anyOrder(members, { description })` declares sections that fill one position
of a level in any order among themselves, each at most once. A member is a
heading name, a `section(...)` with its own options, or an
`optional(section(...))`:

```ts
import { anyOrder, contract, optional, section, sections } from '@osdlc/markdown-contract'

const decision = contract({
  body: sections({ order: 'strict', allowUnknown: false }, [
    section('Summary'),
    anyOrder(['Risks', optional(section('Costs'))]),
    section('Decision'),
  ]),
})
```

`Risks` and `Costs` may come in either order between `Summary` and
`Decision`. A second `Risks` is `structure/duplicate-section`, a missing
`Risks` is `structure/section-missing`, and a `Costs` after `Decision` is
`structure/section-order`. The typed model reads each member back as if it
were declared at the level, so `doc.body.Risks` is a `SectionView`. In YAML
the group is an `anyOrder` node holding `section` nodes; `minContains: 0`
makes a member optional:

```yaml
    - anyOrder:
        - section: Risks
        - section: Costs
          minContains: 0
      description: Risks and costs, in either order.
```

[docs/guide/any-order.md](./docs/guide/any-order.md) says how a group is
matched under each `order`.

A finding is `{ id, level, path, pos?, section?, message, hint?, fix? }`. Its
`level` comes from the contract: `error`, `warn` or `report`. Only `error`
fails a document. `section` names the section a structure finding is about:
the heading in the document, or for `structure/section-missing` the missing
section's first declared name. A finding with no place in the document, such as a missing
section or a missing frontmatter key, has no `pos`.

Frontmatter that is not valid YAML, such as a duplicate key or a broken
alias, gives a `frontmatter/yaml` finding. The frontmatter schema is not run
over it. `parse` and `validate` do not throw on it.

In the typed model, `doc.frontmatter` is the output of the frontmatter schema:
transforms, defaults and `trim()` are applied. A repeatable section is checked
on every occurrence, and each one reads back with its transformed values.

### Extra blocks

A single leaf reads the section's first table, list, code block or paragraph,
and a `content` record reads its anchored and labelled blocks. With
`extraBlocks: 'error'` on the section, each other block a reader sees, before
or after the one read, is a `structure/extra-block` finding on that block's
line. On a section
with no `content`, every block is extra, so the section may hold only
subsections. HTML, thematic breaks and link or footnote definitions are never
extra. The default is `'ignore'`.

```ts
const releases = contract({
  body: sections(LENIENT, [
    section('Releases', {
      content: list({ everyItem: z.string().regex(/^\d{4}/), minItems: 1 }),
      extraBlocks: 'error',
    }),
  ]),
})

const findings = releases.validate(
  '## Releases\n\n- 2026 first\n\nSee also:\n\n- 2027\n',
  ctx,
).findings
// two structure/extra-block findings: the paragraph (line 5) and the second list (line 7)
```

In YAML, `extraBlocks: error` sits on the `section` or `oneOf` node. The
[section content guide](./docs/guide/section-content.md) has the details.

### None in place of a list or table

A section that is usually empty can say so. With `orNone` on a `list` or
`table` leaf, a paragraph such as `None.` satisfies the leaf: no
`structure/block-kind` and no item, row or column checks, and the typed model
reads it as a list with no items or a table with no rows. `orNone: true`
accepts `None`; a list of words replaces it. The paragraph's text is trimmed,
loses one trailing `.`, is trimmed again and is compared without case, so
`None .` counts too. Any other paragraph is
still `structure/block-kind`. An empty list of words, or a word that is empty
once read this way, such as `''` or `' . '`, would match an empty paragraph
(an image alone in one has the text `''`), so it throws `ContractBuildError`
with the id `contract/leaf-or-none`, and in YAML it is a load error.

```ts
const waivers = contract({
  body: sections(LENIENT, [
    section('Waivers', { content: list({ minItems: 1, orNone: ['None', 'N/A'] }) }),
  ]),
})

const doc = waivers.read('## Waivers\n\nN/A\n', ctx)
// doc.body.Waivers.lists[0].items is []
```

In YAML the key is the same, inside the leaf: `list: { minItems: 1, orNone: true }`
or `orNone: [None, N/A]`.

### Labelled parts of a section

A section often holds several parts, each a label paragraph followed by its
own list or a one-line answer. With `label` on a leaf, the leaf reads the
block after the section's first paragraph that starts with the label, so a
`content` record can address each part without `^anchor` markers:

```ts
const research = contract({
  body: sections(LENIENT, [
    section('Evidence', {
      content: {
        sources: list({ label: 'Sources read', minItems: 1 }),
        searches: list({ label: 'Searches that returned nothing', orNone: true }),
      },
    }),
  ]),
})

const findings = research.validate(
  '## Evidence\n\nSources read:\n\n- a ticket\n- a file\n\nSearches that returned nothing: None.\n',
  ctx,
).findings
// findings is []
```

The paragraph and the label are compared trimmed, without a trailing `:`,
ignoring case, after inline markup is flattened, so `**Sources read:**`
matches `label: 'Sources read'`. When the paragraph goes on after the label's
`:`, as `Searches that returned nothing: None.` does, the leaf reads the rest
(`None.`) as a paragraph on that line if it takes a paragraph there: a
`maxWords` leaf always does, and a `list` or `table` leaf when its `orNone`
accepts the rest. Otherwise, as for `Sources read: listed below.`, the rest is
part of the label and the leaf reads the next block. Another leaf's label
paragraph ends the search, so a part left empty is not read from the next
part. With no paragraph that has the label, or no block for the leaf after
it, the section gets `structure/block-missing`. The record key still names the entry: a table
entry's typed-model field and the finding's context. Under
`extraBlocks: 'error'` the label paragraph and the block it selects are both
read, so neither is extra. `table`, `list` and `code` take `label`, and
`maxWords(n, { label })` does too. `label` and `orNone` (the `BlockSelect`
options) sit on the leaf itself, as `leaf.label` and `leaf.orNone`, not on
`leaf.config`. A label that is empty once read, such as `':'`, throws
`ContractBuildError` with the id `contract/leaf-label`, and in YAML it is a
load error.

In YAML, `label` sits inside the leaf:

```yaml
- section: Evidence
  content:
    sources:
      list: { label: Sources read, minItems: 1 }
    searches:
      list: { label: Searches that returned nothing, orNone: true }
```

The [section content guide](./docs/guide/section-content.md#labelled-parts)
has the details.

## Starting a document from a contract

`scaffold()` goes the other way: it writes a document to start from. For the
quick start's contract:

```ts
const draft = decision.scaffold()
const left = decision.validate(draft, { path: 'decisions/new.md' }).findings
// left is []: with no pattern or rule to satisfy, nothing is reported
```

```markdown
---
title: ""
status: proposed
---

## Context

## Decision

## Options

| Option | Cost |
| --- | --- |
```

- **What is in it:** the frontmatter keys the schema requires, the required
  sections in declared order with their `^anchor`s, and a block for each
  content leaf: a table's header and `minRows` rows, `minItems` list items (at
  least one), a code fence, or a paragraph. Optional keys and sections, and
  keys with a default, are left out. A `oneOf` gives its first name, and a
  `gap` gives sections only for its `min`.
- **Values:** the plainest the schema accepts. That is an empty string, `0` or
  the nearest bound, `false`, `null` for a nullable value, an enum's first
  option, or a fixed sample of a `format`, such as `1970-01-01` for a date. The
  same contract always gives the same text.
- **What is left to fill in:** where no value is known to pass, such as for a
  `pattern`, the text is `TODO`. List items and paragraphs are `TODO` too.
  Custom rules, `requires`, `forbids` and `.refine()` are not looked at.
  Validate the document to list what the contract still asks for. An empty
  string, a sample date or a `TODO` that the contract accepts gives no finding.
- **Limits:** no more than 1000 of anything is written for one minimum. A
  section nested below a sixth-level heading cannot be written.

## YAML contracts

A contract can be data instead of code. `loadContract`, `loadContractFile`
and `compileContractObject` compile it to the same `Contract`, with the same
findings and the same typed model:

```yaml
mcVersion: 2
kind: contract
frontmatter:
  type: object
  required: [status]
  properties:
    status: { enum: [open, accepted] }
body:
  order: strict
  additionalSections: false
  sections:
    - section: Context
    - section: Decision
      content:
        table:
          columns: [Option, Cost]
```

The frontmatter schema is a subset of JSON Schema 2020-12. The body grammar
has `order`, `additionalSections`, nested `sections`, repeat counts
(`minContains`, `maxContains`), `oneOf` and `anyOrder` nodes, content leaves, `requires` / `forbids` and
`description`. Custom `rule` and `docRule` functions need code. The
[markdown-contract documentation site](https://markdown-contract-docs.pages.dev/)
describes the format in full.

A config maps globs to contracts:

```yaml
mcVersion: 2
kind: config
rules:
  - include: ['decisions/*.md']
    contract: ./decision.contract.yaml
```

Only `mcVersion: 2` is read. A version 1 file throws a `DeclarativeError`
that names the fix: `markdown-contract migrate --write <file>` rewrites it as
version 2.

## The parse tree

`parse(source)` returns a `DocTree`. Each section's `blocks` hold every
top-level node under its heading, in order, except headings and a paragraph
that is only a `^id`, whose id binds to the block before it or the section:

- the kinds a content leaf can name (`BlockKind`; a `LeafBlockNode`):
  `table`, `list`, `code` and `paragraph`;
- the kinds no leaf can name (`OtherBlockKind`; an `OtherBlockNode`): `quote`
  (`text`: its paragraphs' text, nested ones included, joined by a space;
  `paragraphs`: each of those paragraphs as a `BlockParagraph`, its `line`
  and `text`), `html` (`value`: the HTML as written, such as a comment),
  `thematicBreak`, `definition` (a link reference definition's `label`, `url`
  and `title`) and `footnoteDefinition` (`label`, `text` and `paragraphs`).

```ts
import { parse } from '@osdlc/markdown-contract/core'

const tree = parse('## Risks\n\n<!-- todo -->\n\n> None\n')
const kinds = tree.root.sections[0]?.blocks.map((b) => b.kind) // ['html', 'quote']
```

A content leaf without an anchor checks the section's first block of a leaf
kind, so a comment or a quote before a list does not hide the list from a
`list()` leaf. The other kinds never carry an `^anchor`: a `^id` alone on the
line after one binds to the section. `requires` and `forbids` read a quote's
text as they read a paragraph's (and a document-wide rule reads a footnote
definition's the same way), so this section rule gives a `text/forbids`
finding on line 3 of the document above:

```yaml
body:
  sections:
    - section: Risks
      forbids:
        - pattern: None
          note: name the risks
```

An image alone in a paragraph is a `paragraph` block with the text `''`: an
image's alt text is not part of a paragraph's text.

### List items

A `list` block's `marker` is its bullet (`-`, `*`, `+`), or for an ordered
list the delimiter after the number (`.`, `)`). Each `ListItem` has:

- `text`: the item's own paragraphs, inline markup flattened, joined by a
  space. Nested lists are not in it.
- `raw`: the item's source after its marker and task checkbox, as written:
  inline markup, inline HTML, nested lists and every paragraph. The
  indentation that continues the item is removed from each later line, and
  trailing blank lines are dropped. A trailing `^id` that binds to the list
  is cut from `text` but stays in `raw`.
- `items`: the items of the lists nested directly in it, each a `ListItem`.
- `checked`: a task item's checkbox state, absent on other items.

```ts
import { blocksOfKind, parse, sectionSpans } from '@osdlc/markdown-contract/core'

const tree = parse('## Log\n\n+ **2026-12-02**: shipped\n  + nested\n')
const [list] = blocksOfKind(tree.root, 'list', { recursive: true })
const marker = list?.marker // '+'
const item = list?.items[0]
const text = item?.text // '2026-12-02: shipped'
const raw = item?.raw // '**2026-12-02**: shipped\n+ nested'
const nested = item?.items.map((i) => i.raw) // ['nested']

// A section's own source: its span of lines in `tree.source`.
const lines = tree.source.split('\n')
const [span] = sectionSpans(tree.root, lines.length)
const sectionSource = span && lines.slice(span.start - 1, span.end).join('\n')
// '\n+ **2026-12-02**: shipped\n  + nested\n'
```

### Selecting part of a note

The `select*` functions pick part of a note body the way an Obsidian link
fragment does: `#Heading`, `#Parent#Child` and `#^block-id`. They read the
body as lines, not through the tree. Every ATX heading counts, an H1
included; a section runs to the next heading of the same or a shallower
level; a heading inside fenced code is not a heading; and a path needs its
leading segments to be the nearest headings above the last one. A selector is
tried as one heading's whole text before it is split on `#`. A `^id` marker
counts only outside fenced code, fences in list items and block quotes
included; one under fenced code selects the whole fence, and one on a heading
line, or alone right under a heading, selects just that heading. Fenced code
is what `Fences` from `@osdlc/markdown-link` reads as fenced, the scan the Rust
crate uses, so both read the same lines as code. It does not track lazy
continuation lines: a paragraph line not indented to its list item ends the
item. Each `select*` function returns the selection trimmed, or `undefined`:

- `selectFragment(body, fragment?)`: no fragment the whole body, `^id` a
  block, anything else a heading selector;
- `selectHeading(body, selector)`, `selectHeadingPath(body, path)` and
  `selectBlock(body, id)`;
- `selectFragmentRange`, `selectHeadingRange`, `selectHeadingPathRange` and
  `selectBlockRange`: the same as a `BodyRange`, UTF-16 offsets into `body`
  (the Rust crate gives byte offsets);
- `atxHeading(line)`: an `AtxHeading`, the `depth` and `text` of one heading
  line, or `undefined`.

```ts
import { atxHeading, parse, selectFragment, selectHeadingPath, selectHeadingRange } from '@osdlc/markdown-contract/core'

const note = '---\ntitle: x\n---\n# Guide\n\n## Setup\n\nInstall it. ^install\n\n## Use\n'
const { body } = parse(note)

const setup = selectHeadingPath(body, ['Guide', 'Setup']) // '## Setup\n\nInstall it. ^install'
const install = selectFragment(body, '^install') // 'Install it.'
const range = selectHeadingRange(body, 'Setup') // UTF-16 offsets into `body`
const heading = atxHeading('## Learn C#') // { depth: 2, text: 'Learn C#' }
```

`blockById(root, id)` is the tree's view of a `^id`: the block it binds to,
in a section or any section below it, or `undefined`.

## Command line

```sh
markdown-contract validate ./docs                  # exit 0 clean, 1 error findings, 2 usage error
markdown-contract validate ./docs --format sarif   # human (the default), json or sarif
markdown-contract validate ./docs --contract decision.contract.yaml
markdown-contract init ./docs --dry-run            # infer contracts from existing files
markdown-contract init ./docs --check              # fail when files drift from the config
markdown-contract migrate old.contract.yaml --write
```

Each command takes only its own flags. A flag from another command, or a second
`validate` path, exits with 2. The commands are declared on
[`@osdlc/cli-tool`'s command model](https://github.com/osdlc/osdlc/tree/main/packages/ts/cli-tool#readme),
so `markdown-contract <command> --help` prints that command's flags, and
`markdown-contract help` and `schema` list the tree. Each command prints its own
text, so `--json` and `--output` are refused with exit 2; use `validate --format json`. `migrate` loads each result before it prints or
writes it. A file that version 2 cannot load is reported and left alone, and
the exit code is 2. With several files and no `--write`, each document follows
a `---` line and a `# <file>` line. A file that is already version 2 is noted
on stderr and does not change the exit code. `validate`, `init` and the runner do not
enter `.git` or `node_modules` folders.

Without `--config <file>` or `--contract <file>`, `validate` looks in the
current folder for `markdown-contract.config.js`, `.mjs`, `.yaml` or `.yml`,
then `markdown-contract.yaml` or `.yml`. `--glob`, `--include` and `--exclude`
narrow the files. `markdown-contract --help` lists the commands, and
`markdown-contract --version` prints `markdown-contract <version>`.

`runCli(argv, { cwd })` from `@osdlc/markdown-contract/cli` runs the same
command in process and returns `{ code, stdout, stderr }` as a `CliResult`.

## API

`@osdlc/markdown-contract/core` holds the parser, the contract builders, the
typed model and the read helpers. It imports no Node module, so it can go in
a browser bundle. `@osdlc/markdown-contract` is `./core` plus the folder
runner. `./declarative` reads YAML and `./cli` runs the command. Both need
Node. `./declarative/compile` compiles a YAML contract without reading
files, and needs no Node.

- Parse: `parse(source, options)` returns a `DocTree` of `SectionNode`s and
  `BlockNode`s: a `LeafBlockNode` (`BlockKind`) or an `OtherBlockNode`
  (`OtherBlockKind`), a list's items as `ListItem`s with a `ListMarker`, with
  `SourcePos` positions, `InlineSpan`s and the `Mdast` tree. Positions count lines of `tree.source`, frontmatter
  included, not of `tree.body`. `ParseOptions` takes `MicromarkExtension`s.
  `splitFrontmatter` returns a `FrontmatterSplit` without a full parse.
- Build a contract: `contract`, `ContractDef`, `Contract`, `sections`,
  `section`, `optional`, `oneOf`, `anyOrder`, `gap`, `ContractBuildError`
  (thrown for a malformed contract, with an `id`), `LevelOpts`, `SectionOpts`,
  `Spec`, `SectionSpec`, `OptionalSpec`, `OneOfSpec`, `AnyOrderSpec`,
  `AnyOrderMember`, `GapSpec`, `SectionSeq`,
  `LENIENT`, `STRICT`, `lenientBody`, `strictBody` and `optionalSection`.
- Content leaves: `table`, `list`, `code`, `maxWords`, `LeafSpec` and
  `RowOf`.
- Rules and text checks: `rule`, `docRule`, `Rule`, `DocRule`, `Ctx`,
  `FindingInput` (what `ctx.finding` takes), `requires`, `forbids`, `textRule`, `TextRuleSpec` and `TextMatchSpec`.
- Validate: `ValidateCtx`, `ValidationResult`, `Finding`, `FindingLevel`,
  `TextEdit`, `ContractError`, and the finding helpers `countByLevel`,
  `filterFindings`, `findingLocation`, `formatFinding` and `hasErrors`.
- Start a document: `scaffold()` on a `Contract`. See
  [Starting a document from a contract](#starting-a-document-from-a-contract).
- The typed model: `Doc`, `Infer`, `BodyOf`, `SectionValue`, `SectionGroup`,
  `SectionView`, `TableView`, `ListView`, `ListItem`, `CodeView`,
  `ParagraphView` and `BlockView`.
- Read the parse tree: `findSection`, `sectionsAt`, `sectionForLine`,
  `sectionSpans` with `SectionSpan`, `blocksOfKind`, `blockById`,
  `codeBlockLines`, `tableRowLines`, `rawTableRow` and `rawTableRows`.
- Select part of a note as a link fragment does: `selectFragment`,
  `selectHeading`, `selectHeadingPath`, `selectBlock`, their `*Range` forms
  `selectFragmentRange`, `selectHeadingRange`, `selectHeadingPathRange` and
  `selectBlockRange` with `BodyRange`, and `atxHeading` with `AtxHeading`.
  See [Selecting part of a note](#selecting-part-of-a-note).
- Wikilinks: `extractVaultRefs(text)` finds the `[[wikilink]]` and
  `![[transclusion]]` references in flattened text and returns a `VaultRef`
  for each, with its `target`, `alias` and `fragment`. `parse()` leaves them
  as text in the tree.
- Folders, from the root entry: `runCorpus`, `defineConfig`, `CorpusConfig`
  and `RunStats`.
- YAML, from `./declarative`: `loadContract`, `loadContractFile`,
  `compileContractObject`, `loadConfig`, `loadConfigFile`,
  `DeclarativeError`, and config inference with `inferConfig`,
  `InferOptions`, `InferResult`, `InferredContract` and `InferredFile`.
- YAML without file access, from `./declarative/compile`: `loadContract`
  (from YAML text), `compileContractObject` (from an object already parsed)
  and `DeclarativeError`. It imports no Node module, so it can go in a
  browser bundle.
- The command, from `./cli`: `runCli` and `CliResult`.

Each export has TSDoc, including `@throws` where it can throw. Your editor
shows it.

### Stability

The package is 0.x. The stable exports follow semantic versioning for 0.x: a
breaking change goes in a minor release and is marked `Breaking` in the
changelog. The experimental exports may change in any minor release.

The experimental exports:

`inferConfig`, `InferOptions`, `InferResult`, `InferredContract`,
`InferredFile`, `TextEdit`, `runCli` and `CliResult`.

Config inference and the in-process command work and are tested, but their
shape is not settled. `TextEdit` is the type of `Finding.fix.edit`, and no check
fills it yet. The `scaffold()` method of a `Contract` is experimental too: the
text it writes may change. The `markdown-contract` command, its flags and its output
formats are experimental in the same way.

## Runtimes and platforms

- **Runtimes:** Node.js 22 or later. ESM only. `./core` and
  `./declarative/compile` have no Node imports. A test checks their built
  import graphs. No test runs them in a browser.
- **Platforms:** Linux and macOS are supported and tested in CI. Windows is
  expected to work but is untested. Support for it is planned.

## How it compares

- **`@jackchuka/mdschema`** is a Go command that checks markdown structure
  against a YAML schema. It overlaps with the YAML contracts here. This
  package adds Zod checks on table cells and list items, rules in code, and a
  typed model of a valid document.
- **`remark-lint-frontmatter-schema`** checks frontmatter against a JSON
  Schema. It overlaps with the frontmatter plane only. It does not check
  sections or blocks.
- **markdownlint** and **remark-lint** check style: heading levels, list
  markers, line length. They do not know what a document of one type must
  contain. Use them alongside this package.

## Typed rows

The typed model reads table rows back with the output type of each declared
cell schema. A cell whose schema transforms its value, such as
`z.coerce.number()`, reads back as the transformed value; other columns stay
strings. `table()`, `section()`, `sections()` and `Infer` carry the cell
types, and `RowOf` computes the row type. The parse tree keeps the raw
strings. The typed values belong to the model of one `validate()` call, so
several contracts can validate one tree.

## Security

`.js` and `.mjs` configs run code when they load, and regular expressions in
contracts run on every document. Load only configs and contracts you trust.
See [SECURITY.md](./SECURITY.md).

## Development

The tests run on [Vitest](https://vitest.dev) under Node. From the package
folder, `pnpm test` builds `dist/` once, then runs the unit tests, the fixture
suites and `examples/`. The conformance suite
`packages/conformance/markdown-contract/suite.json`, which the Rust crate runs
too, holds the shared validation corpus (YAML contracts, documents and
expected findings) and the cases for `scaffold()`, the read helpers, the
finding views and the link-fragment selection. See [CONTRIBUTING.md](./CONTRIBUTING.md).

## Running from a checkout

To try a change to markdown-contract with the `markdown-contract` already on
your PATH, link a checkout of this package:

```sh
markdown-contract dev link ~/src/osdlc/packages/ts/markdown-contract   # every run now uses that checkout
markdown-contract dev status                                          # which code runs, and why
markdown-contract dev off                                             # back to the installed copy
```

`MARKDOWN_CONTRACT_HOME=<checkout> markdown-contract …` does the same for one
run. The checkout runs from source, so it needs the runtime and the installed
dependencies that
[`@osdlc/cli-tool`'s devlink](https://github.com/osdlc/osdlc/tree/main/packages/ts/cli-tool/devlink#readme)
names. The installed copy says which checkout it hands off to on stderr;
`MARKDOWN_CONTRACT_QUIET=1` silences that line. `dev` is a command word, so
`markdown-contract dev …` never reaches `validate`, `init` or `migrate`.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
