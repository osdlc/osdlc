# @osdlc/markdown-vault-bases

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.3] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.3.2] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.28.0

## [0.3.1] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/path-guard@0.3.3

### Security

- fa0027e: a path no longer passes for another one through a link whose target holds a `..`, or through folders deeper than the operating system's path limit.

  - `nodeGuard` and `nodeResolver` in `@osdlc/path-guard` read a `..` in a link's target as the OS does, on Linux and macOS. They folded it as text, so a file outside the root could count as inside. On macOS a real path now has the case each name has on disk.
  - On Linux and macOS, a path that is, or whose links lead to one that is, too long for the operating system is `unresolvable`: `PathGuard.resolve` and `PathGuard.realPath` throw a `PathError` of that kind, `tryResolve` returns null and `contains` answers false. The part beyond the limit was read as missing. A `Resolver` of your own reports such a path with an error whose `code` is `ENAMETOOLONG`.
  - `@osdlc/trust-repo` refuses a root that is or leads to such a path: every store method and the gate reject it with that `PathError`, and so does a policy with `paths` rules. A `paths` pattern like that matches nothing. In both cases above a folder could count as trusted because another one was. On macOS a grant made for a root typed in another case than the disk's no longer counts; run the tool's `trust` again.
  - `@osdlc/agent-seat`, `@osdlc/markdown-vault-bases` and `@osdlc/rule-review` handle the new error: such a path is no other path's equal, lies outside the vault, and is not read.

## [0.3.0] - 2026-12-23

### Changed

- 0581677: Clearer errors for deep nesting and bad paging, stricter command line options, and the link resolver as an export.

  - **Breaking:** `EvalError` is renamed `ExpressionEvalError`, so it no longer shadows the global `EvalError`. There is no alias.
  - **Breaking:** `EvalContext` no longer has the `formulaStack` field. It was internal state.
  - **Breaking:** `queryVault` throws a `RangeError` when `offset` or `limit` is not a non-negative integer, and a view `limit` in a base must be a non-negative integer.
  - **Breaking:** the command refuses an unknown option, an option the command does not take, and `--vault`, `--view` or `--this` with no value, with one line on stderr and exit code 1. An argument after `--` is not read as an option.
  - An expression or base nested too deeply for the stack ends in the package's own errors: `parseExpression` throws `ExpressionError`, `parseBase` throws `BaseParseError`, and `evaluateSafe` returns an `ErrorValue`. They threw a `RangeError`.
  - A value whose lists or objects nest more than 500 deep is an `ErrorValue` in a cell. Sorting, grouping or summarizing one threw a `RangeError` out of `runView`.
  - A formula or a custom summary that does not parse, in a context or base built by hand, is an evaluation error. It threw an `ExpressionError` out of `evaluateSafe` and `matchesFilter`.
  - The command reads `--vault=<dir>`, and the same form for `--view` and `--this`.
  - `runLinkResolver` and the `LinkResolver` type are exported. `runLinkResolver(vault)` builds the resolver for `EvalContext.resolveLink`, so a caller of `evaluate` can share one name table across expressions.
  - `BaseParseError` sets `cause` to the YAML or expression error behind it.
  - The usage text for a wrong command line prints on stderr, `views` reports an invalid base as `query` does, and the usage line of `filter` lists `--this`.
  - SECURITY.md says that a regular expression in a base or a filter can take unbounded time.

## [0.2.1] - 2026-12-23

First public release, as `@osdlc/markdown-vault-bases`. It was `@osdlc/markdown-vault-query`, which
was never published; the code is the same, and the version keeps its history.

The package runs Obsidian Bases (`.base`) files against a folder of Markdown notes, in memory. It
parses a base, evaluates its filters, formulas, views and summaries, and returns rows, groups and
summaries. It has a `markdown-vault-bases` command with `query`, `filter`, `check` and `views`.

Every export is `@experimental`. The README lists them.

### Changed

- The vault comes from `@osdlc/markdown-corpus` (was `@osdlc/markdown-vault`).
- The package is built to `dist/` and installs a `markdown-vault-bases` bin that runs the built
  code. The `dev link` hand-off to a checkout is gone.
- Requires Node 22 or later.
