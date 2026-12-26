# markdown-blocks

One per-line block map for markdown: the block kind of every line, the block
quotes and list items around it, where its text starts past their markers,
and whether it is a lazy continuation line. CommonMark's block phase, with GFM
tables and a frontmatter block, and a filtered line generator on top.
[SPEC.md](SPEC.md) says which specification it follows, and where.

| Implementation                       | Language   | Directory                       |
| ------------------------------------ | ---------- | ------------------------------- |
| `@osdlc/markdown-blocks` (reference) | TypeScript | `packages/ts/markdown-blocks`   |
| `markdown-blocks`                    | Rust       | `packages/rust/markdown-blocks` |

Both run every section: the package in `tests/conformance.test.ts`, the crate
in `tests/conformance.rs`. Both fail on a section file, a case key or an input
key they do not know.

## Sections

| Section      | What it checks                                          | Inputs                    |
| ------------ | ------------------------------------------------------- | ------------------------- |
| `commonmark` | `classifyLines` on the CommonMark spec's block examples | Transcribed from the spec |
| `classify`   | `classifyLines` on hand-written inputs                  | Written by hand           |
| `lines`      | The line generator, with `skip`                         | Written by hand           |

A case's `input` is `{source, rules?, tables?, frontmatter?}`, and a `lines`
case adds `skip`, a list of kinds. Kinds are spelled as the TypeScript package
spells them (`fenced-code`); other keys are snake_case. A `commonmark` or
`classify` case's `expect` has one entry per line: `kind`, `containers`
(outermost first, each with `kind` and `line`, and for a list item `marker`,
`start` and `content_column`), `content_start` and `lazy`. A `lines` case's
`expect` has one entry per line yielded: `index`, `kind`, `text`, and `start`
and `end` as UTF-8 byte offsets into the source, which the TypeScript runner
converts from UTF-16. `content_start` counts ASCII characters, the same in
both. No case has an `error`: neither implementation refuses an input.

The reference writes every `expect`:

```sh
pnpm --filter @osdlc/markdown-blocks conformance:write
```

Write a `classify` or `lines` case's `name` and `input` by hand, then run it.
Never write an `expect` by hand.

## The `commonmark` section

`commonmark.json` holds one case for each example in the block-structure
sections of the [CommonMark spec](https://spec.commonmark.org/0.31.2/), version
0.31.2 (tag `0.31.2`, commit `9103e341a973013013bb1a80e13567007c5cef6f` of
[commonmark/commonmark-spec](https://github.com/commonmark/commonmark-spec)):
Tabs, Precedence, every leaf block section and every container block section,
297 examples. `upstream/commonmark-spec/spec.txt` is the spec's file, copied
unchanged, with its [LICENSE](upstream/commonmark-spec/LICENSE). The generator
reads it, so it writes this section whole: each case is named by its example's
number and section, and its input is the example's markdown, with tables and
frontmatter off.

The spec's expected outputs are HTML, which says nothing about lines, so the
expected values here are the reference's, not upstream's. They are checked
against a second parser: the TypeScript package's `tests/commonmark.test.ts`
parses every example of the spec, block sections and inline ones, with
micromark, reads each line's leaf block and containers from the syntax tree,
and requires `classifyLines` to agree. [SPEC.md](SPEC.md) lists where the
CommonMark implementations differ and what this family does there.

That check covers each line's `kind`, and the `kind` and `line` of the
containers of every line that is not blank. A syntax tree does not give the
rest, so these come from the reference alone:

- `content_start` and `lazy`;
- a list item's `marker`, `start` and `content_column`;
- the containers of blank lines.

The hand-written `classify` cases cover each of them, and their answers were
read case by case. During development the reference was also compared once:
with commonmark.js on generated documents, with cmark-gfm on generated tables,
and with cmark on the cases where those parsers disagree. That
comparison is not a test here; the TypeScript package's
`docs/planning/decisions/D-01-own-block-phase.md` records it. A test in the
TypeScript package fails when `commonmark.json` no longer matches the
vendored spec's examples, so a changed `spec.txt` must be regenerated.

To move to a newer spec, copy its `spec.txt` and `LICENSE` over the ones in
`upstream/commonmark-spec/`, update the version and commit above and in
`SPEC.md`, check `BLOCK_SECTIONS` in the package's `tests/spec.ts` against the
new section names, and run the generator.

### License

The CommonMark spec is copyright John MacFarlane and released under the
[Creative Commons CC-BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
license. `spec.txt` keeps that license, and so do the inputs of
`commonmark.json`, which are taken from it.

## Not in the suite

- Object identity: the TypeScript package's lines of one container share its
  object, and the Rust crate's share one allocation.
- UTF-16 offsets, which only the TypeScript package reports.
