# @osdlc/result

## [Unreleased]

## [0.1.1] - 2026-12-23

### Fixed

- 738c6ca: `unwrap` on an error that has no string form, such as an object with no prototype, throws an `Error` whose `cause` is that error, as documented. It threw a `TypeError` that lost the error.
- 00bcd78: `isFailure` returns `false` for a value whose `kind` or `message` throws when it is read, such as a revoked proxy. The exception from the read escaped instead.

  Fixed: `unwrap` on an error whose `kind`, `message` or `cause` throws when it is read throws an `Error` whose `cause` is that error. The exception from the read escaped instead, and the error was lost.

## 0.1.0

### Minor Changes

- d9b0f77: First release. A plain-object `Result` (`ok`, `err`, `map`, `mapErr`, `andThen`, `unwrapOr`, `unwrap`, `match`, `attempt`, `attemptAsync`) and a `Failure` shape written for people (`kind`, `message`, `hint`, `detail`, `cause`) with `FailureError`, `isFailure` and `describe`. Zero dependencies.
