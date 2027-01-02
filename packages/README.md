# Libraries hosted in osdlc/osdlc

Each folder under `packages/<language>/` is one library, published from this
repository: TypeScript libraries to npm, Rust crates to crates.io. Each
library's own README says how to use it. This file covers what holds for all
of them.

> `skillwright`, `tradecraft-core`, `tradecraft-wasm`, `tradecraft-typegen` and
> `@osdlc/tradecraft-wasm` live in <https://github.com/osdlc/skillwright>.
> `skillwright`, `tradecraft-core` and `@osdlc/tradecraft-wasm` are released
> from there. `tradecraft-wasm` and `tradecraft-typegen` are never released.
> Their folders here hold only a README that points
> to the new location. `tradecraft` still releases from here: it is a crate
> that points to `skillwright`.

## Home and publishing

- Each library lives in `packages/<language>/<name>/`, for example
  `packages/ts/command-seam/`. TypeScript libraries are under `packages/ts/`
  and Rust crates under `packages/rust/`.
- corpus-schema profiles and corpora are npm packages that hold Markdown and
  JSON Schema and no code. Profiles are under `packages/profiles/` and
  corpora under `packages/corpora/`, as members of the pnpm workspace, and
  `.github/workflows/profiles.yml` checks them. `packages/corpora/examples/`
  is an example pair, not a package.
- `packages/corpora/harness-reference/` is the harness reference: a private
  corpus of cited statements about coding-agent harnesses, with the tools
  that capture, lint and compile it. It is not published. Its compiled file
  ships in `packages/ts/harness-knowledge` (`@osdlc/harness-knowledge` on
  npm), and `.github/workflows/harness-reference.yml` checks both.
- `packages/profiles/system-cleanup/` and
  `packages/corpora/system-cleanup-reference/` are the system cleanup profile
  and reference: cited statements about where tools and apps keep data that
  can be reclaimed from disk. workstation-cleaner drafts its shipped
  descriptors from them
  ([drafting a descriptor](ts/workstation-cleaner/CONTRIBUTING.md#drafting-a-descriptor))
  and commits them, so its users never need the corpus. They live
  beside workstation-cleaner while it is their only user, and are not
  published yet; the reference's backlog item B-0001 says when they will be.
- TypeScript libraries are published to npm from CI with
  [Changesets](https://changesets.dev). `.github/workflows/packages-publish.yml`
  publishes through npm trusted publishing, with provenance, so no npm token
  is stored. It calls the shared release workflow,
  `.github/workflows/ts-packages-release.yml`, which other repositories call
  too ([`packages/gh-actions/ts-packages`](gh-actions/ts-packages/)). Only a
  new library's placeholder version is published by hand (see below).
- Each published npm version gets a git tag and a GitHub release named
  `<package>@<version>`, for example `@osdlc/command-seam@0.4.0`. The plain
  `vX.Y.Z` tags are earlier releases of the sdlc CLI.
- Rust crates are published to crates.io from CI with
  [release-plz](https://release-plz.dev), through
  `.github/workflows/release-plz.yml`. Each release is tagged
  `<crate>/vX.Y.Z`, for example `etag-write/v0.1.0`, and gets a GitHub
  release. The crate name keeps one crate's tags apart from another's, so
  it must be unique across `packages/rust/`.
- A crate takes the bare name when it is free on crates.io: `agent-install`,
  `detect-harness`. When the bare name is taken, it takes the `osdlc-`
  prefix: `osdlc-agent-call`, `osdlc-file-lock`. The library name is the
  package name, as Cargo makes it by default, so code writes
  `use osdlc_agent_call::…`; a caller who wants the short name renames the
  dependency in its own `Cargo.toml`. `osdlc-cli-tool`, named before this
  rule, sets `[lib] name = "cli_tool"`. The directory is the package name, as
  [S-package-shape-rs](../docs/planning/standards/S-package-shape-rs.md)
  requires.
- Composite GitHub Actions live in `packages/gh-actions/<name>/`. They are
  not published to a registry: callers reference them by path and commit,
  and all of them share one version tag, `v1`.
  [`gh-actions/README.md`](gh-actions/README.md) covers their shape.
- A library can move to its own repository later if it grows.

## Licenses

Every library is `MIT OR Apache-2.0`. A library names its license in its
manifest and keeps the license files in its directory. `pnpm run
check:packages` fails a library that declares any other license. The root
`LICENSE` of this repository applies to everything outside `packages/`.

## Package shape

Every TypeScript library and Rust crate has one shape, set out in
[S-package-shape-ts](../docs/planning/standards/S-package-shape-ts.md) and
[S-package-shape-rs](../docs/planning/standards/S-package-shape-rs.md). `pnpm run
check:packages` and `pnpm run check:crates` fail a package that drifts from it.

The development loop is `pnpm -r build` (or `pnpm --filter <package>... build`
for a library and what it depends on), then `pnpm -r typecheck` and
`pnpm -r test`. CI runs the same order: install, build, typecheck,
package-specific checks (`check:extra`), test, smoke, lint, then the package
checks. A typecheck or test on a tree with no `dist/` fails on unresolved
imports, so build first.

## Why one repository

One public repository is simpler to secure and maintain than one per library.
The libraries change together: the shared TypeScript and Prettier configs set
the rules for the others. `command-seam` links both through this workspace,
so a config change here runs against its build in CI.

## Library families

A family is a set of libraries, one per language, that do the same job, such
as the `tiered-dirs` crate and `@osdlc/tiered-dirs`. Each library in it is an
implementation. A build of one implementation for another runtime, such as
`@osdlc/tradecraft-wasm` (the crate built to WebAssembly), is a binding, not an
implementation, and keeps its own version. The rules below apply when the
implementations are hosted here. They keep the same behaviour, not the same
code. A family that states a format in a `SPEC.md`, such as `corpus-schema`, may
have one implementation so far.
[S-conformance-suites](../docs/planning/standards/S-conformance-suites.md) is
the standard.

- **Same behaviour.** For the same input, every implementation returns the
  same result or refuses it with the same error kind. The family's
  conformance suite checks it: `packages/conformance/<family>/`, listed in
  `packages/conformance/families.json`, run by every implementation's tests,
  with expected values written by the reference implementation's generator.
  `pnpm run check:conformance` checks the suites with `@osdlc/conformance-suites`;
  `packages/conformance/config.json` holds its exemptions. `tiered-dirs`,
  `agent-call`, `agent-install`, `agent-observe`, `agent-router`,
  `agent-seat`, `config-layers`, `corpus-schema`, `detect-harness`,
  `etag-write`, `file-lock`, `frontmatter-lossless`, `gfm-table`,
  `harness-knowledge`, `intersect`, `markdown-blocks`, `markdown-contract`, `markdown-corpus`,
  `markdown-link`, `markdown-tags`, `path-guard`, `ref-lease`, `typed-gh`,
  `typed-git` and
  `yaml-splice` are there.
- **Each language's idiom.** An implementation does not copy the other's names or
  signatures when that breaks its own language's habits. Rust uses
  snake_case, `Result`, traits and the standard library's words. TypeScript
  uses camelCase, thrown errors, classes and subpath exports. Values the
  suite compares, such as error kind strings, keep one spelling.
- **One-sided features are allowed.** An implementation may have an export the other
  language has no use for. Its README lists such exports.
- **Versions.** Implementations share the major and minor version. Patch releases are
  independent. `tiered-dirs`'
  [D-02](ts/tiered-dirs/docs/planning/decisions/D-02-version-line-and-stability.md)
  applies this rule to one family.
- **Skipping versions to catch up.** One implementation may release a breaking
  change before another is ready. That one then skips one or more versions to
  return to the shared major and minor. For example, if the crate is at 0.3
  while the TypeScript package is at 0.1, the package's next release is
  0.3.0, with no 0.2. A changeset cannot jump versions, so the pull request
  that catches up sets `version` in `package.json` by hand. This is the one
  case where that is allowed.
  `@osdlc/tiered-dirs` did this: its first release was 0.3.0, as its
  [D-02](ts/tiered-dirs/docs/planning/decisions/D-02-version-line-and-stability.md)
  records.

## Breaking changes

**No legacy APIs across breaking versions.** Before 1.0, and from one major
version to the next, a breaking release removes the old API. It keeps no
deprecated wrappers, aliases or re-exports for the old names. This holds for
TypeScript and Rust. Callers move once, in the release that breaks them. The
release notes list each removed or renamed item and what replaces it. In
TypeScript the release notes are the changeset summary, which becomes the
CHANGELOG. In Rust they are the hand-written CHANGELOG section for the
version. A library keeps a legacy API only when the owner decides so for that
release, and that decision says why and when the legacy API goes.

## Where changes are made

Developed here, in this repository:

- `packages/ts/tsconfig` (`@osdlc/tsconfig`)
- `packages/ts/prettier-config` (`@osdlc/prettier-config`)
- `packages/ts/command-seam` (`@osdlc/command-seam`)
- `packages/ts/gfm-table` (`@osdlc/gfm-table`)
- `packages/rust/agent-adapt` (`agent-adapt` on crates.io)
- `packages/rust/agent-install` (`agent-install`, the Rust twin of
  `@osdlc/agent-install`: installs a pinned claude, codex or cursor CLI on
  Linux or macOS, a library and an `agent-install` command; not on crates.io
  yet)
- `packages/rust/agent-observe` (`agent-observe`, the Rust twin of
  `@osdlc/observe`: a JSONL log envelope with correlation ids, a stable
  machine id, a crash-safe JSONL writer, hook payloads, agent session records,
  a process scan, reconcile and a secret redactor with no rule set yet; not on
  crates.io yet)
- `packages/rust/agent-router` (`agent-router`, the Rust implementation of
  `@osdlc/agent-router`'s pure core; not on crates.io)
- `packages/rust/agent-seat` (`agent-seat`, the Rust twin of
  `@osdlc/agent-seat`: opens an interactive coding-agent session in the
  terminal app, multiplexer or editor a person already uses, behind one host
  contract in optional parts; not on crates.io yet)
- `packages/rust/command-seam` (`command-seam` on crates.io, the Rust twin of
  `@osdlc/command-seam`: a seam for running child processes)
- `packages/rust/config-layers` (`config-layers` on crates.io)
- `packages/rust/detect-harness` (`detect-harness`, the Rust twin of
  `@osdlc/detect-harness`: finds the coding-agent harnesses on a machine and in
  a project and reads what each has configured; not on crates.io yet)
- `packages/rust/etag-write` (`etag-write` on crates.io)
- `packages/rust/finding-formats` (`finding-formats` on crates.io: reads line-oriented text,
  SARIF, JUnit XML and lcov into one small findings and facts model)
- `packages/rust/frontmatter-lossless` (`frontmatter-lossless` on crates.io)
- `packages/rust/gfm-pipe-table` (`gfm-pipe-table`, the Rust implementation of
  `@osdlc/gfm-table`: GFM pipe tables as strings and byte offsets; not on
  crates.io yet)
- `packages/rust/glob-intersect` (`glob-intersect`, the Rust implementation of
  `@osdlc/intersect`: do two globs share a path)
- `packages/rust/harness-knowledge` (`harness-knowledge`, the Rust twin of
  `@osdlc/harness-knowledge`: the compiled harness facts, shipped as a committed
  copy, and their lookup; not on crates.io yet)
- `packages/rust/idle-guard` (`idle-guard` on crates.io: idle-exit for a
  long-running server, with busy tokens, an idle timer, a tower layer and a
  clean shutdown routine)
- `packages/rust/markdown-blocks` (`markdown-blocks`, the Rust twin of
  `@osdlc/markdown-blocks`: the block kind and containers of every markdown
  line; not on crates.io yet)
- `packages/rust/markdown-contract` (`markdown-contract` on crates.io, the Rust implementation
  of `@osdlc/markdown-contract`: contracts for markdown documents, checked
  against the package's corpus)
- `packages/rust/markdown-corpus` (`markdown-corpus` on crates.io, the corpus
  model for a folder of Markdown notes: notes, links and backlinks by kind,
  tags and frontmatter, read through `vfs-seam` and refreshed incrementally)
- `packages/rust/markdown-link` (`markdown-link` on crates.io)
- `packages/rust/markdown-relink` (`markdown-relink` on crates.io)
- `packages/rust/markdown-vault-fs` (`markdown-vault-fs` on crates.io, the
  vault layer over `vfs-walk`)
- `packages/rust/note-merge` (`note-merge`: a three-way merge for two edits to
  one Markdown note, front matter by key and text by lines and then words,
  with every clash reported; a library and a Git merge driver; not on
  crates.io yet)
- `packages/rust/osdlc-agent-call` (`osdlc-agent-call`, the Rust twin
  of `@osdlc/agent-call`: one call spec for headless coding-agent CLIs, planned,
  run and normalized; not on crates.io yet)
- `packages/rust/osdlc-cli-tool` (`osdlc-cli-tool` on crates.io, imported as `cli_tool`, the Rust twin of
  `@osdlc/cli-tool`: the groundwork a standalone CLI needs over clap)
- `packages/rust/osdlc-file-lock` (`osdlc-file-lock` on crates.io, the Rust
  implementation of `@osdlc/file-lock`, so a Rust process and a Node.js process
  can hold one lock file in turn)
- `packages/rust/path-guard` (`path-guard` on crates.io)
- `packages/rust/ref-lease` (`ref-lease`, not on crates.io yet, the Rust twin of
  `@osdlc/ref-lease`: the protocol's pure half, not the git push and fetch)
- `packages/rust/schedule-spec` (`schedule-spec` on crates.io: cron and
  interval schedule math, and a plan for missed occurrences)
- `packages/rust/signed-request` (`signed-request` on crates.io:
  HMAC-SHA256 request signing and verification between two services, with a
  clock-skew window, a bounded replay cache and key rotation; optional axum
  middleware and reqwest client)
- `packages/rust/slug-collate` (`slug-collate` on crates.io)
- `packages/rust/system-model` (`system-model` on crates.io, the Rust twin of `@osdlc/system-model`)
- `packages/rust/tiered-dirs` (`tiered-dirs` on crates.io)
- `packages/rust/tradecraft` (`tradecraft` on crates.io, the CLI's old
  name. It only points to `skillwright`.)
- `packages/rust/trust-repo` (`trust-repo` on crates.io, the Rust port of the whole-repository part of
  `@osdlc/trust-repo`: per-user consent to run a repository's own scripts)
- `packages/rust/typed-gh` (`typed-gh`, not on crates.io yet, the Rust twin of
  `@osdlc/typed-gh`: typed calls over the gh CLI for part of the package's
  ground)
- `packages/rust/typed-git` (`typed-git` on crates.io, the Rust implementation of
  `@osdlc/typed-git`: a typed git client)
- `packages/rust/vfs-seam` (`vfs-seam` on crates.io, the file-access trait the
  vault crates read through, with `std::fs`, in-memory and preview
  implementations; builds for `wasm32-unknown-unknown`)
- `packages/rust/vfs-walk` (`vfs-walk` on crates.io, the folder walk over
  `vfs-seam`, with no Markdown or vault rules; builds for
  `wasm32-unknown-unknown`)
- `packages/rust/web-access` (`web-access` on crates.io, puts an axum app on
  the local network safely: listen settings, minted tokens, a request guard
  with grants and access contexts, a route permission table and a server that
  can be stopped)
- `packages/rust/yaml-splice` (`yaml-splice` on crates.io)
- `packages/ts/yaml-splice` (`@osdlc/yaml-splice` on npm, the TypeScript
  implementation of the `yaml-splice` crate, on the `yaml` package)
- `packages/ts/etag-write` (`@osdlc/etag-write` on npm, the crate's TypeScript implementation)
- `packages/ts/file-lock` (`@osdlc/file-lock` on npm, cross-process exclusive
  file locks: a held lock with an owner token and a staleness rule, and a short
  critical section; the `osdlc-file-lock` crate is its Rust implementation)
- `packages/ts/frontmatter-lossless` (`@osdlc/frontmatter-lossless` on npm,
  the TypeScript implementation of the `frontmatter-lossless` crate)
- `packages/ts/color` (`@osdlc/color` on npm, sRGB colour arithmetic for
  contrast checks)
- `packages/ts/agent-call` (`@osdlc/agent-call` on npm, one call spec for
  headless coding-agent CLIs)
- `packages/ts/agent-install` (`@osdlc/agent-install` on npm, installs a
  pinned claude, codex or cursor CLI on Linux or macOS, the cursor download
  checked against its SHA-256; a library and an `agent-install` command for CI)
- `packages/ts/agent-router` (`@osdlc/agent-router` on npm, picks the
  coding-agent CLI, model and effort to launch: a model catalogue, a resolver
  for references such as `claude/opus@high`, and an ordered profile walk with
  fallbacks and an author rule for reviews)
- `packages/ts/agent-seat` (`@osdlc/agent-seat` on npm, opens an interactive
  coding-agent session in the terminal app, multiplexer or editor a person
  already uses, behind one host contract in optional parts)
- `packages/ts/review-state` (`@osdlc/review-state` on npm once published,
  the review state of a pull request as JSON on a git ref with
  compare-and-swap writes, shared by the agent that reviews and the one that
  answers, plus the `review-state` command that also posts reviews, replies
  and comments through `gh`)
- `packages/ts/process-table` (`@osdlc/process-table` on npm, reads the
  process table on macOS and Linux: every process with its parent and command
  line, and per process the terminal, start time, environment, working folder
  and exact arguments; read-only, used by `agent-seat`)
- `packages/ts/mac-vm` (`@osdlc/mac-vm` on npm once published, throwaway macOS
  VMs on Tart for tests that need a real login session, launchd and restarts:
  clone, run headless with shared folders, exec, copy files, reboot, delete;
  it touches only VMs named `macvm-…` and runs only `tart` on the host; a
  library and a `mac-vm` command)
- `packages/ts/macos-procargs` (`@osdlc/macos-procargs` on npm, reads how a macOS
  process was started: every argument apart and whole, the executable path and
  the starting environment, from the kernel through Node.js's `node:ffi`;
  TypeScript only, reads on Node.js 26.9 or later and returns null elsewhere)
- `packages/ts/observe` (`@osdlc/observe` on npm, a JSONL log envelope with
  correlation ids, a secret redactor in front of the writer, one envelope for
  agent hook payloads, agent session records, a process scan and reconcile)
- `packages/ts/tiered-dirs` (`@osdlc/tiered-dirs` on npm, machine-local
  directories by tier and home, the TypeScript implementation of the `tiered-dirs` crate)
- `packages/ts/markdown-contract` (`@osdlc/markdown-contract` on npm,
  contracts for markdown documents: one parse gives findings with lines and a
  typed model; contracts in TypeScript or YAML, a folder runner and a CLI)
- `packages/ts/corpus-schema` (`@osdlc/corpus-schema` on npm, the validator
  for the [corpus-schema spec](./conformance/corpus-schema/SPEC.md): what a
  corpus declares about itself, typed records kept as Markdown, YAML and JSON
  files in a folder, checked against the schemas, ids and links the folder
  holds; a library and a `corpus-schema` command)
- `packages/ts/corpus-query` (`@osdlc/corpus-query` on npm, queries over one
  corpus-schema corpus: describe its types, find records by filter and
  full-text search, read a record with its references and backlinks, walk
  references and count field values; one core behind a TypeScript API, a
  `corpus-query` command, a REST server and an MCP server)
- `packages/ts/corpus-site` (`@osdlc/corpus-site` on npm, an Astro
  integration that publishes a corpus-schema corpus as a static site: a page
  for each type with filters and search, a page for each record, the corpus
  as JSON files, and Vue composables and components for pages of your own)
- `packages/ts/markdown-blocks` (`@osdlc/markdown-blocks` on npm once
  published, one per-line block map for markdown: the block kind of every
  line, the block quotes and list items around it and where its text starts,
  by CommonMark's block phase with GFM tables and frontmatter, and a filtered
  line generator; the `markdown-blocks` crate is its Rust twin)
- `packages/ts/markdown-link` (`@osdlc/markdown-link` on npm, wikilink and
  relative markdown link parsing with spans, and the code lexer that keeps
  links in code out; the TypeScript implementation of the parsing half of the
  `markdown-link` crate)
- `packages/ts/markdown-corpus` (`@osdlc/markdown-corpus` on npm, a
  one-time scan of a folder of markdown notes into each note's frontmatter,
  tags, links, embeds and backlinks, or the same index built from note data;
  the TypeScript side of the `markdown-corpus` crate, with known differences in
  the walk, link resolution and symbolic links; every export is experimental)
- `packages/ts/vault-graph-core` (`@osdlc/vault-graph-core`, private and
  temporary, never on npm: a pure builder that turns note facts into a graph of
  notes, links, attachments and unresolved targets; its parts will move into
  other libraries)
- `packages/ts/markdown-vault-bases` (`@osdlc/markdown-vault-bases` on npm,
  a tool and library that runs Obsidian Bases (`.base`) queries over a
  `@osdlc/markdown-corpus` index, with no Obsidian app)
- `packages/ts/markdown-render` (`@osdlc/markdown-render` on npm, markdown to
  HTML on unified and remark for CommonMark, GFM and the Obsidian extensions,
  with injected link resolution and sanitized output; framework-free)
- `packages/ts/markdown-render-vue` (`@osdlc/markdown-render-vue` on npm, Vue 3
  components over `@osdlc/markdown-render`: `<MarkdownRender>` and the
  `NoteSource` context)
- `packages/ts/markdown-vault-astro` (`@osdlc/markdown-vault-astro` on npm, brings
  Obsidian-vault markdown, wikilinks and embeds, into Astro content collections:
  a vault-to-content transform, a remark plugin and a CLI)
- `packages/ts/path-guard` (`@osdlc/path-guard` on npm, a path containment
  guard: lexical validation, then a symlink-aware proof that a path stays
  inside its root; the TypeScript implementation of the `path-guard` crate)
- `packages/ts/typed-git` (`@osdlc/typed-git` on npm, a typed git client for
  TypeScript, in a synchronous and an awaitable form; each verb declares what
  absence means for it, every other failure throws, and `try` returns a
  classified `Result`)
- `packages/ts/result` (`@osdlc/result` on npm, a plain-object `Result` and a
  `Failure` shape for people: `kind`, `message`, `hint`, `detail`, `cause`)
- `packages/ts/typed-gh` (`@osdlc/typed-gh` on npm, a typed GitHub client for
  TypeScript over the gh CLI; a total PullRequest, Review and CheckRun model,
  pure argv builders and parsers, and a client with three ways to call:
  a call returns a value or throws, `try` returns a classified `Result`, and
  `soft` returns `null` for a failed query)
- `packages/ts/intersect` (`@osdlc/intersect` on npm, a path-pattern overlap
  engine: do two globs share a path, with a witness path, a registry and an
  optional filesystem layer)
- `packages/ts/markdown-editor` (`@osdlc/markdown-editor`, not on npm yet: an
  Obsidian-style live-preview markdown editor for CodeMirror 6 with a Vue 3
  wrapper; edits replace exact ranges, so a note round-trips byte for byte)
- `packages/ts/spec-query` (`@osdlc/spec-query` on npm, minimal diffs against a
  defaults object and a readable query string over them, so view state can
  live in a URL)
- `packages/ts/pack-document` (`@osdlc/pack-document`, not on npm yet: the document
  pack for pack-schema, the frontmatter base every markdown document carries and
  the OKF provenance records, with TypeScript types)
- `packages/ts/pack-intent` (`@osdlc/pack-intent`, not on npm yet: the intent
  pack for pack-schema, the principles, standards, decisions, drivers, products,
  capabilities, terms and references of a project, with TypeScript types, JSON
  Schema and a validator)
- `packages/ts/pack-schema` (`@osdlc/pack-schema` on npm, reads packs,
  versioned bundles of YAML files that declare kinds, records, enums and
  relations, and emits TypeScript types, JSON Schema, zod schemas and
  corpus-schema profiles; a library and a `pack-schema` command)
- `packages/ts/pack-system` (`@osdlc/pack-system` on npm, the system
  pack for pack-schema, the kinds and relations of a system model, with
  TypeScript types, JSON Schema and a validator)
- `packages/ts/pack-sdlc` (`@osdlc/pack-sdlc`, not on npm yet: the sdlc pack
  for pack-schema, the work items, milestones, backlog, roadmaps, friction and
  notes of a project, with TypeScript types, JSON Schema and a validator)
- `packages/ts/system-model-contract` (`@osdlc/system-model-contract` on npm, the
  contract of a system model, the kind and relation registry, the instance format and the
  query, producer, resolver and store ports; the wire graph is `system-model`)
- `packages/ts/system-model-views` (`@osdlc/system-model-views` on npm: view models
  over the system-model query port, a client and a handler for a static read API; no UI
  framework)
- `packages/ts/system-model-views-vue` (`@osdlc/system-model-views-vue` on npm: Vue 3
  components that draw those view models, a treemap SVG renderer and a custom element)
- `packages/ts/calendar-layout` (`@osdlc/calendar-layout`, not on npm yet: where
  events sit in a calendar, as numbers: time-zone-aware day splitting, lanes for
  overlapping events with a "+N" fold, month and all-day bars, the current-time
  line and paging between views; no framework, no markup)
- `packages/ts/command-palette` (`@osdlc/command-palette` on npm: the
  behaviour of a command palette without its looks, with filtering, active-row
  movement, scope chips, async sources, page contributions and
  recents; a core with no framework and a headless Vue 3 layer at `./vue`)
- `packages/ts/panes-vue` (`@osdlc/panes-vue` on npm, a Vue 3 pane-layout primitive:
  resizable, collapsible and hideable regions in a row or column, themed
  through `--pane-*` variables)
- `packages/ts/node-tree-vue` (`@osdlc/node-tree-vue`, not on npm yet: a Vue 3
  tree that opens one level at a time over a paged node source, with branch
  caching, a multi-root scope that survives a failing item, reveal and a
  keyboard-navigable pane; themed through `--ds-*` variables)
- `packages/ts/code-editor` (`@osdlc/code-editor`, not on npm yet: a CodeMirror 6
  editor for one file's text, with a grammar picked by file extension and loaded
  on demand and unified diff lines; a core with no framework and a Vue 3
  component at `./vue`; themed through `--ds-*` variables)
- `packages/ts/frontmatter-edit` (`@osdlc/frontmatter-edit` on npm, set or
  remove top-level keys in a Markdown note's YAML frontmatter and rewrite only
  those keys' lines, so a one-field change is a one-line diff)
- `packages/ts/ui` (`@osdlc/ui`, not on npm yet: a Nuxt layer of Vue components
  built on Nuxt UI that take colour, spacing and type from `--ds-*` design
  tokens, with a neutral default theme, opt-in presets and a data grid and a
  schema form; it ships as source, in the Nuxt layer shape)
- `packages/ts/markdown-ui` (`@osdlc/markdown-ui`, not on npm yet: a Nuxt layer
  for viewing and editing Markdown notes, with one `MdSurface` component in
  read, live and source modes and the toolbar, find, outline and link chrome
  around it; built on `@osdlc/ui`, `@osdlc/markdown-editor` and
  `@osdlc/markdown-render`; it ships as source, in the Nuxt layer shape)
- `packages/ts/app-frame` (`@osdlc/app-frame`, not on npm yet: a Nuxt layer for
  the frame of a desktop-style app, with a sidebar, title bar, command palette
  and panes, and registries that modules fill in for commands, panels,
  settings, context menus and deep links; built on `@osdlc/ui`; it ships as
  source, in the Nuxt layer shape)
- `packages/ts/app-frame-terminal` (`@osdlc/app-frame-terminal`, not on npm yet: a
  Nuxt layer that mounts `@osdlc/terminal-vue` in `@osdlc/app-frame`, with the
  terminal frame module's plugin, a panel with tabs and splits, its settings
  section, the Tauri capability and a mapping of the `--terminal-*` variables
  onto the `--ds-*` tokens; it ships as source, in the Nuxt layer shape)
- `packages/ts/terminal-vue` (`@osdlc/terminal-vue` on npm, a Vue 3
  front end for a PTY terminal session host, with the binary frame codec,
  Tauri and WebSocket transports, an ack-paced client and an xterm 6 view,
  themed through `--terminal-*` variables)
- `packages/ts/detect-harness` (`@osdlc/detect-harness` on npm, finds the
  coding-agent harnesses on a machine and in a project and reads what each has
  configured; read-only, with secrets redacted)
- `packages/ts/config-layers` (`@osdlc/config-layers` on npm, a CLI tool's
  project and machine config files and the check a command runs before it
  starts; the TypeScript implementation of the `config-layers` crate)
- `packages/ts/cli-tool` (`@osdlc/cli-tool` on npm, what a standalone CLI
  needs first: an output seam, exit codes, flags declared once, running an
  installed tool from a development checkout)
- `packages/ts/trust-repo` (`@osdlc/trust-repo` on npm, per-repository consent
  to run a repository's own scripts: a marker store, an exec gate and a path
  and owner policy over it)
- `packages/ts/code-host` (`@osdlc/code-host` on npm, the `CodeHost` port for
  pull requests with GitHub and Forgejo adapters, a host selector and auth
  checks)
- `packages/ts/pr-update` (`@osdlc/pr-update` on npm, a tool and library that
  brings pull-request branches up to date: survey, rebase with a merge
  fallback, a conflict ladder and a repair port)
- `packages/ts/system-model` (`@osdlc/system-model` on npm, a repository's
  system model: the `SystemGraph` wire contract and its host ports, plus what
  a repository contains, its packages, ecosystems and tools described once
  with their roles, and the tasks its runners expose; built-in tools ship as
  plugin entries)
- `packages/ts/wayfinder` (`@osdlc/wayfinder` on npm, the `way` command: browse
  and run every task in a repository from a terminal UI, a live web view or
  JSON, built on `@osdlc/system-model`)
- `packages/ts/ux` (`@osdlc/ux` on npm, design tokens for a tool's web page
  and terminal UI: a CSS sheet for light and dark, ANSI codes at the
  detected color level, color detection, and helpers for printing untrusted
  text)
- `packages/ts/npm-binary` (`@osdlc/npm-binary` on npm, ships a compiled
  binary through npm as one launcher package plus one `os`/`cpu`-gated package
  per platform: platform names, the two `package.json` shapes, a
  dependency-free Node launcher, platform-first publishing, cargo's target
  directory, and the release steps around them, from the version check to the
  Homebrew formula)
- `packages/ts/repo-cleaner` (`@osdlc/repo-cleaner` on npm, a tool and library
  that finds the branches, worktrees and remote branches that have been merged
  and can go away, with the evidence and the command for each, and applies an
  approved plan compare-and-swap)
- `packages/ts/workstation-cleaner` (`@osdlc/workstation-cleaner` on npm, a tool and
  library that runs machine cleanup as plugins, each proposing candidates and
  objecting to others', through one plan, one re-check and one receipt)
- `packages/ts/rule-review` (`@osdlc/rule-review` on npm, a tool and library
  that reviews a change against the `CLAUDE.md` and `AGENTS.md` files that
  govern it, one headless agent judgement per rule file, and runs a folder of
  path-scoped check scripts)
- `packages/ts/conformance-suites` (`@osdlc/conformance-suites` on npm, the `conformance-suites`
  command that checks the library families' suites in
  `packages/conformance/` against
  [S-conformance-suites](../docs/planning/standards/S-conformance-suites.md)
  and runs their generators; any repository with the same layout can use it)
- `packages/ts/package-checks` (`@osdlc/package-checks` on npm, the
  `package-checks` command: the TypeScript and Rust package shape, the
  packed tarball in a clean consumer, breaking changes to crates and to
  TypeScript packages, the packages a pull request affects, and staging a
  new package on npm;
  `package-checks.json` holds a repository's own settings)
- `packages/ts/ref-lease` (`@osdlc/ref-lease` on npm, compare-and-swap leases
  on git refs: create, replace and delete a ref at any git remote only if it
  still holds the sha you read, through `git push --force-with-lease`, with the
  payload as canonical JSON in the ref's commit)
- `packages/ts/story-harness` (`@osdlc/story-harness` on npm, a component's
  static Storybook build as its test harness: exact Linux screenshot
  baselines from a pinned Playwright container, Playwright helpers for
  interaction and perf specs, an in-page metrics hook and a perf report that
  parallel workers merge)
- `packages/ts/code-stats` (`@osdlc/code-stats` on npm once published, a tool
  and library that counts lines of source by kind for a tree or a change, says
  what each line of a change did (added, removed, changed, moved), writes
  pull-request descriptions from that, and writes the review-prep manifest for
  a change: kept and dropped files, review groups by package root and
  reading-order flags)
- `packages/ts/ecosystem` (`@osdlc/ecosystem` on npm once published, the
  settings every osdlc tool shares, one module per concern: the family's
  directories, and `repositories.yaml` with the roots to scan and finding a
  person's checkouts of a repository by their `origin`)
- `packages/ts/json-canvas-core` (`@osdlc/json-canvas-core` on npm, the model
  for JSON Canvas documents: types, validation, an immutable operation engine
  with undo and redo, geometry and a view model)
- `packages/ts/json-canvas-vue` (`@osdlc/json-canvas-vue` on npm, a Vue 3 board that draws and edits a JSON Canvas document on
  `@osdlc/json-canvas-core`, with undo, node components, a read-only mode and
  a sanitizing markdown seam)
- `packages/ts/graph-canvas-vue` (`@osdlc/graph-canvas-vue`, not on npm yet: a Vue 3
  component that draws a force-directed graph in 2D or 3D from pre-resolved
  styles, with a palette read from `--d-viz-*` custom properties)

The development repository will take each TypeScript library from npm, like
any other consumer. Today it still keeps its own copies. Open issues and pull
requests here.

### Releasing a TypeScript library

1. In the pull request that makes a change users can see, add a changeset:
   run `pnpm changeset` at the repository root, pick the libraries and the
   bump, and write the summary. It lands in `.changeset/` and becomes the
   CHANGELOG entry. Start the summary with the
   [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) group it belongs
   to: `Added:`, `Changed:`, `Deprecated:`, `Removed:`, `Fixed:` or
   `Security:`. A summary without one goes under Changed. Start a breaking
   change's summary with `**Breaking:**`, before or after the group:
   `**Breaking:** Removed: the --old flag.`
   A breaking change takes a minor bump before 1.0 and a major bump from
   1.0. On a pull request, `package-checks ts-api` in the `verify` job
   compares each changed package's built type declarations with its latest
   release on npm, and fails when an export, entry point or property is
   removed, a property becomes required, or a function needs more arguments
   or takes fewer, unless a changeset gives the package that bump and has a
   `**Breaking:**` line. It does not compare the types themselves, so
   reviewers still check.
   Do not edit `version` or `CHANGELOG.md` by hand, except for a library's
   [first release](#publishing-a-new-library-for-the-first-time) and when an
   implementation skips versions to catch up (see
   [Library families](#library-families)).
2. When the pull request merges, `packages-publish.yml` opens or updates one
   "Version Packages" pull request. It bumps each library's version and
   writes its CHANGELOG from the pending changesets. The root
   `version-packages` script does this, then runs
   `pnpm install --lockfile-only`, then rewrites the checked-in files that
   name a version, such as wayfinder's `schema/config.json`. The lockfile
   step is needed because `changeset version` rewrites the version ranges
   that packages use for each other, and the Version Packages pull request's
   `pnpm install --frozen-lockfile` fails if `pnpm-lock.yaml` still holds the
   old ranges.
   `scripts/changeset-version.ts` runs `changeset version` for the script and
   then rewrites each new CHANGELOG entry in Keep a Changelog form: the
   heading `## [1.2.0] - 2026-12-21`, with the date the pull request was last
   updated (UTC), the items under their groups, the "Updated dependencies"
   lines as one item, and the entry under an `## [Unreleased]` heading. It
   changes only the new entries; older ones stay as they are.
   `pnpm run check:changelogs` fails, in CI too, when a public package's
   version has no dated heading, or when there are notes under
   `## [Unreleased]`.
3. The osdlc-release GitHub App opens the Version Packages pull request, so
   its checks start on their own. Merge it when `test` and `verify` pass.
4. On that merge, `packages-publish.yml` runs `verify` on Linux and the
   package checks again, then tests every library on macOS, and only if that
   passes publishes every library whose version is not on npm yet. The macOS
   job can wait an hour or more for a runner, and when GitHub gives up on it,
   `retry-no-runner.yml` starts it again; a push with nothing to publish does
   not start it. The publish happens on every push to main, also while new
   changesets are pending, and it updates the Version Packages pull request
   only after the publish has succeeded. So a version set on main always
   reaches npm before a later Version Packages pull request can replace it.
   A version already on npm is skipped, so re-running a failed run is safe.
   If `publish` fails on the npm side, fix the trusted publisher setting on
   npmjs.com and re-run the failed jobs.
5. Each published version gets the tag `<name>@<version>` and a GitHub
   release with its CHANGELOG entry. The tag goes on the commit on main that
   set the version, normally the Version Packages merge. If the library's
   folder changed after that commit, before the publish ran, the tag goes on
   the commit that was published instead, and the run warns.

### Withdrawing a release

Prefer `npm deprecate` to unpublishing. A deprecated version still installs,
and the message tells users what to do.

```sh
npm deprecate @osdlc/<name>@<version> "Broken: use <fixed version>"
```

Then release a fixed version through the normal flow.

npm refuses `npm unpublish` once another public package depends on the
package. Even without dependents, npm allows an unpublish after 72 hours only
for a package with fewer than 300 downloads in the last week and a single
owner. A version number that has been published cannot be used again, even
after an unpublish. Unpublishing is for a
mistake caught within hours, such as a leaked secret, and the owner does it.

### Publishing a new library for the first time

`pnpm exec package-checks publish` finds every library, TypeScript and Rust,
that needs its first release and publishes it (build the package checks first:
`pnpm run build:tooling`). It shows the plan, checks the npm, crates.io and
GitHub logins, and asks before it starts. `--dry-run` publishes nothing. When
crates.io takes no more new crates for a while, it waits and goes on. It does
the steps below for npm packages, and those of
[Releasing a Rust crate](#releasing-a-rust-crate), rule 3, for crates.
`package-checks unpublished` only lists the libraries, and
`package-checks logins` only checks the logins.

The pull request that adds a library writes its first CHANGELOG entry by
hand, under `## [<version>] - <date>`, because no `changeset version` run
writes one for the first release. `pnpm run check:changelogs --write` moves
notes from `## [Unreleased]` under that heading, dated today.

npm can only set up trusted publishing on a package that already exists, so
CI cannot publish a new library's first version. Before its first release
the owner does the two steps below.
`pnpm exec package-checks stage packages/ts/<name>` does both, and skips a
step that is already done (build the package checks first:
`pnpm run build:tooling`). `--dry-run` builds the package and
shows what it would publish, without changing anything on npm.

1. The owner publishes a real build as a placeholder version, `0.0.1-stage`:
   set the version to `0.0.1-stage` without committing it, run
   `pnpm run build` and `pnpm pack`, then
   `npm publish ./<tarball>.tgz --access public --tag stage`. Use
   `pnpm pack`, not `npm pack`: it rewrites `workspace:` and `catalog:`
   versions. npm reserves `0.0.0-stage`. npm points `latest` at a new
   package's first version even with `--tag`, so the placeholder is `latest`
   until the first CI release moves it. The placeholder stays on npm.
2. The owner adds a GitHub Actions trusted publisher with permission to
   publish: repository `osdlc/osdlc`, workflow `packages-publish.yml`, and
   no environment. The script runs `npm trust github`, which needs npm 11.15
   or later and two-factor authentication on the account. The same settings
   are on npmjs.com under the package's Settings, Trusted publisher.

Until then, `packages-publish.yml` stops before publishing and names the
library that is not on npm yet.

### Releasing a Rust crate

Rust crates are released by `.github/workflows/release-plz.yml` with
[release-plz](https://release-plz.dev). Its settings are in
`packages/rust/release-plz.toml`.

1. On each push to `main`, release-plz opens or updates a release pull
   request. It bumps the version and changelog of each crate with unreleased
   changes. Merge it when its checks pass.
2. On each push to `main`, the workflow also checks crates.io. When a
   crate's version is not published yet, it runs clippy and the tests of every
   crate on Linux, macOS and Windows. Once they pass, the release job waits for
   approval of the `crates-io` environment. Once approved, it publishes the
   crate, tags it `<name>/vX.Y.Z` and creates a GitHub release.
3. The owner publishes a new crate's first release from their machine, because
   crates.io can only add a trusted publisher to a crate that already exists:
   `pnpm exec package-checks first-release <crate> ...` (build the package
   checks first: `pnpm run build:tooling`). It releases `main` as it is on
   GitHub and works on a crate that is held back (rule 7). It publishes the
   crate, adds the trusted publisher (repository `osdlc/osdlc`, workflow
   `release-plz.yml`, environment `crates-io`) and creates the tag and the
   GitHub release. It asks before it publishes, and a re-run skips what is
   done. `--dry-run` builds and packages the crate and uploads nothing.
   It needs `gh` logged in as an admin, for the tag, and a
   [crates.io token](https://crates.io/settings/tokens/new) with the scopes
   `publish-new` and `trusted-publishing`, stored by `cargo login` or set in
   `CARGO_REGISTRY_TOKEN`. Later releases go through the workflow and need no
   token.
   A crate that is not held back can instead have its first release from the
   workflow, with the shared `CARGO_REGISTRY_TOKEN` in the `crates-io`
   environment. Run the command after it to add the trusted publisher.
4. One run uses one credential, so a push must not hold both a crate's first
   release and a new version of a crate already on crates.io. The workflow
   refuses such a run and says how to split it.
5. If the crate is published but the tag or the GitHub release fails, do not
   re-run the job to publish again: crates.io already has the version, so
   the next run skips the crate and never tags it. Create both by hand on
   the commit that was released (the tag ruleset lets an admin do this).
   For example, for etag-write 0.1.0: `git tag etag-write/v0.1.0 <sha>`,
   `git push origin etag-write/v0.1.0`, then
   `gh release create etag-write/v0.1.0 --title "etag-write v0.1.0"` with
   the CHANGELOG section as the notes.
6. A crate that is not released, such as the `agent-router` twin, has
   `publish = false` in its `Cargo.toml` and `release = false` for it in
   `packages/rust/release-plz.toml`. The workflow and release-plz then skip
   it. List it in `unreleasedCrates` in the root `package-checks.json` too, so
   `unpublished` and `first-release` leave it out.
7. A crate's first release is held back when other crates are waiting for
   trusted publishing: it waits for that run, because one run uses one
   credential (rule 4). A crate that needs another crate's new version in
   the same run does not wait: release-plz publishes the dependency first,
   and the `release-plz` dry run in `rust-ci.yml` points every unpublished
   crate at its local directory, so it can verify the dependent before
   either is on crates.io.
   Hold it with `publish = false` in its `Cargo.toml` and a `[[package]]`
   entry with `publish = false` and `release = false` in
   `packages/rust/release-plz.toml`.
   Once what it waits for is out, remove both in a pull request of its own.
   Held now (each crate's `Cargo.toml` names what it waits for):
   - `gfm-pipe-table`, until its first release can have a release-plz run of
     its own: it needs `CARGO_REGISTRY_TOKEN` (rules 3, 4 and 7).
   - `ref-lease`, `agent-install`, `harness-knowledge`, `detect-harness`,
     `osdlc-agent-call`, `agent-seat`, `agent-observe`, `typed-gh` and `markdown-blocks`, until their owner
     publishes each one's first release from their machine (rule 3).

#### Versions and breaking changes

- A pull request with a breaking change sets the crate's new version in the
  crate's `Cargo.toml` itself. Before 1.0, bump the minor: 0.2.2 becomes
  0.3.0. From 1.0, bump the major. Also update the crate's `version` in
  `[workspace.dependencies]` when it is listed there.
- Do not use `!` or `BREAKING CHANGE` in a pull request title. release-plz
  would bump the minor for it. The version is set in `Cargo.toml`.
- A non-breaking change leaves the version alone. release-plz bumps the
  patch in its release pull request.
- A bumped version is not on crates.io, so the push that merges it starts a
  release. Once the tests pass and the `crates-io` environment is approved, the
  crate is published and tagged. No release pull request is needed.
- Pull requests are squash-merged, and the squash commit takes the pull
  request title. release-plz writes the CHANGELOG from commits, so the title
  becomes a CHANGELOG line. Write it for readers.
- For a change that does not bump the version, do not write a CHANGELOG
  entry by hand. release-plz generates it in the release pull request.
- A pull request that bumps the version writes the CHANGELOG section for
  that version by hand, with its own entries. It goes as its own section,
  below the `## [Unreleased]` heading, for example
  `## [0.3.0] - 2026-10-17`. Without it, the GitHub release takes the notes
  of the previous section, because the release runs before any release pull
  request.
- release-plz never adds to a hand-written section. That section is the only
  record for that version. Approve the release before merging more changes
  to that crate, or add those changes to the section by hand.
- The `semver-version` job in `.github/workflows/rust-ci.yml` runs
  cargo-semver-checks on each changed crate that is on crates.io. When it
  finds a breaking change and the version is not bumped, the job fails and
  names the version to set. A change to the workspace `Cargo.toml` or
  `Cargo.lock` checks every published crate. cargo-semver-checks misses some
  breaking changes, such as a changed return type or a break that comes
  from a dependency's types, so reviewers still check.

## Working on a library

Run `mise install` at the repository root first. It installs Node, pnpm, Rust
and the other tools CI uses, at the same versions.
[docs/developer-tools.md](../docs/developer-tools.md) lists them, and says how
to change a version.

### TypeScript

The repository root is a pnpm workspace that holds only `packages/ts/*`.

```sh
pnpm install
pnpm run typecheck
pnpm run build
pnpm run test
```

The root scripts run each library's script of the same name.

The repo tooling needs Node 24 or newer (`engines.node` in the root
`package.json`). The scripts in `scripts/` are TypeScript that Node runs
directly by stripping the types, with no build step, so write them in erasable
syntax only (no `enum`, `namespace` or parameter properties).
`pnpm run typecheck:scripts` checks them. The package checks and the
conformance-suites check are packages, `@osdlc/package-checks` and
`@osdlc/conformance-suites`; `pnpm run build:tooling` builds both, and the root
scripts run their commands. The libraries themselves still support Node 22.

`.github/workflows/packages-ci.yml` runs these and the smoke checks on Linux,
on Node 22, 24 and 26, and on macOS, on Node 22 only because hosted macOS
runners are short. The package checks run on Linux with Node 24 only. It
does so by calling the shared CI workflow,
`.github/workflows/ts-packages-ci.yml`, whose jobs report as
`packages / changes` and `packages / verify (<os>, node <n>)`.
On a pull request it checks only the libraries the pull request changed and
the ones that depend on them, and on a merge queue group the same for what the
group adds to its base. `package-checks affected` picks them. It
lists the shared files that make it check every library, and the root
`package-checks.json` adds this repository's own. A change to
`pnpm-lock.yaml` picks the libraries whose installed dependencies it
changes, and every library only when it changes those of the root or of a
library listed as shared, such as package-checks. path-guard also runs on
Windows. The `packages / verify` jobs always report, so they are the checks
to require.
The libraries that start programs or resolve paths also run on Windows as
tier 2 (`.github/workflows/packages-windows-tier2.yml`). Tier 2 reports, but
never fails a pull request or blocks a release.

A library can have a smoke check: `tests/smoke.mjs`. It runs the built package
under Node. It imports the package by name, so Node resolves it through
`exports` as a consumer would. The library needs an `exports` field for this:
`pnpm run smoke` relies on Node's self-reference by package name, which works
only with `exports`. The check is not in `files`, so npm users do not get it.
Two things run it:

- The library's `smoke` script, `node tests/smoke.mjs`, run by
  `pnpm run smoke`. Here the name resolves to the library's own `dist/`.
- `pnpm run check:packages`. It installs the packed tarball into an empty
  project, copies the smoke check there and runs it, so the name resolves to
  the installed tarball. The file must not import other files from the
  repository.

The name has no `.test.` part, so the test runner does not pick it up.

A library can add checks of its own with a `check:extra` script, which CI runs
after `typecheck` (`pnpm --filter ... --if-present run check:extra`). The shared
shape pins `typecheck`, so anything package-specific goes here. typed-git uses
it to type-check its source under TypeScript 5.9: `"check:extra": "pnpm run
typecheck:ts59"`. A library without the script is skipped. The script passes or
fails by its exit code. A misspelt script name is skipped without a warning.

### Rust

`packages/rust/` is a Cargo workspace. Each crate is listed in `members` in
`packages/rust/Cargo.toml` and takes the shared fields (edition, MSRV,
license, repository) and lints from it. `packages/rust/rust-toolchain.toml`
pins the compiler, and rustup installs it on first use.
`.github/workflows/rust-ci.yml` runs clippy and the tests on Linux, macOS
and Windows, and the format check, docs and `cargo package` on Linux. It
also tests on the MSRV and with minimal dependency versions, and builds the
vault crates for `wasm32-unknown-unknown`. On a pull request it checks
that a breaking change bumps the version. Its `rust` job is the one check to
require.

On a pull request it checks only the crates the pull request changed and the
ones that depend on them. `package-checks affected-crates` picks them, and
its [README](ts/package-checks/README.md#what-a-change-picks) says what a
change picks. The root `package-checks.json` lists the files that check
every crate (`rustShared`), the packages the crate checks run
(`rustTooling`), and the folders outside a crate that its tests read
(`rustReads`). A crate whose tests read a file outside its own folder and
its family's suites must be listed in `rustReads`, or a change to that file
does not run them. A push to main checks every crate when it changed one.

```sh
cd packages/rust
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```
