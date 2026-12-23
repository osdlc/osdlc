# @osdlc/code-index

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-23

First public release, as `@osdlc/code-index`. It indexes one repository at one revision into one
SQLite file: its modules, what each imports, SCIP symbols, references and calls, and full-text
search. A query reads one index or several.

Every export is `@experimental`. The README lists them.

### Added

- `indexRepo`: lists a repository's source and test files, records each with its text, resolves
  TypeScript, JavaScript, Vue, Svelte and Astro imports, and loads SCIP indexes.
- `CodeIndex`: imports, importers, text search, symbols, references, callers and callees over one or
  several index files. A symbol is matched across indexes by package and descriptor.
- `runScipTypescript`, whose command defaults to `npx --yes @sourcegraph/scip-typescript@0.6.0`.
- The `./store`, `./query` and `./schema` entry points.
