# @osdlc/frontmatter-edit

Set or remove top-level keys in a Markdown note's YAML frontmatter. The package rewrites only the lines of those keys. Comments, quotes, list style, line endings and the order of the other keys stay as written. A change to one field is a one-line diff.

## Why

A program that changes one field of a note usually parses the frontmatter and prints it again. The values come back right, but the text does not. Lists are re-indented, strings are re-quoted, long lines are folded, and the whole block shows as changed in version control.

This package parses the block to find where each key starts and ends. It replaces the lines of a changed key, cuts the lines of a removed key, and adds a new key at the end. Every other byte is copied from the input.

It is for tools that write notes that people also edit by hand.

When not to use it:

- To edit nested keys, rename a key, or edit a YAML file that is not a note. Use [`@osdlc/yaml-splice`](https://www.npmjs.com/package/@osdlc/yaml-splice).
- To build or reformat a whole document. Use the Document API of [`yaml`](https://www.npmjs.com/package/yaml).
- To read frontmatter, not change it. Use [`gray-matter`](https://www.npmjs.com/package/gray-matter) or [`front-matter`](https://www.npmjs.com/package/front-matter).

## Install

```sh
npm install @osdlc/frontmatter-edit
```

`pnpm add @osdlc/frontmatter-edit` and `yarn add @osdlc/frontmatter-edit` work too.

ESM only. Node.js 22 or later. The package is pure string code, so it runs on every platform that Node.js 22 supports. It does not state an `os` field.

## Quick start

```ts
import { editFrontmatter } from '@osdlc/frontmatter-edit'

const note = `---
state: open/draft   # set by the tool
related: [x]
---
# Title
`

editFrontmatter(note, { state: 'open/accepted', related: null, genre: 'plan' })
// ---
// state: open/accepted
// genre: plan
// ---
// # Title
```

The tests run the examples in `examples/`.

## Behaviour

- A key set to a value is printed on its own and replaces the lines of that key. The value uses the list style of the block (`- a` flush with the key, or indented) and its quote style: `'` when the block quotes only with `'`, and `"` otherwise. A text that needs an escape, or that needs quotes and has an apostrophe but no `"`, gets `"` in both. The key itself is printed plain, so a quoted key loses quotes that it does not need. A flow mapping or list (`{x: 1}`, `[a, b]`) is printed again in block style.
- A text with line breaks is printed as a block (`|`), or in quotes when a block cannot hold it. When a comment or a blank line below would become part of it, the new texts with line breaks in that call are printed in quotes instead.
- `null` removes the key and its lines. `undefined` leaves the key alone.
- A new key goes at the end of the block, in place of an empty last line that is not part of a value. A note with no frontmatter gets a block. When the keys of the block are indented, a new or changed key is too.
- The comment lines above a removed key stay in place. A comment on the same line as a changed or removed key, or between the lines of its value, goes with the key. A comment line below the value that starts in the column of the keys stays, and an indented one can stay.
- CRLF line endings and a byte-order mark are kept. New lines in a CRLF note end in CRLF.
- `editYaml(text, changes)` does the same to the text between the fences.
- YAML that does not parse, including a duplicate key, throws a `FrontmatterEditError` with the code `Unparseable`. A block whose top level is not a mapping throws one with the code `NotMapping`.
- An edit that would leave YAML that does not parse, or would change the value of another key, throws one with the code `InvalidResult`. Examples are a change to a key whose anchor another key uses (`a: &x 1`, `b: *x`), most edits of a block written as one flow mapping (`{a: 1, b: 2}`), and the removal of a key that leaves an indented comment below a text in `|`, which would become part of the text.

The package does not edit nested keys, reorder keys, or handle keys that are not strings, such as `1: x`.

## How it differs from yaml-splice

[`@osdlc/yaml-splice`](https://www.npmjs.com/package/@osdlc/yaml-splice) edits any YAML mapping on bytes. It sets, removes and renames fields, at the top level or by path, and it has a Rust twin and a conformance family.

This package takes a whole Markdown note. It sets and removes top-level keys only, and it prints a new value in the style of the block. It has no Rust twin and no conformance family. It frames the note with [`@osdlc/frontmatter-lossless`](https://www.npmjs.com/package/@osdlc/frontmatter-lossless).

## Stability

The package is 0.x, so any minor release may break the API. Every export is experimental. Any release may change or remove an experimental export.

The experimental exports of `@osdlc/frontmatter-edit`:

`editFrontmatter`, `editYaml`, `FrontmatterChanges`, `FrontmatterEditError`, `FrontmatterEditErrorCode`

A test compares this list with the `@experimental` tags in the source.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
