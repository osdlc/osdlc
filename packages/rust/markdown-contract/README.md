# markdown-contract

Say what a markdown document of a given type must contain, and check it, for Rust.

Markdown files are used as data: notes, planning docs, decision records,
runbooks. People edit them by hand, so they drift from the shape the tools
that read them expect. A required section goes missing, a table loses a
column, a frontmatter field has the wrong type.

A **contract** states what one type of document must hold: a schema for the
frontmatter, a grammar over its heading sections, and typed blocks (tables,
lists, code, paragraphs) inside them. One parse checks the document and
returns findings, each with a finding id, a level and a line number.

- `load_contract` compiles a YAML contract (`mcVersion: 2`) and `validate`
  checks a document against it. `validate` does not fail on a bad document; it
  returns the findings, sorted by line.
- A contract can also be built in code with `Contract` and the builders
  `section`, `sections`, `optional`, `one_of`, `any_order`, `gap` and `rule`,
  and the shorthands `LENIENT`, `STRICT`, `lenient_body`, `strict_body`,
  `optional_section` and `optional_section_with`.
  `any_order` (an `anyOrder:` node in YAML) declares sections that fill one
  position in any order among themselves, each at most once; a repeat is
  `structure/duplicate-section`. Like the TypeScript `anyOrder()`, which
  throws, it panics on a member that is not a section or an optional section,
  or that is repeatable.
- A content leaf reads one block of its section: the first, the one with
  its `^anchor`, or, with `label` (`LeafSpec::label`, set with
  `LeafSpec::labelled`), the block after the paragraph that starts with the
  label, such as `Sources read:`; another leaf's label paragraph ends the
  search. When that paragraph goes on after the label's `:`
  (`Searches: None.`), the leaf reads the rest if it takes a paragraph there
  (a paragraph leaf, or a list or table leaf whose `or_none` accepts it), and
  the next block otherwise. `labelled` panics
  on a label that is empty once trimmed and its `:` removed, as the
  TypeScript builders throw `contract/leaf-label`. `extraBlocks: error` on a
  section (`SectionOpts::extra_blocks` set to `ExtraBlocks::Error`) reports
  every other block as `structure/extra-block`, except HTML, thematic breaks
  and footnote definitions. `orNone` on a list or table
  leaf (`LeafSpec::or_none`, set with the builder of the same name) accepts a
  paragraph such as `None.` in place of the block. The builder panics on an
  empty list of words or a word that is empty once trimmed and its `.`
  removed, as the TypeScript builders throw `contract/leaf-or-none`.
- `scaffold` writes a document to start from: the frontmatter keys, sections
  and blocks a contract asks for.
- `load_config` and `run_corpus` route the files of a folder to contracts by
  glob and return the findings and an exit code (0 when no finding has level
  `error`, 1 otherwise).
- `parse_document` gives the document tree the checks read. Every section
  and block carries its byte range in the body. Every top-level node is a
  block except a heading, a paragraph that is only a `^id` (its id binds to
  the block before it or the section) and a link reference definition (see
  [Parity with the TypeScript package](#parity-with-the-typescript-package)).
- The tree has read helpers: find a section by name, map a line to its
  section, list a section's body lines, its blocks of one kind, the lines of
  code and table rows, and a table's cells as written. Findings have views:
  a location, a one-line format, a filter by area or id, counts by level,
  and `ContractError` to return them as an error.
- `select` picks part of a note the way an Obsidian link fragment does:
  `#Heading`, `#Parent#Child` and `#^block-id`.
- The crate never changes the documents it checks.

This is the Rust twin of the npm package
[`@osdlc/markdown-contract`](https://www.npmjs.com/package/@osdlc/markdown-contract).
It reads the same YAML contracts. A shared conformance suite checks that both give the
same findings; see [Parity with the TypeScript package](#parity-with-the-typescript-package)
for exactly what it checks.

## Install

```sh
cargo add markdown-contract
```

### Cargo features

- `native` (on by default): the code that reads files. `load_contract_file`,
  `load_config_file`, `walk_dir` and `run_corpus_dir`. Without it the crate
  does no I/O: every function takes strings. Build with
  `default-features = false` for `wasm32-unknown-unknown`:

  ```toml
  markdown-contract = { version = "0.11", default-features = false }
  ```

## Quick start

```rust
use markdown_contract::{FindingLevel, load_contract, validate};

let contract = load_contract("\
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
")?;

let document = "---\nstatus: done\n---\n\n## Context\n\nConfig is checked by hand.\n";
let findings = validate(document, &contract, "decisions/zod.md");

// `status: done` is not in the enum, and the Decision section is missing. A missing
// section has no line, so its finding sorts first, and names the section it is about.
assert_eq!(findings.len(), 2);
assert_eq!(findings[0].id, "structure/section-missing");
assert_eq!(findings[0].section.as_deref(), Some("Decision"));
assert_eq!(findings[0].pos, None);
assert_eq!(findings[1].id, "frontmatter/enum");
assert_eq!(findings[1].pos.map(|p| p.line), Some(2));
assert!(findings.iter().all(|f| f.level == FindingLevel::Error));
# Ok::<(), markdown_contract::DeclarativeError>(())
```

`examples/validate.rs` is the same program with printed output. Run it with
`cargo run --example validate`.

### Shorthands

`LENIENT` (any order, undeclared sections allowed) and `STRICT` (declared
order, no undeclared sections) are the two usual `LevelOpts`.
`lenient_body(specs)` and `strict_body(specs)` are `sections` with one of
them, and `optional_section(name)` is `optional(section(name))`:

```rust
use markdown_contract::{Contract, optional_section, section, strict_body, validate};

let contract = Contract::new().body(strict_body(vec![section("Goal"), optional_section("Notes")]));
let findings = validate("## Goal\n\n## Extra\n", &contract, "task.md");
assert_eq!(findings[0].id, "structure/section-unknown");
```

## Starting a document from a contract

`scaffold` writes a document to start from: the frontmatter keys the schema
requires, the required sections in declared order, and a block for each
content leaf. Where it knows no value that passes, such as for a `pattern`,
the text is `TODO`, and `validate` reports it:

```rust
use markdown_contract::{load_contract, scaffold, validate};

let contract = load_contract("\
mcVersion: 2
kind: contract
frontmatter:
  type: object
  required: [id, status]
  properties:
    id: { type: string, pattern: '^D-[0-9]{4}$' }
    status: { enum: [open, accepted] }
    owner: { type: string }
body:
  sections:
    - section: Context
    - section: Options
      content:
        table: { columns: [Option, Cost] }
")?;

let document = scaffold(&contract);
assert_eq!(document, "\
---
id: TODO
status: open
---

## Context

## Options

| Option | Cost |
| --- | --- |
");

let left = validate(&document, &contract, "decisions/new.md");
assert_eq!(left.len(), 1);
assert_eq!(left[0].pos.map(|p| p.line), Some(2));
# Ok::<(), markdown_contract::DeclarativeError>(())
```

- Optional keys and sections, and keys with a default, are left out. A
  `one_of` gives its first name, and a `gap` gives sections only for its
  minimum.
- A value is the plainest the schema accepts: an empty string, `0` or the
  nearest bound, `false`, `null` for a nullable value, an enum's first option (a
  whole number before any other, as in JavaScript objects), or a fixed sample
  of a `format`, such as `1970-01-01` for a date.
- Custom rules, `requires` and `forbids` are not looked at. An empty string, a
  sample date or a `TODO` that the contract accepts gives no finding.
- No more than 1000 of anything is written for one minimum. A section nested
  below a sixth-level heading cannot be written.

The text may change in a minor release.

## Findings

`validate` returns a `Vec<Finding>`. `Finding::format` writes one as a
line. `FindingStyle::Full`, which `Display` also gives, writes
`[<id>] (<location>): <message>`, the location being `line <n>`, or `<root>`
for a finding with no line. `FindingStyle::Line` writes
`[<id>] (line <n>): <message>`, without ` (line <n>)` when there is no line.
`Finding::location` gives the location alone, with the path first when
`LocationOpts::with_path` is set.
`filter_findings` keeps the findings of one area (`frontmatter` keeps
`frontmatter/*`) or a list of ids, `has_errors` says whether any is
error-level and `count_by_level` counts each level. `ContractError` carries
error findings as a `std::error::Error`, for a caller that returns a
`Result`:

```rust
use markdown_contract::{
    ContractError, FindingFilter, FindingStyle, count_by_level, filter_findings, has_errors,
    load_contract, validate,
};

let contract = load_contract("mcVersion: 2\nkind: contract\nbody:\n  sections:\n    - section: Goal\n")?;
let findings = validate("## Notes\n", &contract, "task.md");

assert_eq!(findings[0].format(FindingStyle::Line), "[structure/section-missing]: required section \u{2018}Goal\u{2019} is missing");
let structure = filter_findings(&findings, FindingFilter { area: Some("structure"), ..FindingFilter::default() });
assert_eq!(structure.len(), 1);
assert_eq!(count_by_level(&findings).error, 1);

let result: Result<(), ContractError> =
    if has_errors(&findings) { Err(ContractError::new(findings)) } else { Ok(()) };
assert_eq!(result.unwrap_err().to_string(), "contract validation failed with 1 finding(s)");
# Ok::<(), markdown_contract::DeclarativeError>(())
```

## Selecting part of a note

`select` reads a link fragment as Obsidian does. Every ATX heading counts,
an H1 included; a section runs to the next heading of the same or a
shallower level; a heading inside fenced code is not a heading; and a path
(`Parent#Child`) needs its leading segments to be the nearest headings above
the last one. Each function returns the selection trimmed, as text or as a
byte range in the body. The module is
[`markdown-link`](https://crates.io/crates/markdown-link)'s, re-exported: a
program that needs nothing else from this crate can depend on that one.

```rust
use markdown_contract::{parse_document, select};

let note = "---\ntitle: x\n---\n# Guide\n\n## Setup\n\nInstall it. ^install\n\n## Use\n";
let tree = parse_document(note);

let range = tree.section_by_heading_path(&["Guide", "Setup"]).unwrap();
assert_eq!(&tree.body[range], "## Setup\n\nInstall it. ^install");
assert_eq!(select::block(&tree.body, "install").as_deref(), Some("Install it."));
assert_eq!(tree.block_by_id("install").unwrap().range(), tree.root.sections[0].blocks[0].range());
```

The document tree is a different view: there the first H1 is the title, not
a section. Its `SectionNode::range` and `BlockNode::range()` are byte ranges
in `DocTree::body` too.

## The parse tree

`parse_document` returns a `DocTree`. `source` is the whole text it was
parsed from, frontmatter included, and every `pos.line` counts lines of it;
`body` is the text after the frontmatter. Each section's `blocks` hold every
top-level node under its heading, in order, except headings, a paragraph that
is only a `^id` and a link reference definition (see the parity note below).
They are the four kinds a content leaf can name (`BlockNode::leaf_kind` gives
the `BlockKind`: table, list, code, paragraph) and the kinds no leaf can name, which never
carry an anchor: `Quote` (its paragraphs' text joined by a space), `Html`
(as written), `ThematicBreak` and `FootnoteDefinition`. A leaf without an
anchor checks the first block of a leaf kind, so a comment or a quote before
a list does not hide it. `requires` and `forbids` read a quote's text as
they read a paragraph's. `text_rule` (the YAML `requires:` and `forbids:` on
`body:`) reads a footnote definition's text the same way; a section's
`requires` and `forbids` leave footnote definitions out, since they are
usually written at the end of the document, which puts them in its last
section.

A `List` block has a `marker` (`ListMarker`: the bullet `-`, `*`, `+`, or
the delimiter `.`, `)`). Each `ListItem` has `text` (its paragraphs,
flattened), `raw` (its source after the marker and checkbox, as written,
without the indentation that continues it), `checked` and `items` (the items
of the lists nested in it):

```rust
use markdown_contract::{BlockNode, ListMarker, parse_document};

let tree = parse_document("## Log\n\n<!-- todo -->\n\n+ **2026-12-02**: shipped\n  + nested\n");
let blocks = &tree.root.sections[0].blocks;
assert_eq!(blocks[0].kind_name(), "html");
let BlockNode::List { marker, items, .. } = &blocks[1] else { unreachable!() };
assert_eq!(*marker, ListMarker::Plus);
assert_eq!(items[0].text, "2026-12-02: shipped");
assert_eq!(items[0].raw, "**2026-12-02**: shipped\n+ nested");
assert_eq!(items[0].items[0].raw, "nested");

// A section's own source is its byte range in the body.
let section = &tree.root.sections[0];
assert!(tree.body[section.range.clone()].starts_with("## Log\n"));
```

### Read helpers

`SectionNode` and `DocTree` have the TypeScript package's read helpers as
methods. Lines are 1-based and count lines of `DocTree::source`.

- `find_section(names, FindSectionOpts { depth, ignore_case })`: the first
  section in `sections` with one of the names. `sections_at(depth)` lists
  the sections at one depth, and `section_for_line(line, depth)` gives the
  section a line is in, such as a finding's.
- `section_spans(line_count, depth)`: each section's body lines as a
  `SectionSpan`, from the line after its heading to the line before the next
  one at that depth. `line_count` is `tree.source.split('\n').count()`.
- `blocks_of_kind(kind, recursive)`: the blocks whose `kind_name()` is
  `kind`, with the subsections' after them when `recursive` is set.
  `block_by_id(id)` gives the block bound to a `^id`.
- `table_row_lines()` and `DocTree::code_block_lines()`, for a scan of the raw
  lines. The first gives the header and data row lines of the tables directly
  under a heading, in the section and those below it, but not of a table in a
  list or block quote. The second gives the lines of every code block, nested
  ones included.
- `BlockNode::raw_table_rows(source, pad)` and `raw_table_row(source, i)`:
  a table's cells split from its source lines again, so inline markup such
  as backticks stays. `\|` stays in its cell. `TablePad` pads short rows.

```rust
use markdown_contract::{FindSectionOpts, TablePad, parse_document};

let source = "# Tools\n\n## Commands\n\n| Name | Run |\n| ---- | --- |\n| build | `pnpm build` |\n| test |\n\n## Notes\n";
let tree = parse_document(source);
let commands = tree.root.find_section(&["commands"], FindSectionOpts { depth: Some(2), ignore_case: true }).unwrap();
let table = commands.blocks_of_kind("table", false)[0];

let raw = table.raw_table_rows(&tree.source, Some(TablePad::Header)).unwrap();
assert_eq!(raw.rows, [vec!["build", "`pnpm build`"], vec!["test", ""]]);
assert_eq!(table.raw_table_row(&tree.source, 1).unwrap(), ["test"]);
assert_eq!(tree.root.section_for_line(7, None).map(|s| s.name.as_str()), Some("Commands"));
assert_eq!(tree.root.table_row_lines().into_iter().collect::<Vec<_>>(), [5, 7, 8]);
```

## Parity with the TypeScript package

Both packages run one conformance suite,
`packages/conformance/markdown-contract/suite.json` in the
[osdlc/osdlc](https://github.com/osdlc/osdlc) repository, and the
TypeScript package writes every expected value. This crate's
`tests/conformance.rs` runs each case. In its `validate` section a case gives
a YAML contract and a document; the crate loads the contract, validates the
document, and for each finding must give the same:

- the number of findings;
- each finding id, in order;
- the level, the line, the section and the hint.

Message text, columns, `fix` edits and findings on documents outside the
suite are not checked. Fixtures that need custom `rule` or `docRule`
functions cannot be written in YAML, so they stay in the TypeScript package's
tests and the crate has no case for them.

Its `scaffold` section gives a YAML contract, and the crate must write the
same document, with the same findings.

The other sections check the read helpers, the finding views and `select`
the same way: each gives a document, a finding or a note body, and the crate
must give the same sections, blocks, lines, cells, text and ranges. The
presets and `ContractError` have no cases; each package's own tests check
them. That is the whole claim.

The crate and the package share a major and minor version, and a crate
release is checked against the suite the package of that minor version
writes. `comrak` is pinned to an exact version: the line numbers come from its parser, and a
release of `comrak` can move them.

### Regex dialect

A text rule's `regex` and a frontmatter string's `pattern` are compiled with
the [`regex`](https://docs.rs/regex) crate, not as JavaScript regexes:

- lookaround (`(?=`, `(?!`, `(?<=`, `(?<!`) and backreferences are not
  supported;
- `\w`, `\d` and `\b` match Unicode letters and digits, where JavaScript
  matches ASCII only;
- a regex matches code points, where the TypeScript package (no `u` flag)
  matches UTF-16 units. Outside the Basic Multilingual Plane, `.` and a
  negated class match a whole character where JavaScript matches half of it,
  and an empty match before such a character is counted once where
  JavaScript counts it twice;
- `ignoreCase` folds case by Unicode rules, so `k` also matches the Kelvin
  sign (U+212A). JavaScript without the `u` flag does not.

`load_contract` rejects a source the crate cannot compile and names its key.

A text rule's `pattern` is a phrase, not a regex, so it does not depend on
this dialect. Nor do the string `format`s or the whitespace rules (`\s` and
trimming), which follow JavaScript, except that `format: url` is an
approximation of what JavaScript's `URL` accepts: it checks the scheme and that
there is a host, but not whether the host and port are valid.

### What the crate does not share with the TypeScript package

- No Zod and no typed frontmatter model. The schema runtime covers the JSON
  Schema subset that `mcVersion: 2` contracts use.
- No `read`, `inferConfig`, `migrate` or command-line tool.
- `load_config` takes a resolver for the contract files it names, so it does
  no I/O; `load_config_file` (with `native`) reads them from disk.
- Frontmatter and contract YAML is parsed with `serde-saphyr`, not the `yaml` package. A
  document whose frontmatter does not parse gets one `frontmatter/yaml`
  finding, where the TypeScript package can report several. Its message text
  differs, and its line can differ in cases the suite does not cover. A few
  values are read differently: `0b1` is a number here and a string there, and
  `.inf` and `1e400` are null here and infinite there. A list or a mapping as a
  key, a `!!timestamp` tag, and YAML nested more than 64 levels deep are errors
  here. The docs of `yaml_splice::read::to_json` list the rest.
- A frontmatter finding on a value inside a flow collection (`{a: 1}`,
  `[1, 2]`) has no line.
- A `gap` bound must be a non-negative integer. The TypeScript package accepts
  any number.
- Contract load errors carry the same paths but not always the same text.
  An unknown key gets no "did you mean" suggestion.
- Globs in a config cover the common subset of picomatch (`*`, `**`, `?`,
  `[...]`, `{a,b}` with an empty choice too), through `globset`. A `./` in front
  is dropped. There is no `!glob`, extglob such as `@(a|b)`, or range such as
  `{1..3}`: put a glob to leave out in `exclude`.
- The flattened text has `\n` for each line break outside inline HTML, also in a
  CRLF document, and a line break in inline code without the indentation of the
  next line. One case is not covered: a paragraph with two or more links, images
  or autolinks, one of them broken over lines inside its parentheses. After that
  link, the line of a `forbids` hit in the paragraph is that many too low a
  number, and a line break in inline code can be a space.
- A table row has as many cells as the table has columns: comrak fills a short
  row with empty cells and drops extra ones, where the TypeScript package
  gives the cells the row has.
- Every section and block carries its byte range in the body, and
  `DocTree` selects by heading or `^id` through its methods
  `section_by_heading_path`, `section_by_selector` and
  `block_range_by_id`. The TypeScript tree has no ranges, and there a
  caller passes `tree.body` to the `select*` functions.
- `scaffold` is a function here and a method of the contract there. The
  TypeScript one also reads Zod schemas that YAML cannot express.
- Some shared helpers take another shape. The read helpers are methods on
  `SectionNode`, `DocTree` and `BlockNode`, where the TypeScript package has
  functions. `blocks_of_kind` returns `&BlockNode`, where the TypeScript
  type narrows to the kind. `raw_table_row` and `raw_table_rows` take the
  source as one string, where the TypeScript ones also take its lines.
  `optional_section` takes one name, as `section` does, and
  `optional_section_with` its options, where the TypeScript `optionalSection`
  takes a name or a list of names and optional options. `select`'s ranges
  are byte offsets, where the TypeScript ones are UTF-16 offsets. With no
  `read`, `ContractError` is a value a caller builds from the findings.
- comrak and the TypeScript package's parser read a few unusual inputs
  differently, and the tree and its read helpers follow the parser. For example,
  an ordered list that does not start at 1, right after indented code, is a
  list here and a paragraph there.
- No block for a link reference definition (`[x]: https://example.com`).
  comrak resolves the definition while it parses and keeps no node for it,
  so the TypeScript package's `definition` block has no counterpart. Nothing
  a contract checks reads one: a leaf skips it, text checks do not read it,
  and a `^id` alone after one binds to the section in both.

## Stability

The crate stays on 0.x for now. A breaking change ships only in a new 0.x
minor release, with a CHANGELOG entry.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
