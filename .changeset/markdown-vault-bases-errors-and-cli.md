---
"@osdlc/markdown-vault-bases": minor
---

Clearer errors for deep nesting and bad paging, stricter command line options, and the link resolver as an export.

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
