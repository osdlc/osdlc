# markdown-blocks

One per-line block map for markdown. For every line it says what block the
line belongs to (paragraph, heading, fenced code, HTML, table row, and so on),
which block quotes and list items are around it, and where its text starts
past their markers. It is CommonMark's block phase, with GFM tables and a
frontmatter block, and no inline parsing. A filtered line iterator sits on
top. No dependencies.

The Rust twin of
[`@osdlc/markdown-blocks`](https://github.com/osdlc/osdlc/tree/main/packages/ts/markdown-blocks),
the family's reference: both run the conformance suite in
[`packages/conformance/markdown-blocks`](https://github.com/osdlc/osdlc/tree/main/packages/conformance/markdown-blocks).

## Install

```sh
cargo add markdown-blocks
```

The library is `markdown_blocks`. Rust 1.89 or later.

## Quick start

```rust
use markdown_blocks::{LineKind, Options, classify_lines, lines};

let note = "> # Title\n> text\nmore\n\n```\n# not a heading\n```\n";

let info = classify_lines(note, &Options::default());
assert_eq!(info[0].kind, LineKind::AtxHeading);
assert_eq!(info[2].kind, LineKind::Paragraph);
assert!(info[2].lazy); // a lazy continuation line, still in the block quote
assert_eq!(info[2].containers().len(), 1);

let skip = [LineKind::CodeFence, LineKind::FencedCode];
let kept: Vec<&str> = lines(note, &Options::default(), &skip).map(|l| l.text).collect();
assert_eq!(kept, ["> # Title", "> text", "more", ""]);
```

## API

- `classify_lines(source, &options)` returns one `LineInfo` per line: its
  `kind` (a `LineKind`), `containers()` (the block quotes and list items
  around it, outermost first, each with the line it starts on), its
  `content_start` (a byte offset into the line past the container markers)
  and whether it is `lazy`.
- `lines(source, &options, skip)` iterates over `Line`s: `index`, `text`,
  `range` (bytes, without the line ending) and `info`, leaving out the kinds
  in `skip`.
- `Options { rules, tables, frontmatter }`: `Rules::CommonMark` (the default)
  or `Rules::SkillExport`, and GFM tables and frontmatter, both on by default.
- `LineKind::as_str` and `FromStr` spell a kind as the TypeScript package does
  (`fenced-code`).

The TypeScript package's
[guide](https://github.com/osdlc/osdlc/blob/main/packages/ts/markdown-blocks/docs/guide/markdown-blocks.md)
lists every kind, how containers and offsets work, the two rule sets, and
where the family sides with one CommonMark implementation over another. It
holds for this crate too, with byte offsets where the package has UTF-16
ones.

## Differences from the TypeScript package

- `content_start` and `Line::range` are byte offsets; the package's are UTF-16
  indices. `content_start` counts ASCII characters only, so the two agree.
- `lines` takes the kinds to skip as an argument; the package takes them in
  its options.
- Lines of one block share one `Arc<[Container]>`; the package's share one
  object per container.

## License

Licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE)
at your option.
