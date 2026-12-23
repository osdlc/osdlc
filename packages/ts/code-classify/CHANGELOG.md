# @osdlc/code-classify

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-23

First public release, as `@osdlc/code-classify`. It says what language a file is, what role it plays
(generated, vendored, instructions, docs, tests, config, data, source or other), and what kind each
line is (blank, comment, doc, boilerplate or logic). The language table is scc's, and the roles
follow Linguist's, with `.gitattributes` honoured.

Every export is `@experimental`. The README lists them.

### Added

- `languageOf`, `languageNamed` and `LANGUAGES`: the language of a path, from scc's vendored table.
- `fileRole`, `readLinguistAttributes` and `isDocsPath`: the role of a path, with `.gitattributes`
  first, then your own rules, then the built-in rules.
- `scanFile` and `scanKinds`: the kind of every line in a file.
- `@osdlc/code-classify/heuristic`: the one-line comment floor.
- `pnpm run sync` and `pnpm run sync:check` regenerate and check the tables from the vendored data.
