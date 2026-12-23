---
"@osdlc/markdown-contract": patch
---

Fixes:

- A source that starts with a byte order mark is read by the right offsets. `ListItem.raw`, a list's `marker`, `InlineSpan.raw`, `tree.body` and `splitFrontmatter().body` were one character off, and `rawTableRows` read the mark before a table on the first line as a cell.
- A cell or `everyItem` schema that outputs `undefined` reads back as `undefined` in the typed model, not as the raw text.
- A frontmatter finding on a key that YAML reads as a number, boolean or null, such as `2024:`, has its line, and `lineForPath` finds it.
- Frontmatter of the wrong type gets one finding. A string where a list with `maxItems` belongs, or a list where a string with `minLength` belongs, was also reported as too large or too small.
- A last row of a one-column table that ends in inline code, a link or emphasis, such as `` `^main` ``, is a row, not the table's anchor.
- An id with no `/` that a rule chose, such as `contents`, sorts with the rules, unless it is a plane name such as `content`.
- `markdown-contract init` and `inferConfig` no longer write a contract that rejects its own files when three or more files disagree on the order only as a group, when two spellings of a heading come in different places, when a heading comes back after another one, when a number is too large for `type: integer` or is `.nan` or `.inf`, when a value has a tag such as `!!binary`, or when a file's frontmatter is not a mapping. In the last case the frontmatter schema is left out, with a warning when another file has keys.
- `init --meta`, `init` over several folders and `validate --path` escape glob characters in folder names. A folder such as `notes (old)` or `[draft]` matched no file, so it passed with nothing checked. Run `init` again on such a folder: its config has the old glob.
- `init --meta` over several folders writes one config that covers each of them. It wrote only the first folder's contracts, with globs that did not name the folder, so `validate` checked nothing and passed. `init --meta --depth 0` writes the `markdown-contract.yaml` config too.
- `migrate` drops `int: false`, `optional: false` and `repeatable: false`, the version 1 defaults, instead of refusing the file. It writes out YAML aliases of single values: `strict: *t` was dropped without a word, and a field that is an alias of an optional one became required. It keeps a comment beside a value it changes, and warns with the text of a comment it drops with its key.
- The SARIF report percent-encodes file paths, since `artifactLocation.uri` is a URI.
- A YAML contract key such as `constructor`, a `format: toString` and a `required: [toString]` that is not declared get the usual error.

The `validate` help now says that the default config file is looked for in the current folder, and the docs say when a finding has no `pos` and which leaves type a list's items and a table's rows.
