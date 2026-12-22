# Name and home

## Decision

- The package is `@osdlc/markdown-corpus`. It lives in this repository, in `packages/ts/markdown-corpus`.
- It is the TypeScript side of the `markdown-corpus` Rust crate. Both read a folder of Markdown
  notes and keep a model of its files, links and backlinks.
- The first release is 0.3.1.

## Why

The package was built as `markdown-vault`. The Rust crate does the same job under the word
"corpus", and the repository uses "corpus" for a folder of notes. One name for both sides makes the
pair easy to find.

On 2026-12-20 the npm registry returned 404 for `@osdlc/markdown-vault` and for the unscoped
`markdown-vault`. The unscoped `obsidian-vault` exists and is an unrelated package. The two npm
parsers for Obsidian vaults, `obsidian-vault-parser` and its fork, had no release in the last 12
months.

`@osdlc/markdown-vault-astro` and the `markdown-vault-fs` crate keep their names. They do other
jobs: they rewrite links for Astro, and they walk files. They parse nothing.

## Consequences

- The package moved as it was. It is not merged with `vault-graph-core`, which builds its own graph
  with different link rules. A merge is a later change.
- The two sides differ in known ways. See [link-rules.md](./link-rules.md). The family is listed in
  `packages/conformance/families.json` with these differences recorded.
- The first version is 0.3.1, the version that the change history gives. 0.x means a minor release
  can break an export.
