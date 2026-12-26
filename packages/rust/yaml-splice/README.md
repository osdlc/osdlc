# yaml-splice

Edit the fields of a YAML mapping in place, at the top level or below it, for Rust.

The usual way to change one field in a YAML file is to parse it into a value,
change the value and write the whole value back. That loses everything the
value model does not hold: comments, key order, quoting style, blank lines,
flow or block layout. In a file a person also edits, such as Markdown
frontmatter or a config file, each write then shows up as a diff of lines
nobody changed, and the comments are gone.

yaml-splice changes only the bytes of the field you edit. It parses the
document with byte spans, works out which bytes belong to the field, and
replaces just those. Everything else comes through byte for byte, because it
is never written again.

It is for programs that update a few fields of YAML that people also edit:
frontmatter in notes and static sites, config files, manifests.

- `edit_yaml` takes UTF-8 bytes and a list of edits (`Set`, `Remove`,
  `Rename`, and `SetPath`, `RemovePath`, `RenamePath` for keys below the top
  level) and returns the new bytes, or a typed error.
- `edit_frontmatter` does the same for a frontmatter block cut out of a
  Markdown file.
- An edit that changes nothing returns the input bytes unchanged.
- It reads YAML as YAML 1.2 and its core schema say, checked against the
  [YAML test suite](https://github.com/yaml/yaml-test-suite): keys are unique,
  and integers are exact at any size (`Value::BigInt` past `i64`).
- The crate does no I/O and has no global state.

## Install

```sh
cargo add yaml-splice
```

### Cargo features

- `serde_json` (on by default): `impl From<&serde_json::Value> for Value`,
  for a program that gets its values as JSON. To build without it:

  ```toml
  yaml-splice = { version = "0.5", default-features = false }
  ```

- `read`: `yaml_splice::read::to_json`, which reads a whole document as a
  `serde_json::Value`, for a program that only reads. It gives what the npm
  `yaml` package's `parse` gives, apart from the differences its docs list.
  It adds `serde` and [`serde-saphyr`](https://crates.io/crates/serde-saphyr).

  ```toml
  yaml-splice = { version = "0.5", features = ["read"] }
  ```

  ```rust,ignore
  let doc = yaml_splice::read::to_json("title: Report\ndraft: yes\n")?;
  assert_eq!(doc["draft"], "yes");
  ```

## Quick start

```rust
use yaml_splice::{FieldEdit, Value, edit_yaml};

let src = b"# Settings for the weekly report.\n\
    title: 'Weekly report'\n\
    status: draft   # draft | review | done\n\
    owners: [sam, alex]\n";

let out = edit_yaml(
    src,
    &[
        FieldEdit::Set { key: "status".into(), value: Value::from("review") },
        FieldEdit::Set { key: "due".into(), value: Value::from("2026-11-02") },
    ],
)?;

assert!(out.changed);
assert_eq!(
    String::from_utf8(out.bytes).unwrap(),
    "# Settings for the weekly report.\n\
     title: 'Weekly report'\n\
     status: review   # draft | review | done\n\
     owners: [sam, alex]\n\
     due: 2026-11-02\n"
);
# Ok::<(), yaml_splice::EditError>(())
```

The comment, the single quotes and the flow list are untouched. The new key is
appended at the end.

`examples/frontmatter.rs` edits the frontmatter of a Markdown note. Run it
with `cargo run --example frontmatter`.

## What an edit does

- **`Set`** writes a value at a key. If the current value is equal, nothing
  changes. If it differs, only the value's bytes are replaced; a trailing
  comment on the same line stays, and so does a comment on the key's own line
  over a value that starts below it (`tags: # sorted`). Other comments inside
  the old value go with it. If the key is absent, a new entry is added
  after the last top-level entry (before a `...` document-end line, if there
  is one).
- **`Remove`** deletes the key, its value lines and the comment on its last
  line. Comment lines above it stay. An absent key is a no-op.
- **`Rename`** changes the key token and keeps the value, the comments and the
  key's position. The old key must exist and the new one must not.

Edits in one call run in order, and each sees the result of the ones before
it. Either all of them apply or none do. Keys are matched case-insensitively
by default (`Title` and `title` are the same key); pass
`EditOptions::default().case_sensitive(true)` to `edit_yaml_with` for exact
matching.

### Nested edits

`SetPath`, `RemovePath` and `RenamePath` take a path, a list of
`PathSegment::Key` (or `PathSegment::Index`), instead of one key. A
one-segment path is exactly the top-level edit of the same name. Every
segment is matched like a top-level key. Only the bytes of the addressed
node change, so the comments, quoting and layout around it stay.

Keys are edited through block mappings, block sequences (compact `- key:`
items included) and flow collections (`{...}`, `[...]`).

A sequence is addressed by `PathSegment::Index`. `SetPath` on an index
replaces the item, and on the index one past the end appends an item at the
`-` column of the others. An index further out is `PathNotFound`. `RemovePath`
of an item deletes its lines, and of an index past the end is a no-op. A
`RenamePath` whose last segment is an index is a `PathTypeMismatch`. Removing
the only item leaves `[]`. A new mapping or sequence item is written compact,
`- key: v`, with its other keys under the first. Removing the first key of a
`- key:` item moves the next key up to follow the `-`, or, when a comment line
sits between them, leaves the `-` alone on its line over the comment.

Inside a flow collection a new or replaced value is written on one line in
flow style (`{b: 1, c: [x, y]}`), and a string that needs it is quoted: one
with a comma or a bracket is quoted, one with a line break is double-quoted.
`SetPath` of an absent key or of the index one past the end adds the element
after the last one, as `, d: 1`. A collection written one element to a line
gets the new element on a line of its own, at the same indent. `RemovePath`
deletes the element and one comma, and the only element leaves `{}` or `[]`. A
comment inside the collection that the edit would delete, in a replaced element
too, is refused as `UnsupportedPath`. A flow collection that is replaced as a
whole under a block key or item loses the comments inside it. Under a block key, an empty flow
collection (`a: {}`) given a path is replaced by a block collection, as an
empty value is.

- **`SetPath`** replaces the value at the path. A missing key is appended
  after the last key of its mapping, at the keys' indent, after any comment
  lines at that indent and before blank lines or a less indented comment.
  Missing keys along the path are created. An empty parent (`a:`, `a: ~`,
  `a: {}`, `a: []`) is replaced by the collection the next segment needs,
  and a trailing comment moves to the header line (`a: # c`). A scalar with
  content on the way is a `PathTypeMismatch`. An equal value changes no byte.
  A nested append never adds a final line break to a document that has none;
  the top level does, as before.
- **`RemovePath`** deletes the key, its value lines and the comment on its
  last line. Comment lines above it stay. An absent last key is a no-op. A
  missing key on the way is `PathNotFound`. Removing the only key of a
  mapping leaves `{}` (`a: {}`), so the parent stays a mapping.
- **`RenamePath`** changes the key token in place. The key must exist
  (`MissingKey`) and no sibling may have the new name (`KeyConflict`); a
  name that another key has at a different depth is fine.

A path through an alias (`*x`), or through a merge key (`<<`), is
`UnsupportedPath`, as is a flow mapping that is the whole document. So is
removing or renaming a key that a mapping below the root with a `<<` does not
hold itself, because the merged mapping may hold it. An edit
inside an anchored node that an alias reads from is refused as
`InvalidResult`, because the alias would change too.

New values are written the way the npm `yaml` package (version 2) writes them:
the same quoting, the same block or flow layout, the same number formatting.
So a file written from Rust and one written from JavaScript with `yaml` do not
differ, except for a few strings. One that holds U+FEFF is written
double-quoted, with U+FEFF escaped as `\ufeff`. `yaml` writes it plain, where
YAML does not allow it, and at the start of a document a reader drops it as a
byte-order mark. One with a line break is written on one line in a flow
collection. One with a line that starts like a document marker (`---`), or that
starts with a line break, may be laid out another way as a sequence item.

The document's line ending (LF or CRLF) is used for new lines. A UTF-8 BOM
stays at byte zero.

## What is refused

Each refusal is an `EditError` value, never a panic, and never a fallback to
rewriting the whole document. Where a location is known, the error carries a
byte span.

- Input that is not UTF-8, not well-formed YAML, a stream of several
  documents, a `%` directive, or a root that is not a mapping.
- A few well-formed documents that the parser, `saphyr-parser`, cannot read
  (`MalformedYaml`): a tab between `:` and a value, a surrogate pair written
  as two escapes (`"\ud83d\ude00"`), a flow collection right after the `:` of
  a plain key (`{a:[1]}`), and a flow mapping with a comma as the value of a
  pair in a flow sequence (`[a: {b: 1, c: 2}]`; `[{a: {b: 1, c: 2}}]` reads).
- A document whose mappings the reader refuses (`MalformedYaml`): one that
  repeats a key, which YAML forbids; one with a sequence or a mapping as a
  key; or one with two different keys that read as the same text, such as
  `1:` and `'1':`. Keys here are strings, so such a mapping cannot be held
  without losing an entry. A `Set` that would add such a key (`"1"` beside
  `1:`) is `InvalidResult`.
- A document whose collections nest more than 255 levels deep, the copy an
  alias stands for included (`MalformedYaml`), or an edit that would write one
  (`InvalidResult`). Reading one could overflow the stack.
- A key that matches more than one existing key ignoring case
  (`AmbiguousKey`), a `Rename`
  whose source is missing (`MissingKey`) or whose destination exists
  (`KeyConflict`).
- A path whose parent is missing (`PathNotFound`), that steps into the wrong
  kind of value (`PathTypeMismatch`), or that goes through an alias or a merge
  key, or edits a shape it does not handle (`UnsupportedPath`).
- A value or key the emitter cannot write (`UnrenderableValue`). The edit
  functions render at line width 0, where the emitter has no error, so this
  release does not return it.
- An edit whose result would not parse, would change a key the edit does not
  address, or would not read back as the edit asked (`InvalidResult`). Each
  edit is checked by parsing its result. These shapes are refused:
  - a `Set` writes a keep-chomped (`|+`) value and a blank line follows it,
    which would join the value;
  - a `Set` writes a block value where the old block had a comment indented
    less than its content, which would land at the new indent and become
    content;
  - a neighbour is keep-chomped (`|+`) and the edit moves a blank line up
    against it;
  - a `Remove` keeps such a less-indented comment, and it would join the
    previous key's block scalar;
  - an item with a comment on its line is set to a mapping or a sequence that
    ends in a block scalar, which the comment would join;
  - a `Remove` moves a line that starts with U+FEFF to byte zero of a
    document without a BOM, where a reader drops it as a byte-order mark;
  - a `Set` writes a string whose first non-empty line holds only spaces
    (`" \n"`). It is written as a block scalar, and a reader takes that line
    as empty and loses the spaces. `yaml` writes the same bytes.

  These refusals are a choice, not a limit of YAML. Another layout, such as
  an explicit indentation indicator (`|4`) or moving the comment, could make
  some of these edits safe. `tests/neighbours.rs` pins how many of its cases
  each shape refuses.

## When not to use it

- You need to reorder keys.
- You want to reformat or normalize a document. yaml-splice never does.
- You read YAML into your own types. Use a serde-based crate; yaml-splice's
  `Value` is a plain tree for edits, not a deserializer.
- The document is large and edited often. Each edit parses the document again
  (once to plan it and once to check the result), which is fine for
  frontmatter and config files but not for megabytes of YAML.

## Compared with other crates

| | `yaml-splice` | `yaml-edit` | `yamlpatch` | parse and re-serialize (`serde_yaml` and others) |
|---|---|---|---|---|
| Keeps comments and formatting outside the edit | yes | yes | yes | no |
| Edits nested keys by path | yes | yes | yes | yes |
| Byte-identical no-op when nothing changes | yes | no | not stated | no |
| New values written as the npm `yaml` package writes them | yes | no | no | no |
| Checks that other keys did not change | yes | no | not stated | n/a |

The other columns are from each crate's crates.io description and docs.
The `yaml-edit` cells for the no-op and result-check rows come from a measurement, described in
[COMPARISON.md](https://github.com/osdlc/osdlc/blob/main/packages/rust/yaml-splice/COMPARISON.md).
`yaml-edit` is a lossless syntax tree for general YAML editing. `yamlpatch`
applies patch operations at paths and keeps formatting. Pick one of them when
you need more than setting, removing and renaming keys and items, such as
reordering. Pick yaml-splice when you change a few fields and want the smallest
possible diff, or output that matches JavaScript's `yaml`.

## Which test shows what

| Claim | Test |
|---|---|
| A changed value keeps comments, key order and quoting elsewhere | family `edit` `a_changed_value_keeps_comments_key_order_and_quoting` |
| An equal `Set` is a byte-identical no-op | family `edit` `resent_equal_value_is_a_byte_identical_no_op`, `no_op_does_not_normalize_a_bare_scalar` |
| A quoted value keeps its trailing comment | family `edit` `a_quoted_value_keeps_its_trailing_comment` |
| Block scalars are replaced and removed without their neighbours | family `edit` `setting_a_block_scalar_keeps_the_next_key_on_its_own_line`, `removing_a_block_scalar_removes_only_its_own_lines` |
| No edit changes a key it does not address, and each reads back as asked | `neighbours::an_edit_changes_only_the_key_it_addresses` |
| BOM, CRLF and mixed line endings are kept | family `edit` `a_bom_is_preserved_and_outside_every_span`, `crlf_line_endings_survive_outside_the_edited_span`, `mixed_line_endings_are_not_normalized` |
| An appended key uses the document's line ending, and lands before `...` | family `edit` `an_appended_key_uses_the_documents_line_ending`, `an_append_lands_before_an_explicit_document_end_marker` |
| `Remove` takes the key, its value and its inline comment | family `edit` `remove_takes_the_key_its_value_and_its_inline_comment` |
| A nested edit changes only the node it addresses, in block mappings, sequences and flow collections | family `edit_path`, `real_files::every_node_of_every_real_file_is_edited`, `neighbours_nested::a_nested_edit_changes_only_the_key_it_addresses` |
| A flow edit changes only the element it addresses | `neighbours_flow::a_flow_edit_changes_only_the_element_it_addresses` |
| A one-segment path equals the top-level edit | `nested_corpus::one_segment_paths_match_the_conformance_corpus` |
| `Rename` keeps the value and position; missing source and existing destination are refused | family `edit` `rename_changes_the_key_token_in_place`, `rename_of_a_missing_source_is_a_missing_key_refusal`, `rename_onto_an_existing_destination_is_a_key_conflict` |
| Keys match case-insensitively by default, exactly on request | family `edit` `addressing_is_case_insensitive_by_default`, `case_sensitive_mode_treats_case_variants_as_distinct` |
| A batch runs in order and applies all or nothing | family `edit` `a_batch_applies_in_declared_order_atomically`, `a_later_edit_sees_an_earlier_one`, `a_failing_edit_discards_the_whole_batch` |
| Unsupported input is refused | family `edit` `invalid_utf8_is_a_structured_refusal_with_the_offset`, `malformed_yaml_is_a_structured_refusal`, `a_multi_document_stream_is_unsupported`, `a_directive_is_unsupported`, `a_sequence_root_is_a_root_not_mapping_refusal` |
| A change that would alter a neighbour is refused | `edit::frontmatter_tests::an_edit_that_would_change_a_neighbour_is_refused` |
| A `.nan` elsewhere does not block an edit | `edit::frontmatter_tests::a_nan_neighbour_does_not_block_an_edit` |
| A trailing comment moves to the header of a new block value | `splice::tests::a_trailing_comment_moves_to_the_header_of_a_new_block_value` |
| A comment on the key's own line stays | family `edit` `setting_a_collection_keeps_the_comment_on_its_key`, `setting_a_block_scalar_keeps_its_header_comment` |
| A key that a merge key may hold is not removed or renamed | family `edit_path` `remove_an_absent_key_of_a_flow_mapping_with_a_merge_key_is_refused`, `rename_an_absent_key_of_a_flow_mapping_with_a_merge_key_is_refused` |
| Deep nesting is refused, and does not overflow the stack | family `edit` `block_collections_nested_to_the_limit`, `collections_nested_far_past_the_limit_are_malformed`, `parse::tests::nesting_to_the_limit_fits_a_small_stack` |
| Hostile input does not panic | `family::no_panic_on_hostile_input`, `fuzz_chars::mutated_documents_never_panic` |
| Keys and values of hard characters are written and read back | `fuzz_chars::every_sample_is_written_and_read_back`, `random_mixes_are_written_and_read_back` |
| A U+FEFF never ends up at byte zero | family `edit` `a_key_starting_with_u_feff_is_quoted_so_it_is_not_read_as_a_bom`, `a_remove_that_would_leave_u_feff_at_byte_zero_is_refused` |
| `edit_frontmatter` returns split form | `edit::frontmatter_tests::appending_to_an_unterminated_block_returns_split_form`, `removing_the_last_key_leaves_no_trailing_newline` |
| New values match the npm `yaml` package | `render::tests`, expected strings captured from `yaml` 2.9.0 |
| Every single-document case of the YAML test suite loads, or is refused, as the suite says | family `load_accept` and `load_value` |

"family" is the `yaml-splice` conformance family,
[`packages/conformance/yaml-splice/`](../../conformance/yaml-splice/README.md),
whose cases every implementation runs, in any language; `tests/family.rs` runs
them here. This crate is its reference. Its `edit` and `edit_path` sections
hold the edit cases, and its `load_accept` and `load_value` sections are
imported from the [YAML test suite](https://github.com/yaml/yaml-test-suite).
Its [SPEC.md](../../conformance/yaml-splice/SPEC.md) says how the family reads
YAML. Regenerate the sections' expected values with
`cargo run -p yaml-splice --example yaml-splice-conformance-write`. Coverage is not
measured.

## Platforms

The crate is pure Rust with no platform-specific code and no I/O. It runs
wherever its dependencies (`saphyr-parser`, `thiserror`, and `serde_json`
with the default feature) build.
CI runs the tests on Linux, macOS and Windows.

Minimum supported Rust version: 1.89, checked in CI by running the tests on
1.89.

## Stability

0.2.1 is the first release on crates.io. The crate stays on 0.x for now.

Stable in 0.x: `edit_yaml`, `edit_yaml_with`, `edit_frontmatter`, `edit_frontmatter_with`,
`FieldEdit`, `PathSegment`, `EditOptions`, `EditOutcome`, `EditError`, `Value`,
`Mapping`, `BigInt`.

These are not expected to change in a breaking way. `FieldEdit`, `EditError`,
`EditOptions` and `EditOutcome` are `#[non_exhaustive]`, so a later release can
add a variant, an option or a field without a breaking change. `Value` is not:
0.5.0 added `Value::BigInt`, a breaking change, so that integers read exactly
as YAML says.

Unstable, may change in any 0.x minor release:

- `parse`: the span-keeping parser.
- `read`: the JSON reader behind the `read` feature.
- `read::ReadError`: its error.
- `read::to_json`: its one function.
- `render`: the value emitter.
- `splice`: the older single-key splice functions.
- `value::js_float_to_string`: JavaScript-style float formatting.

A test (`tests/stability.rs`) checks that these lists match the markers in
the item docs.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
