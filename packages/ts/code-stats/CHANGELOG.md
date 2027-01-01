# @osdlc/code-stats

## [Unreleased]

## [0.5.0] - 2026-12-29

### Changed

- c117098: `code-stats diff <pr> --comment` keeps the statistics in one conversation comment on the PR, found by its first line `<!-- code-stats:comment -->`: a run edits it, posts it when there is none, and leaves it when it already holds the table. A table too long for a comment is cut at a line end. `writePrComment(pr, block, options)` does the same from the library and says whether it posted, edited or left the comment, with its URL.
- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.4.1] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.28.0
  - @osdlc/system-model@0.13.0
  - @osdlc/typed-gh@0.23.0

## [0.4.0] - 2026-12-25

### Changed

- 065fdce: Files on documentation paths count as docs, and a count can be rolled up by package.

  - **Breaking: documentation paths.** A file on a path GitHub linguist's `documentation.yml` lists is in the `docs` group: anything under `docs/`, `examples/`, `demo/`, `samples/` or `man/` at the repository's root, and files such as `LICENSE`. An HTML page or a script there was `source`, `tests` or `other`, so those groups get smaller, in `count` and in `diff`, `describe` and `prep`. A change to such a file is in the `docs` change category, and its public API delta and complexity are not measured. `prep` and the risk list of `describe` still take a test there, such as `examples/a.test.ts`, for a test. The totals by kind do not change. A name such as `README` does not make code docs: `readme.test.ts` is still a test. `-linguist-documentation` in `.gitattributes` turns the rule off for a path, and `DEFAULT_RULES.docs` lists the globs.
  - `countByOwner(report, directories)` sums a detailed count for each directory: `own` for the files whose deepest directory it is, and `total` for everything under it, each with the report's `files`, `lines`, `kinds`, `languages` and `groups`.
  - `countDirectory` on a directory below the repository's root applies the built-in group rules to paths from that root, so a file has the same group whichever directory is counted.
- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/command-seam@0.16.3
  - @osdlc/gfm-table@0.5.3
  - @osdlc/path-guard@0.3.3
  - @osdlc/system-model@0.12.2
  - @osdlc/typed-gh@0.22.2
  - @osdlc/typed-git@0.25.3

### Security

- fd7f7a4: the installed command no longer hands off to the copy of this package in the `node_modules` of the repository you stand in, so a repository cannot choose which copy of the tool runs. To run the version a project pins, start the command there with `npx --no-install` or `pnpm exec`. `dev link` works as before.

## [0.3.8] - 2026-12-23

### Changed

- de3ebca: `countTree` and `count --rev` accept paths on Windows when the working directory is reached through an 8.3 short name such as `RUNNER~1`. The working directory and the repository root are resolved to their canonical form before they are compared, so a path inside the repository is no longer reported as outside it. An absolute path to the repository, or to a file or folder in it, is also accepted on every platform when it is written through a symbolic link or a short name. A tracked symbolic link at the end of the path is still taken as the link itself, not its target, so it adds no lines.
- Updated dependencies:
  - @osdlc/system-model@0.12.1

### Fixed

- d92e304: exports missed or invented in the API delta, files `count` left out though git lists them, wrong dependency bumps, and Markdown read wrongly after some fences.

  - **Exported API:** a file with CRLF line ends reported none of its declarations. Code quoted in a multi-line template or string (`export const x` in a generator's template), and a string that opens with `export { a }`, counted as the file's own. A Rust signature was cut at the `;` of an array type or the `{` of a const argument, so `f(x: [u8; 4], y: u8)` could change unseen, and a new value of a Rust `const` or `static` counted as a change. So did a new member of a one-line `const enum`. `export type * from` was not read. A `/*` in JSX text could hide the exports after it; with `typescript` installed, it no longer does in a file that parses.
  - **Counting files:** `.gitignore` patterns match by letter case, as git's do, unless the repository's config sets `core.ignoreCase`. `build` left out `Build/` on every system. A directory a deeper `.gitignore` lets back in (`!build/`) is counted; its files were left out.
  - **`.gitattributes`:** `[id]` in a pattern is a character class only, `(auth)` and a leading `/!` are plain text, and `gen/**` no longer matches a file named `gen`, as in git.
  - **Paths:** `count` accepts an absolute path that goes through a symlink into the directory, such as a shell's `$PWD`. It failed as outside.
  - **Dependencies:** a package in two sections, such as `devDependencies` and `peerDependencies`, is compared section by section. The version it came from could be the other section's. A blank line in a `package.json` section no longer hides the entries after it, and `Cargo.toml` entries followed by a comment or written as `name.workspace = true` or `name.version = "1"` are read.
  - **Categories:** a change of only the file mode is `mode` for tests, docs and instructions too, in the documented order.
  - **Markdown and `--write`:** a line such as ` ```code``` text ` and a fence inside an HTML comment open no code fence, and ` ```js ` inside a fence does not close it. After one, comments were counted as docs, and `diff --write` and `describe --write` could add their blocks a second time or put a stray fence in the PR description. A `## Change statistics` heading inside an HTML comment no longer draws the block into the comment, and a comment left open at the end is closed before the block, as a fence is.
  - **`prep`:** `export { x as default }` is not flagged `test-only-export`, as no other default export is.
  - A file holding only a byte-order mark has one line, as git counts it.
  - The guide's custom scanner returned one kind too many for a file with a final newline, so it was never used. It is corrected.

## 0.3.7

### Patch Changes

- Updated dependencies [04325d0]
  - @osdlc/cli-tool@0.26.0

## 0.3.6

### Patch Changes

- Updated dependencies [176da96]
- Updated dependencies [60fdac3]
- Updated dependencies [725a2fe]
  - @osdlc/typed-gh@0.22.0

## 0.3.5

### Patch Changes

- Updated dependencies [323f422]
  - @osdlc/cli-tool@0.25.0

## 0.3.4

### Patch Changes

- 0e9386e: The file-system reader finds the git directory whose `info/exclude` and `info/attributes` apply with typed-git's `resolveGitDirs`, still without running git. A worktree whose record was pruned now reads its main repository's `info/exclude`, as the record's path names it.
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/system-model@0.12.0
  - @osdlc/typed-git@0.25.0
  - @osdlc/typed-gh@0.21.1

## 0.3.3

### Patch Changes

- Updated dependencies [9e23391]
  - @osdlc/typed-gh@0.21.0

## 0.3.2

### Patch Changes

- Updated dependencies [fba8690]
  - @osdlc/typed-git@0.24.0
  - @osdlc/typed-gh@0.20.2

## 0.3.1

### Patch Changes

- Updated dependencies [258b109]
  - @osdlc/cli-tool@0.24.0

## 0.3.0

### Minor Changes

- 3cf4455: code-stats reads git and gh only through typed-git and typed-gh verbs (task T-01): blobs through `catFileBatchChunks`, a change's diff through `diffText` and `diffAddedFile`, and a PR's base and head through `prView`. **Breaking:** `Repo` no longer has `gitBytes`; pass a bytes runner as `runners.gitBytes` to `openRepo`, which hands it to the `Git` client. `DIFF_FLAGS` stays for diffs typed-git has no verb for. Reports are unchanged.

## 0.2.2

### Patch Changes

- Updated dependencies [f65f8b3]
- Updated dependencies [9c11a22]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/cli-tool@0.23.0
  - @osdlc/command-seam@0.16.0
  - @osdlc/typed-git@0.23.0
  - @osdlc/system-model@0.11.1
  - @osdlc/typed-gh@0.20.1

## 0.2.1

### Patch Changes

- Updated dependencies [0b3fbfa]
- Updated dependencies [6a7d874]
  - @osdlc/cli-tool@0.22.0
  - @osdlc/system-model@0.11.0

## 0.2.0

### Minor Changes

- af0d6e6: First public release. `@osdlc/code-stats` counts lines of source by kind (logic, boilerplate, comment, doc, blank) for a folder, a commit, a change or two changes side by side, and says what happened to each line of a change (added, removed, changed or moved). It also reports file groups, change categories, the public API delta and complexity movers of a change, and writes PR descriptions with a package map and risk signals. It has five entry points (`@osdlc/code-stats`, `/scan`, `/prep`, `/analysis` and `/tree-sitter`) and the `code-stats` command. It is deterministic and calls no model.
  
  - **Breaking:** the `bun` export condition is gone, and the package no longer ships its TypeScript source. Every entry point loads the compiled `dist/`, with declarations.
  - **Breaking:** the package supports Node `^22.22.2`, `^24.15.0` or `>=26.0.0` and no longer claims to run under Bun. A message that named how Bun reports a missing program is gone.
  - 24 exports are marked `@experimental`, because they are building blocks the commands are made of: `buildPackageMap`, `renderPackageMap`, `renderRisk`, `renderDescription`, `riskSignals`, `PACKAGES_SECTION`, `RISK_SECTION`, `assignOperations`, `categorizeChange`, `dependencyChange`, `createTypescriptAnalyzer`, `createLizardAnalyzer`, `defaultAnalyzers`, `CHANGE_KINDS`, `ENTRY_KINDS`, `RULE_GROUPS`, and from `/scan` and `/tree-sitter` `addKindCounts`, `emptyKindCounts`, `stripBom`, `knownLanguages`, `languageNamed`, `classifyLines`, `BUILTIN_GRAMMARS` and `treeSitterScanner`. Their shape may change in any release. Nothing is removed or renamed.
  - `code-stats prep` and `runPrep` (from `@osdlc/code-stats/prep`) read a pull request, a branch or the working tree and print one deterministic JSON manifest for a reviewer: the files worth reading, the files to set aside and why (`generated`, `vendored` or `formatting-only`), review groups by package root, and reading-order flags. The manifest is `schema: 2` and is validated by `prepManifestSchema`. A failure is a `CodeStatsError`. File facts are the ones `code-stats diff` measures, and `--base <ref>` with `--worktree` diffs the merge base of `<ref>` and `HEAD` against the working tree.
  - `prep` does not follow a symlink when it reads the checkout, and does not read through a linked directory that leaves the repository, so a tracked link cannot make a run read a file outside the repository.
  - `@osdlc/code-stats/analysis` is experimental throughout: `diffApi` (with the types `ApiMap` and `ApiDelta`) compares the public API of two versions of a file, and `loadTypeScript` and `parseSource` find the optional `typescript` compiler and parse a file with it, for a check of a package's exported API.
  - `PACKAGE_MARKERS`, `packageRoots`, `nearestRoot` and `buildGroups`, from `/prep`, are experimental as well.
  - Every export has TSDoc and every value export is used by an example. A test checks the README's Stability section against the `@experimental` tags.
  - `code-stats describe` reads package manifests through `@osdlc/system-model/build`.
  - The README says Linux and macOS are tested and Windows is not.

## History before the first public release

The package was developed inside another repository before its first public release. These versions were never published. They are rebuilt from the git history, newest first, and the first published version follows 0.1.2.

### [0.1.2] - 2026-11-22 (unpublished)

The package counts lines of source by kind (logic, boilerplate, comment, doc, blank) for a
folder, a commit, a change or two changes side by side, with what happened to each line of a
change (added, removed, changed, moved), plus file groups, change categories, public API delta,
complexity movers and PR descriptions. Deterministic, no model.

#### Changed

- Depends on `@osdlc/cli-tool` `^0.19.0`, `@osdlc/typed-gh` `^0.18.1` and `@osdlc/typed-git`
  `^0.17.0`.

### [0.1.1] - 2026-11-19 (unpublished)

#### Added

- `@osdlc/code-stats/scan` exports the `InsignificantWhitespace` type. `Language` gains
  `insignificantWhitespace`, `significantWhitespaceLines`, `significantLineEndings` and
  `markupExtensions`, which say where a language's whitespace and line endings carry meaning.

#### Changed

- A file is `formatting` when each changed line differs only in whitespace its language lets go,
  read by the scanner's lexer over the whole file when both sides' text is available: whitespace
  inside a string, regex or heredoc is content even when it opened lines above, while the spaces
  in a template's `${ x }` or around a `<<` shift are layout. In a JSX, TSX or `.js` file that
  shows a tag, the spaces beside a tag are text. Without a side's text, or for a language the
  table does not know, only trailing whitespace may go.
- SCSS is a language of its own; scc files `.scss` under the indented Sass.
- `countTree` and `code-stats count --rev` read a commit's blobs a few megabytes at a time, so a
  large tree is never held in memory at once.

### [0.1.0] - 2026-11-18 (unpublished)

#### Added

- `@osdlc/code-stats/scan`: a line scanner that labels every line of a file `logic`,
  `boilerplate`, `comment`, `doc` or `blank`, driven by scc's language table (v4.1.0, 366
  languages) and an overlay of doc-comment markers, boilerplate rules and lexing rules scc lacks:
  regex, character and percent literals, string interpolation (`${…}`, `#{…}`, `$(…)`), heredocs,
  raw strings, Markdown fences, Python docstrings by position, line continuations, PHP 8
  attributes and JVM package annotations. Callers can add their own `LanguageScanner`; one that
  fails falls back to the table's reading when the table knows the language.
- `countDirectory` and `code-stats count`: lines by kind, language and file group for the files
  on disk, optionally under some paths. Needs no git: `.gitignore`, `.gitattributes` and the git
  directory's `info/exclude` and `info/attributes` are read as files, from the repository's top
  down, and submodules and nested repositories are left out as git leaves them out.
- `countTree` and `code-stats count --rev <ref>`: the same for a commit, read through git.
- `diffChange` and `code-stats diff`: a change's lines by kind and by operation (`added`,
  `removed`, `changed`, `moved`), file groups, change categories, dependency changes, public API
  delta (TypeScript, JavaScript and Rust, `pub use` re-exports included) and complexity movers
  (exact for TypeScript and JavaScript; other languages through `lizard`, 25 files to a run,
  within the analysis time budget, when it is installed); `--write` splices the table into the PR
  body. With no change named, it measures the current branch against the branch `origin/HEAD`
  names, or `origin/main` when that is unset.
  - Moved code that was also edited keeps its edits paired: lines beside a moved run pair with the
    lines beside its new place while they stay at least 0.6 alike.
  - Inside a diff block, lines pair as `changed` only when at least 0.3 alike, so code replaced by
    unrelated code counts as new. A block of more than 64 lines compares each line with the 32
    either side of its place instead of pairing by position.
  - A pair whose two lines are of different kinds counts as removed and added, so each kind's net
    is right.
- `compareChanges` and `code-stats compare`: two changes measured the same way, side by side.
- For tools built on it: `changeSpecFrom` names a change from separate PR, base, head and
  working-tree selectors and refuses contradictory ones; `measureChange` is `diffChange` plus the
  repository, resolved change, parsed diff and file texts it read, and with `requireCommits` it
  stops before reading the diff when the change's commits are not in the checkout;
  `analysis: false` leaves out the API and complexity passes; `isTsSource` and `parseSource` are
  the TypeScript file rule and parser the API and complexity passes use; `DIFF_FLAGS` are the
  `git diff` flags that keep a user's diff settings out of `parseDiff`'s input.
- `describeChange` and `code-stats describe`: a PR description with prompts for the prose, the
  statistics block, a Mermaid map of the packages the change touches and their direct dependents
  (read from the manifests at the change's head commit), and deterministic risk signals;
  `--write` fills an empty PR body or refreshes only the generated blocks. The base commit's
  manifests are read only when the change deletes or moves one.
- `@osdlc/code-stats/tree-sitter`: `createTreeSitterScanners` loads web-tree-sitter and the
  grammars it finds, for TypeScript, TSX, JavaScript, Rust, Python, Scala, Go, Java, C, C++, C#,
  Ruby, PHP and Bash, and returns scanners for `createScannerRegistry`, listing grammars it could
  not find (`missing`) or load (`failed`); `--tree-sitter` on every command uses them. The runtime
  and the grammar packages are optional peers. A caller adds a language with a
  `TreeSitterGrammar`.
- File groups honour linguist attributes in `.gitattributes` and caller globs, and add
  `instructions` (agent instructions, whose prose counts as logic) and `vendored`. Attributes come
  from the repository's `.gitattributes` files and the clone's `info/attributes`, `[attr]` macros
  included, as `git check-attr` reads them, but not the system or user attributes files; at a
  commit they are read from the commit in one batch, so any git version answers the same.
- `prefixKind`, the one-line rule, takes an optional language and then reads that language's own
  comment markers.
- The CLI is built on `@osdlc/cli-tool`'s `defineApp`: `code-stats help` (with `--full`
  examples), `code-stats schema` (each command's input and output JSON Schema), `--json` and
  `--output json|jsonl`. A `--json` document starts with `schemaVersion` and `kind`, then the
  report; under `--json` a failure prints an error document. Errors go to stderr prefixed
  `code-stats:`, with control characters stripped, and the exit codes are the `@osdlc` tools'
  shared ones: 2 bad input, 22 not installed, 23 `gh` signed out, 24 not a repository, 25
  network, 1 otherwise. `CodeStatsError` carries its `kind` (`bad-input`, `needs-git`, `failed`)
  and the classified `failure`.
- Guides in `docs/guide/`: counting, changes (with a worked example), PR descriptions, the
  library, how it works, and a comparison with scc, tokei, cloc, GitClear and others.
