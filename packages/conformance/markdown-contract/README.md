# markdown-contract

Contracts for markdown documents: a contract states what a document type must
hold (frontmatter, heading sections, typed tables, lists and code blocks), and
validating a document against it gives a list of findings. This family covers
contracts written as YAML (`mcVersion: 2`), and the helpers both
implementations share: writing a starting document from a contract, reading the parse tree, viewing findings, and
selecting part of a note as an Obsidian link fragment does.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/markdown-contract` (reference) | TypeScript | `packages/ts/markdown-contract` |
| `markdown-contract` | Rust | `packages/rust/markdown-contract` |

`suite.json` holds the cases, in these sections. Each section's
`description` says what its `input` and `expect` hold.

- `validate`: each case gives a `contract` (the YAML text) and a `source`
  (the document, bytes as they are: line numbers in the findings depend on
  them), and its `expect.findings` lists every finding in engine order as
  `{ id, level, line?, section?, hint? }`. `line` is the 1-based line of the
  finding's position, `section` names the section the finding is about and
  `hint` is the text from a `description:`; each is left out when the
  finding has none. A case validates with the path `fixture.md`. Both runners
  compare every field of every finding. Message text, columns and `fix`
  edits are not compared.
- `scaffold`: each case gives a `contract`, and its `expect` holds the
  document written from it (`source`, compared byte for byte) and the
  `findings` of validating that document against the same contract, spelled
  as in `validate`: what is left for the author to fill in.
- The read helpers over the parse tree, each given a `source`:
  `find_section`, `sections_at`, `section_for_line`, `section_spans`,
  `blocks_of_kind` and `block_by_id` (a section as `{ name, line }`, a block
  as `{ kind, line }`), `code_block_lines` and `table_row_lines` (lines,
  sorted), and `raw_table_rows` (each table's cells split from its source
  lines).
- The views over findings: `format_finding` (the full and line styles and
  the location), `filter_findings` and `count_findings`.
- Selecting part of a note as a link fragment does, given a `body`:
  `atx_heading`, `select_fragment` and `select_heading_path`. A `range` is a
  pair of UTF-8 byte offsets into the body; the TypeScript runner converts
  its UTF-16 offsets.

Lines are 1-based and count lines of the whole source, frontmatter
included.

Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/markdown-contract build
pnpm --filter @osdlc/markdown-contract conformance:write
```

to write its `expect`. Never write that by hand. The generator imports the
package by name, so it loads the built `dist/`. A `validate` case's `name` is
the document's file name, such as `01-single-required-section.pass.md`, and
the TypeScript fixture modules find their documents and expected findings by
it. A case in another section is named after its section, as
`find_section: an exact name`.

## Not in the suite

- Fixtures that need custom `rule` or `docRule` functions, or `.refine()`.
  YAML cannot express them, so they are TypeScript-only. Their documents and
  expected findings are in `packages/ts/markdown-contract/tests/fixtures/ts-only/`.
- Reading a document into a typed model, inference, migration of `mcVersion: 1`
  contracts and the command-line tool. The crate has none of them.
- The presets (`LENIENT`, `STRICT`, `lenientBody`, `strictBody`,
  `optionalSection`) and `ContractError`. They build a contract or wrap
  findings, with no input and output of their own to compare; each
  implementation's unit tests check them.
- The byte ranges the crate gives every section and block, and its `DocTree`
  methods that select by heading or `^id`, which call the same selection
  as `select_fragment`. The TypeScript tree has no ranges.
- `blocks_of_kind` for a link reference definition (`definition`): the
  crate's tree has no block for one, so no case has one.
- Findings on documents that no case covers.
