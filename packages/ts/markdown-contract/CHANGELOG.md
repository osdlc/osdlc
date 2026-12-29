# @osdlc/markdown-contract

## [Unreleased]

## [0.12.1] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.12.0] - 2026-12-28

### Changed

- f01b944: `contract.scaffold()` writes a document to start from: the frontmatter keys the schema requires, the required sections in declared order, and a block for each content leaf. A value it cannot work out, such as one for a `pattern`, is `TODO`, and validating the document lists what is left to fill in. The Rust crate gains the same as `scaffold`, and the conformance suite holds both to the same text. The method is experimental.

  **Breaking:** `Contract` has a new required member, `scaffold`. Code that builds a `Contract` object by hand, such as a test double, must add it.
- Updated dependencies:
  - @osdlc/cli-tool@0.28.0

## [0.11.0] - 2026-12-27

### Changed

- e441c76: Select part of a note the way an Obsidian link fragment does: `selectFragment`, `selectHeading`, `selectHeadingPath` and `selectBlock`, their `*Range` forms with `BodyRange`, and `atxHeading` with `AtxHeading`, the Rust crate's `select` module in TypeScript. `blockById` finds the block bound to a `^id`. The conformance suite now checks these and the read helpers (`findSection`, `sectionsAt`, `sectionForLine`, `sectionSpans`, `blocksOfKind`, `codeBlockLines`, `tableRowLines`, `rawTableRow`, `rawTableRows`) and finding views (`formatFinding`, `findingLocation`, `filterFindings`, `countByLevel`, `hasErrors`) against the Rust crate, which gains them in 0.11.0.
- Updated dependencies:
  - @osdlc/markdown-link@0.13.0

## [0.10.4] - 2026-12-25

### Changed

- 28bdd2e: A `text/forbids` finding is on the line its phrase is on in these cases, where it was one or more lines too high:

  - after a hard line break in the same paragraph;
  - after an image or a footnote reference that starts the paragraph;
  - after a link with a line break in its parentheses;
  - in a later paragraph of a list item;
  - in a list item whose text starts on a line below its marker or its checkbox.

  The same holds for the paragraphs of a quote or a footnote definition. A line break written as `&#10;` no longer moves the finding a line down.

  `ListItem.raw` leaves out the task checkbox when it is on the line after the marker, as it does on the marker's line.
- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/gfm-table@0.5.3

### Security

- fd7f7a4: the installed command no longer hands off to the copy of this package in the `node_modules` of the repository you stand in, so a repository cannot choose which copy of the tool runs. To run the version a project pins, start the command there with `npx --no-install` or `pnpm exec`. `dev link` works as before.

## [0.10.3] - 2026-12-23

### Changed

- e2dc3b3: Fixes:

  - A source that starts with a byte order mark is read by the right offsets. `ListItem.raw`, a list's `marker`, `InlineSpan.raw`, `tree.body` and `splitFrontmatter().body` were one character off, and `rawTableRows` read the mark before a table on the first line as a cell.
  - A cell or `everyItem` schema that outputs `undefined` reads back as `undefined` in the typed model, not as the raw text.
  - A frontmatter finding on a key that YAML reads as a number, boolean or null, such as `2024:`, has its line, and `lineForPath` finds it.
  - Frontmatter of the wrong type gets one finding. A string where a list with `maxItems` belongs, or a list where a string with `minLength` belongs, was also reported as too large or too small.
  - A last row of a one-column table that ends in inline code, a link or emphasis, such as `` `^main` ``, is a row, not the table's anchor.
  - An id with no `/` that a rule chose, such as `contents`, sorts with the rules, unless it is a plane name such as `content`.
  - `markdown-contract init` and `inferConfig` no longer write a contract that rejects its own files when three or more files disagree on the order only as a group, when two spellings of a heading come in different places, when a heading comes back after another one, when a number is too large for `type: integer` or is `.nan` or `.inf`, when a value has a tag such as `!!binary`, or when a file's frontmatter is not a mapping. In the last case the frontmatter schema is left out, with a warning when another file has keys.
  - `init --meta`, `init` over several folders and `validate --path` escape glob characters in folder names. A folder such as `notes (old)` or `[draft]` matched no file, so it passed with nothing checked. Run `init` again on such a folder: its config has the old glob.
  - `init --meta` over several folders writes one config that covers each of them. It wrote only the first folder's contracts, with globs that did not name the folder, so `validate` checked nothing and passed. `init --meta --depth 0` writes the `markdown-contract.yaml` config too.
  - `migrate` drops `int: false`, `optional: false` and `repeatable: false`, the version 1 defaults, instead of refusing the file. It writes out YAML aliases of single values (`strict: *t` was dropped without a word), and a field that is an alias of an optional one stays optional. It keeps a comment beside a value it changes, and warns with the text of a comment it drops with its key.
  - The SARIF report percent-encodes file paths, since `artifactLocation.uri` is a URI.
  - A YAML contract key such as `constructor`, a `format: toString` and a `required: [toString]` that is not declared get the usual error.

  The `validate` help now says that the default config file is looked for in the current folder, and the docs say when a finding has no `pos` and which leaves type a list's items and a table's rows.

## 0.10.2

### Patch Changes

- Updated dependencies [04325d0]
  - @osdlc/cli-tool@0.26.0

## 0.10.1

### Patch Changes

- Updated dependencies [323f422]
  - @osdlc/cli-tool@0.25.0

## 0.10.0

### Minor Changes

- eb55f04: New grammar builder `anyOrder(members, { description })` declares sections that fill one position of a level in any order among themselves, each at most once ([osdlc/osdlc#1226](https://github.com/osdlc/osdlc/issues/1226)). A member is a heading name, a `section(...)` with its own options, or an `optional(section(...))`, which may be absent; a plain member is required. A member that appears a second time gives `structure/duplicate-section` on the repeat, and a missing required member gives `structure/section-missing`. Under `order: 'strict'` and `'recognized-relative'` the group as a whole keeps its declared place, so a member after a later section is `structure/section-order`; under strict order the members are adjacent slots, so with `allowUnknown: false` an undeclared section between two of them is `structure/section-unknown`, also when a `gap()` follows the group and a required member has no section yet. The group's `description` is the hint for a member that has none of its own. The typed model reads each member back as if it were declared at the level. A repeatable member, an empty group, or a `oneOf`, `gap` or `anyOrder` as a member throws `ContractBuildError` with the id `contract/any-order-member`. `AnyOrderMember` admits only those three forms, so an optional `oneOf`, `gap` or group as a member is a type error. `optional()` now returns `OptionalSpec<S>`, which keeps the type of the spec it wraps, and `optional(anyOrder(...))` makes every member optional. The new types are `AnyOrderSpec` and `AnyOrderMember`.
  
  In YAML the group is a body node `anyOrder:` holding a list of `section` nodes. A member's `minContains: 0` makes it optional; a `maxContains` other than 1 or a `minContains` above 1 is a load error. A body node's error messages now list `anyOrder` among the node kinds. The Rust crate `markdown-contract` gains the same node and the builders `any_order` and `any_order_with`.
- eb55f04: A section can refuse blocks that its content leaves do not read ([#1233](https://github.com/osdlc/osdlc/issues/1233)). With `extraBlocks: 'error'` on `section()` or `oneOf()` (`extraBlocks: error` on a YAML `section` or `oneOf` node), each such block is a `structure/extra-block` finding on its own line: with one leaf, every block other than the first table, list, code block or paragraph, before it or after it; with a `content` record, every block without one of its anchors; with no `content`, every block. HTML, thematic breaks and link or footnote definitions are never extra. The default, `'ignore'`, keeps today's behaviour, where prose or a second list after a list leaf is not read.
- eb55f04: A content leaf can select a labelled part of its section ([osdlc/osdlc#1235](https://github.com/osdlc/osdlc/issues/1235)). With `label` on `table`, `list` or `code` (or `maxWords(n, { label })`), the leaf reads the first table, list, code block or paragraph after the section's first paragraph that starts with the label, instead of the block with its record key's `^anchor` or the section's first block of those kinds. The paragraph and the label are compared trimmed, without a trailing `:`, ignoring case, so `label: 'Sources read'` matches the paragraph `Sources read:` or `**Sources read**`. When the paragraph goes on after the label's `:`, as `Searches that returned nothing: None.` does, the leaf reads the rest (`None.`) as a paragraph on that line if it takes a paragraph there: a `maxWords` leaf always does, and a `list` or `table` leaf when its `orNone` accepts the rest. Otherwise, as for `Sources read: listed below.`, the rest is part of the label and the leaf reads the next block. The label paragraph of another leaf in the same `content` record ends the search, so a part left empty gets `structure/block-missing` on its label instead of reading the next part's label. With no paragraph that has the label, or no block for the leaf after it, the section gets `structure/block-missing`, and a block of the wrong kind is `structure/block-kind`. Under `extraBlocks: 'error'` the label paragraph and the block it selects are not extra. In a `content` record the key still names the entry, and a table entry is still the typed model's field of that name. In YAML, `label` sits inside the `table:`, `list:` or `code:` leaf. `label` and `orNone` sit on the `LeafSpec` itself, typed by the new `BlockSelect`, not on its `config`. A label that is empty once read, such as `:`, throws `ContractBuildError` with the id `contract/leaf-label`, and is a load error in YAML. The Rust crate `markdown-contract` gains the same, as `LeafSpec::label` and `LeafSpec::labelled`, which panics on such a label, and `orNone` there is `LeafSpec::or_none`.
- eb55f04: A list keeps what its author wrote ([#1232](https://github.com/osdlc/osdlc/issues/1232)). A `list` block has a `marker`: the bullet of an unordered list (`-`, `*`, `+`) or the delimiter of an ordered one (`.`, `)`). Each `ListItem` has `raw`, its source after the marker and task checkbox, with inline markup, inline HTML, nested lists and every paragraph as written, and `items`, the items of the lists nested in it. `text` is unchanged. The README shows how to read a whole section's source through `DocTree.source` and `sectionSpans`.
  
  **Breaking:** `raw` and `items` are required, so a `ListItem` built by hand needs them, and a `list` block built by hand needs `marker`.
- eb55f04: A `list` or `table` leaf can accept a paragraph that says the section is empty ([#1234](https://github.com/osdlc/osdlc/issues/1234)). With `orNone: true`, a paragraph `None.` (trimmed, one trailing `.` removed, trimmed again, compared without case, so `None .` counts too) satisfies the leaf: no `structure/block-kind`, no item, row or column checks, and the typed model reads it as a list with no items or a table with no rows. `orNone: ['None', 'N/A']` sets the words. It works on a single leaf and on an anchored leaf in a `content` record, and in YAML inside the `list:` or `table:` leaf (`orNone: true` or `orNone: [None, N/A]`). Any other paragraph is still `structure/block-kind`. An empty list of words, or a word that is empty once read that way (such as `''` or `' . '`, which would match a paragraph holding only an image), throws `ContractBuildError` with the id `contract/leaf-or-none`, and is a load error in YAML; the Rust builder `LeafSpec::or_none` panics on the same.
- eb55f04: A section's `blocks` now hold every top-level node under its heading (but a paragraph that is only a `^id`, whose id binds as before), not only tables, lists, code blocks and paragraphs ([#1231](https://github.com/osdlc/osdlc/issues/1231)). A block quote is a `quote` block with the text of its paragraphs and each paragraph with its line (`paragraphs`), an HTML block (a comment, for example) is an `html` block with its source, and a thematic break, a link reference definition and a footnote definition each have a block too. Their kinds are `OtherBlockKind`; `BlockKind` stays the kinds a content leaf can name. A leaf without an anchor checks the section's first block of a leaf kind, so a comment or a quote before a list does not hide it, and the new blocks never carry an `^anchor`. An image alone in a paragraph was already a `paragraph` block with empty text, and still is.
  
  **Breaking:** `requires` and `forbids` (and the YAML `requires:` and `forbids:`) now read the text of block quotes, each paragraph on its own line, and `textRule` (the YAML `requires:` and `forbids:` on `body:`) also reads footnote definitions the same way. A document with a forbidden phrase in a quote, such as `> None`, now gets a `text/forbids` finding, and a phrase a `requires` asks for now counts when it is only in a quote, or, for a document-wide rule, only in a footnote. A section's `requires` and `forbids` do not read footnote definitions, which are usually written at the end of the document and would otherwise all land in its last section. HTML, thematic breaks and link reference definitions are still not read. Code that switches over `BlockNode['kind']` must handle the new kinds.

## 0.9.0

### Minor Changes

- c05a550: A new entry, `@osdlc/markdown-contract/declarative/compile`, compiles a YAML contract without reading files ([#1223](https://github.com/osdlc/osdlc/issues/1223)). It exports `loadContract` (from YAML text), `compileContractObject` (from an object already parsed) and `DeclarativeError`, and imports no Node module, so a browser bundle can compile a contract it holds as data. `./declarative` still exports the same functions.
- c05a550: `DocTree` has a new `source` field: the whole text it was parsed from, frontmatter included ([#1224](https://github.com/osdlc/osdlc/issues/1224)). Positions count lines of `source`, not of `body`, so a `docRule` that wants section lines can now call `sectionSpans(tree.root, tree.source.split('\n').length)`. Before, a rule had only `body`, whose line count is short by the frontmatter, and got spans that ended before they started. A `DocTree` built by hand needs the field.
- c05a550: A structure finding names the section it is about in a new `section` field ([#1225](https://github.com/osdlc/osdlc/issues/1225)): the heading in the document, or for `structure/section-missing` the missing section's first declared name. A rule can set it too: `ctx.finding` takes it, and its argument type is exported as `FindingInput`.
  
  **Breaking:** `structure/section-missing` no longer has a `pos`. It pointed at the first heading of the level, which had nothing to do with the missing section. With no `pos` the finding sorts first, as line 0, like other findings about the whole document.
- c05a550: **Breaking:** an undeclared section under `allowUnknown: false` (`additionalSections: false` in YAML) is now `structure/section-unknown`, not `structure/section-order` ([#1227](https://github.com/osdlc/osdlc/issues/1227)). `structure/section-order` now means only a declared section out of its declared order, so a caller can tell the two apart. A filter on `structure/section-order` that meant to catch undeclared sections must add the new id.

### Patch Changes

- c05a550: Strict order now reports two required sections in swapped order when an absent optional section is declared before them ([#1222](https://github.com/osdlc/osdlc/issues/1222)). A section that jumps ahead records every required section it passes, and is reported as out of order when one of them comes later. A required section that is simply absent is now only `structure/section-missing`, without an extra `structure/section-order` on the section after it.

## 0.8.3

### Patch Changes

- 6e9201e: The exit 1 line in `--help --full` ends with "or any other failure" for wayfinder's `clean` and `query` and markdown-contract's two commands that word it, since any thrown error also exits 1. With `@osdlc/cli-tool`'s shared-code wording, that line replaces the shared one instead of sitting beside it.
- Updated dependencies [258b109]
  - @osdlc/cli-tool@0.24.0

## 0.8.2

### Patch Changes

- Updated dependencies [f65f8b3]
  - @osdlc/cli-tool@0.23.0

## 0.8.1

### Patch Changes

- Updated dependencies [0b3fbfa]
  - @osdlc/cli-tool@0.22.0

## 0.8.0

### Minor Changes

- 7e73cec: The `markdown-contract` CLI is built on `@osdlc/cli-tool`'s command model instead of dispatching `argv[0]` by hand. Command output and `runCli` are unchanged, and so are exit codes, except for two command lines that used to work and now exit 2:
  
  - `--version` after a command name: `markdown-contract validate --version` printed the version and exited 0; it now fails with `unknown option '--version'`. Use `markdown-contract --version`.
  - A flag and its value before the command name: `markdown-contract --format json validate docs` ran `validate`; it now fails with `unknown command 'json'`, because the first word that is not a flag is read as the command. Put flags after the command name (`markdown-contract validate --format json docs`).
  
  Usage errors no longer print the full usage text. A flag from another command now fails with the parser's `unknown option '--x'` and an unknown command with `unknown command 'x'`, and `--help` is generated per command (`markdown-contract validate --help`). New: `help` and `schema` commands.

## 0.7.10

### Patch Changes

- Updated dependencies [976bbee]
- Updated dependencies [976bbee]
- Updated dependencies [03e5690]
  - @osdlc/cli-tool@0.21.0
  - @osdlc/gfm-table@0.5.1

## 0.7.9

### Patch Changes

- Updated dependencies [acf57e6]
  - @osdlc/cli-tool@0.20.0

## 0.7.8

### Patch Changes

- Updated dependencies [55b4303]
  - @osdlc/cli-tool@0.19.0

## 0.7.7

### Patch Changes

- Updated dependencies [0703abd]
  - @osdlc/cli-tool@0.18.0

## 0.7.6

### Patch Changes

- Updated dependencies [25c1c72]
  - @osdlc/cli-tool@0.17.0

## 0.7.5

### Patch Changes

- Updated dependencies [f3a4945]
  - @osdlc/gfm-table@0.5.0

## 0.7.4

### Patch Changes

- Updated dependencies [41439a6]
  - @osdlc/cli-tool@0.16.0

## 0.7.3

### Patch Changes

- Updated dependencies [a3ef86d]
  - @osdlc/cli-tool@0.15.0

## 0.7.2

### Patch Changes

- 84651dd: Under strict order, an undeclared section no longer makes a later optional section, or a repeat of a filled repeatable section, `structure/section-order`. Since 0.5.0, an undeclared section allowed by `allowUnknown: true` moved the order check past the optional sections after it, with or without a `gap()` ahead. A document such as `A B X D` (with `D` optional and `X` undeclared) reported `D` as out of order. Now a declared section for a slot that undeclared sections skipped sends the check back to where they started, unless a declared section has filled a slot since. Under `allowUnknown: true`, a gap no longer counts those undeclared sections. With `allowUnknown: false` the undeclared section is still reported, and the declared section after it is no longer reported, unless a gap took the undeclared section: it then had to be in the gap, so the declared section after it is out of order, as before.
- Updated dependencies [9948d90]
  - @osdlc/cli-tool@0.14.0

## 0.7.1

### Patch Changes

- dd2265e: `markdown-contract --where` shows the version on its first line, as the other CLIs do.
- Updated dependencies [14d4351]
- Updated dependencies [dd2265e]
  - @osdlc/cli-tool@0.13.0

## 0.7.0

### Minor Changes

- 0336626: `markdown-contract dev` runs the tool from a development checkout: `dev link <checkout>` makes the installed command run that checkout's source, `dev status` says which code runs, and `dev off` goes back. `MARKDOWN_CONTRACT_HOME` does the same for one run. `@osdlc/cli-tool` is now a dependency, and the bin is `bin/markdown-contract.js`, which loads `dist/cli/bin.js`.

## 0.6.0

### Minor Changes

- bb61f10: `--version` prints the package version and exits 0.

## 0.5.0

### Minor Changes

- b835ae4: Empty or comment-only frontmatter now reports the missing required keys. A `^word` at the end of inline code is no longer read as an anchor, and a standalone anchor after a blockquote binds to its section. The typed model binds a `oneOf` or repeatable slot under each heading it matched, and finds a content-record table by its record key rather than by the leaf's `anchor` option, as the structure and content checks already did. Under strict order, a section whose slot the walk already passed (an optional slot skipped for a later section, or a repeatable slot a later section closed) is now `structure/section-order`; before, it passed silently.
  **Breaking:** `forbids` and text-rule findings now carry a line but no `column`, since the column they carried was wrong.
  An invalid regex in a declarative contract is a `DeclarativeError`, and `nullable: false` migrates.
  `init` output changes: object-valued frontmatter fields get nested object schemas (a mixed-type field is left out, and its parent no longer sets `additionalProperties: false`), contract names stay unique across folders (`-2`, `-3`), and several roots get include globs routed to each root.
  `validate` exits 2 for a path that is a file, and for a `--path` that is missing, not a folder, or outside the current folder; before, these passed with nothing checked. Integer flags accept only plain integers (`' 3 '` and `1e1` are refused).
  The structure check, the content check and the typed model now share one slot resolver, so they bind the same section to the same slot and the same block to each leaf. A heading that two slots name is content-checked against the first slot only, as the structure check binds it. In the typed model, a second spelling of a filled `oneOf` or alias set no longer gets a key of its own (it is a `structure/duplicate-section`; `.section(name)` still finds it), and a section whose `content` is one `table(...)` leaf promotes to the table the content check validated, its first block: it promotes when other tables follow, and no longer promotes to a later table when the first block is not one.
  `requires`, `forbids` and `textRule` in code and the YAML `requires:` and `forbids:` keys now apply one count-bound check. A `forbids` entry with a negative `max` throws `ContractBuildError` (`contract/text-count-bound`) in code, as it is refused in YAML. A YAML `forbids` entry is no longer refused for a `min` above its `max`, since `min` is ignored on a `forbids` entry, and a YAML `requires` entry whose bound means absence is refused with the code builder's message. A NaN `max` (YAML `.nan`) is still accepted in TS and Rust alike, and when the build-time bound check meets a NaN `min` on a `requires` entry it now uses the default minimum 1 in TS, as it already did in Rust (so `min: .nan, max: 0` is refused on both sides). Validation still compares counts against the NaN, so such an entry never reports a miss.

### Patch Changes

- Updated dependencies [b835ae4]
  - @osdlc/gfm-table@0.4.0

## 0.4.1

### Patch Changes

- 255e2a4: A `forbids` hit (from `forbids` or `textRule`) inside a fenced code block is now reported on its own line. Before, the text of a fenced block was placed from the fence line, so each hit was reported one line too high. Indented code blocks were already right.

## 0.4.0

### Minor Changes

- b9df2d4: Add `extractVaultRefs(text)` and the `VaultRef` type, exported from `@osdlc/markdown-contract` and `@osdlc/markdown-contract/core`. `extractVaultRefs` finds every `[[wikilink]]` and `![[transclusion]]` in flattened text, in document order, and splits each into its `target`, `alias` and `fragment`. `[[Note#^block-id]]` gives the fragment `^block-id`. The text between the brackets cannot contain `[`, and one backslash before a bracket, as `remark-stringify` writes it, is accepted. The search runs in linear time. `parse()` still leaves these references as text in the tree, so pass it text such as `SectionView.text('all')`.

## 0.3.2

### Patch Changes

- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
  - @osdlc/gfm-table@0.3.1

## 0.3.1

### Patch Changes

- 4fee464: `inferConfig` and `markdown-contract init` skip `.git` and `node_modules` folders, as `runCorpus` and `validate` already do. Before, they read `.md` files under those folders and inferred contracts from them.

## 0.3.0

### Minor Changes

- c9f7022: The first release of `@osdlc/markdown-contract` on npm. Contracts for markdown documents. A contract states what a document of one type must hold: frontmatter fields checked by a Zod schema, a grammar over its heading sections, and typed blocks (tables, lists, code, paragraphs) inside them. One parse checks the document and returns findings with line numbers. A document that passes reads back as a typed model. Contracts can be written in TypeScript or in YAML. A runner and the `markdown-contract` command check a folder of documents against a config that maps globs to contracts.
  
  - Four entry points. `@osdlc/markdown-contract/core` holds the parser, the contract builders, the typed model and the read helpers, and imports no Node module. `@osdlc/markdown-contract` adds the folder runner (`runCorpus`, `defineConfig`, `CorpusConfig` and `RunStats`). `/declarative` loads YAML contracts and configs. `/cli` exports `runCli` and `CliResult`; importing it runs nothing.
  - The typed model's `frontmatter` is the output of the contract's schema, so transforms, defaults and `trim()` apply. A repeatable section is checked on every occurrence. Parsed cell and item values belong to one `validate()` call, so several contracts can validate one parse tree.
  - Frontmatter that is not valid YAML (a duplicate key, broken syntax, an undefined alias) gives a `frontmatter/yaml` finding. `parse` and `validate` do not throw on it.
  - `ContractBuildError` is exported. The builders throw it for a malformed contract, and it carries an `id`.
  - The `markdown-contract` command writes all of its output before it exits, also when the output goes to a pipe and is larger than 64 KB. It runs when it is called through a symlink, as `node_modules/.bin` and `npx` call it. Each command takes only its own flags, and `validate` takes one path; anything else exits with 2.
  - `markdown-contract migrate <file>... [--write]` rewrites version 1 YAML contracts and configs as version 2. It loads each result before it prints or writes it, and a result that version 2 cannot load is reported and left alone. A file that is already version 2 is skipped without an error.
  - `lenientBody` and `strictBody` type the body, as `sections()` does.
  - Stability tiers. `inferConfig`, `InferOptions`, `InferResult`, `InferredContract`, `InferredFile`, `TextEdit`, `runCli` and `CliResult` are tagged `@experimental` and may change in a minor release. Everything else is stable for 0.x.
  - TSDoc on every export, with `@throws` where a function can throw. Runnable examples for every export, a test of the exports, and a README.
  - Node.js 22 or later is supported (`engines.node`). Linux and macOS are supported; Windows is expected to work but is untested.
  - The shared validation corpus (documents, YAML contracts and expected findings) is in the package's `corpus/` folder in the repository. It is not published to npm.
  
  Known limit: `requires`, `forbids` and `textRule` read the text of paragraphs, list items, table cells and code blocks. They do not read blockquotes, nested list items, heading text or raw HTML.
  
  Changes from the previous package, `markdown-contract`, for anyone who used its 0.2.x builds:
  
  - YAML contracts and configs must declare `mcVersion: 2`. Loading a file with `mcVersion: 1` throws a `DeclarativeError` that names `markdown-contract migrate --write <file>`.
  - `compileContractObject(raw)` drops its `mcVersion` argument and always compiles version 2. It rejects an `mcVersion` other than 2 in the object.
  - `zod` is a peer dependency (`^4`). Signatures take zod's own `ZodType`; the package no longer exports its own `ZodType`, and `LeafSpec` has no `schema` field.
  - `runCorpus` drops its `format` option. Format findings with `formatFinding`, or run the command with `--format`. It does not enter `.git` or `node_modules` folders.
  - `parse()` applies the micromark syntax extensions passed in `extensions`. `MicromarkExtension` is micromark's own `Extension` type.
  - The `./cli/run` entry point is removed. Import `runCli` from `./cli`.
  - `BlockNode` has no `typed()`, `typedItem()`, `setTyped()` or `setTypedItem()`. Read transformed cell and item values from the typed model.
  - `init` and `inferConfig` have no `--infer-bounds` flag or `inferBounds` option. Neither did anything. They stop and name the file when its frontmatter is not valid YAML.
  - These exports are removed from the package root: `VERSION`; the internal functions `buildModel`, `buildTextFindings`, `matchText`, `synthesizeTextId`, `read`, `validate`, `finding` and `notImplemented` (use `Contract.validate` and `Contract.read`); and the internal types `TextFindingInput`, `TextFindingKind`, `TextKind`, `TextMatchResult`, `UnionToIntersection`, `SectionValueBase`, `BodyEntry` and `NamesTupleOf`. `DeclarativeDoc` is removed from `./declarative`.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.2.5] - 2026-07-16 (unpublished)

#### Changed

- `inferConfig` and the `init` command write `mcVersion: 2` contracts: an object schema with a
  `required` list built from field presence, `integer`, `items` and `[T, "null"]` spellings,
  `additionalSections`, and occurrence counts for repeated sections.

### [0.2.4] - 2026-07-16 (unpublished)

#### Added

- YAML contracts version 2 (`mcVersion: 2`), beside version 1. Frontmatter schemas use a subset of
  JSON Schema 2020-12: `properties`, `required`, `additionalProperties`, `minLength`, `maximum`,
  `items`, `integer`, `[T, "null"]` unions, composable `format` and `const`. Fields are optional
  unless listed in `required`. Unknown keys and keys outside the subset are rejected, with a
  suggestion for a likely misspelling and a hint for version 1 spellings.
- Version 2 body grammar: `additionalSections`, `minContains` and `maxContains` for repeated
  sections, nested sections, and `items` for list leaves.
- `description` on schema nodes, sections, leaves, levels and the contract root.
- `Finding.hint`: an optional hint that carries the nearest `description`. The human output prints
  it on an indented line; SARIF output puts it in `properties.hint`. Contracts without a
  description produce the same findings as before.

### [0.2.3] - 2026-07-04 (unpublished)

#### Added

- Repeatable sections. `section(name, { repeatable: true, min, max })` lets a heading appear more
  than once at one level. The typed model reads the occurrences back as an array. A count outside
  `min` and `max` gives a `structure/repeat-count` finding.
- `repeatable`, `min` and `max` on sections in YAML contracts. `inferConfig` detects repeated
  sections.

### [0.2.2] - 2026-07-04 (unpublished)

#### Added

- `list({ everyItem })` keeps the output of an item schema that transforms its value. The typed
  model reads the list back as typed items. Items without a transform stay strings.

### [0.2.1] - 2026-07-03 (unpublished)

#### Fixed

- `init <dir>` writes the config and contracts under `<dir>` by default, so `init <dir> --check`
  finds them from any working directory. With more than one root it writes to the working
  directory and prints a warning that suggests `--out`.

### [0.2.0] - 2026-07-03 (unpublished)

#### Changed

- Breaking: the typed model reads table rows back with the output type of each declared cell
  schema. A cell whose schema transforms its value reads back as the transformed value; other
  columns stay strings. `table()`, `section()`, `sections()` and `Infer` carry the cell types, and
  `RowOf` computes the row type. Code that relied on every row being `Record<string, string>`, or
  that passed explicit type arguments to these functions, must be updated.

### [0.1.27] - 2026-07-03 (unpublished)

#### Added

- `cellPos(row, col)` on table blocks: the source position of one cell's content.
- `inlineSpans()` on paragraph blocks and `inlineSpans(row, col)` on table blocks: the source
  positions of inline code spans.

### [0.1.26] - 2026-07-02 (unpublished)

#### Added

- `./cli/run` entry point: `runCli` without the program entry, for callers that must not run the
  command on import.

### [0.1.25] - 2026-07-02 (unpublished)

#### Added

- Table blocks keep the output of cell schemas that transform their value, read with
  `typed(row, col)`.

### [0.1.24] - 2026-07-02 (unpublished)

#### Added

- `./cli` entry point: `runCli(argv)` runs the `markdown-contract` command and returns its exit
  code, standard output and standard error instead of printing them.

### [0.1.23] - 2026-07-02 (unpublished)

#### Added

- `table()` keeps the type of its `cells` map in its return type, ready for typed rows.

### [0.1.22] - 2026-07-01 (unpublished)

#### Added

- `splitFrontmatter(text)`: splits a document into its frontmatter and body without a full parse.
- `DocTree.body`: the document text after the frontmatter.

### [0.1.21] - 2026-07-01 (unpublished)

#### Added

- Read helpers over the parse tree: `findSection`, `sectionsAt`, `sectionForLine`, `sectionSpans`,
  `blocksOfKind`, `codeBlockLines`, `tableRowLines`, `rawTableRows` and `rawTableRow`.
- Finding helpers: `findingLocation`, `formatFinding`, `filterFindings`, `hasErrors` and
  `countByLevel`.
- Presets: `LENIENT`, `STRICT`, `lenientBody`, `strictBody` and `optionalSection`.

### [0.1.20] - 2026-06-30 (unpublished)

#### Changed

- A `docRule` function receives the parse tree as its third argument, so a whole-document check
  can report exact lines.

### [0.1.19] - 2026-06-30 (unpublished)

#### Added

- `requires` and `forbids` in YAML contracts.

### [0.1.18] - 2026-06-30 (unpublished)

#### Added

- Text checks: `requires` and `forbids` on a section, and `textRule` over the whole document. Each
  check matches a phrase or a regular expression, with optional case folding, whitespace
  normalising and count bounds, and reports `text/*` findings.

### [0.1.17] - 2026-06-29 (unpublished)

#### Added

- `runCorpus` returns `stats`: files scanned, matched and unmatched, and the count matched by each
  rule. A config rule may carry a `name`.
- The `validate` command prints a run summary above the findings in human output. JSON and SARIF
  output and exit codes are unchanged.

### [0.1.16] - 2026-06-28 (unpublished)

#### Fixed

- `TextMatchSpec` is declared once. Two declarations made the build fail. Its `level` accepts
  `error` or `warn`.

### [0.1.15] - 2026-06-28 (unpublished)

#### Added

- The text matcher behind the text checks, and the `text/*` finding area.

### [0.1.14] - 2026-06-28 (unpublished)

#### Added

- `requires`, `forbids` and `textRule` builders, not yet wired to the engine.

### [0.1.13] - 2026-06-27 (unpublished)

#### Fixed

- `inferConfig` infers a nullable schema for frontmatter fields that hold `null`, so the inferred
  config passes its own check.
- `inferConfig` merges headings whose spellings differ only in case into one section with aliases,
  instead of crashing. If both spellings appear in one document, it stops with an error that names
  the file.

### [0.1.12] - 2026-06-27 (unpublished)

#### Added

- `inferConfig` options and `init` flags `--max-const-len` (default 64) and `--min-const-examples`
  (default 3). A long string or a value seen in too few documents is no longer pinned as a
  constant.

### [0.1.11] - 2026-06-26 (unpublished)

#### Added

- The `init` command: infers a config and contracts from a folder of documents, checks the result
  against the folder, and writes it. `--check` compares an existing config with the folder.
- `inferConfig` groups documents by folder into one contract per group.

### [0.1.10] - 2026-06-26 (unpublished)

#### Added

- `inferConfig` infers frontmatter field types: constants, enums, formats, numbers and booleans.

### [0.1.9] - 2026-06-26 (unpublished)

#### Added

- `inferConfig` infers one contract for a set of documents.

### [0.1.8] - 2026-06-26 (unpublished)

#### Added

- The `inferConfig` API and its option and result types, not yet implemented.

### [0.1.7] - 2026-06-25 (unpublished)

#### Fixed

- Frontmatter finding messages name the field, for example "frontmatter field 'id' is required",
  instead of repeating the schema library's generic message.

### [0.1.6] - 2026-06-23 (unpublished)

#### Added

- `validate --glob`, `--include` and `--exclude` limit which files a run checks.

### [0.1.5] - 2026-06-23 (unpublished)

#### Added

- `validate --contract` checks files against one contract, or against inline glob and contract
  pairs, without a config file.

### [0.1.4] - 2026-06-23 (unpublished)

#### Added

- More `format` values in YAML schemas: those that both Zod and JSON Schema support.

### [0.1.3] - 2026-06-23 (unpublished)

#### Added

- `loadConfig` and `loadConfigFile`: a YAML config that maps globs to contracts. The CLI accepts a
  `.yaml` config.

### [0.1.2] - 2026-06-23 (unpublished)

#### Added

- YAML contracts describe the body grammar and the content leaves. `loadContract` and
  `loadContractFile` return a full `Contract`.

### [0.1.1] - 2026-06-23 (unpublished)

#### Added

- `./declarative` entry point: a YAML contract loader whose frontmatter schema compiles to Zod.

### [0.1.0] - 2026-06-21 (unpublished)

#### Added

- `parse()`: one parse of a markdown document into frontmatter, a tree of heading sections and
  typed blocks with source positions.
- `contract()`, `sections()`, `section()`, `optional()`, `oneOf()`, `gap()`, `rule()` and
  `docRule()`: a contract from a frontmatter schema, a body grammar and rules.
- Content leaves `table()`, `list()`, `code()` and `maxWords()`.
- `Contract.validate()` returns findings; `Contract.read()` returns the typed model, and `Infer`
  gives its type.
- `runCorpus()` and `defineConfig()`: check a folder of documents against a config.
- The `markdown-contract validate` command, with human, JSON and SARIF output.
