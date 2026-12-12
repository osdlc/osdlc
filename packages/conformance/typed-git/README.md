---
last_updated: 2026-12-09
---

# typed-git

A typed client over the git command line: every public verb of the client
(the argv it builds, the environment and stdin it passes, and how it reads
git's answer or failure), the URL and remote readers, the failure classifier,
the porcelain and ref parsers, the environment helpers, and `resolveGitDirs`
over a virtual file system.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/typed-git` (reference) | TypeScript | `packages/ts/typed-git` |
| `typed-git` | Rust | `packages/rust/typed-git` |

## Writing cases

The suite is one file per section, named as the section is (`verb_remotes.json`
holds `verb_remotes`). Each section's `description` says what it checks. The
inputs are written by hand in the TypeScript package's
`tests/conformance-cases.ts`; the generator, `tests/conformance-write.ts`, runs
each input through the TypeScript client and writes what it gives as the
case's `expect`. To add or change a case, edit its input there, then run

```sh
pnpm --filter @osdlc/typed-git conformance:write
```

Never write an `expect` by hand. The generator runs the package's source with
Node, so it needs no build, and it writes the same bytes on every run. It
fails on two cases with one name in a section, and removes a section file
it no longer writes.

The runners are `tests/conformance.test.ts` (TypeScript) and
`tests/conformance.rs` (Rust). Each fails on a section it does not run, on a
section the suite lacks, and on a case skipped for its language that passes.

## Verb cases

A `verb_*` case runs one method of the TypeScript client (`Git`) over a fake
runner. The Rust runner calls the method that does the same thing, with
options built from the same JSON. Its `input`:

- `method`: the TypeScript method name, `args` its positional arguments, and
  `options` its options. A `null` argument or top-level option is one left
  out; a `null` deeper in is a value (`oldSha: null`, a lease's
  `expect: null`). `env` maps a variable to its value, or to `null` to remove
  it.
- `replies`: what the fake runner answers each git call, in order:
  `exitCode`, `stdout`, `stderr`, and for a run that never exited `stopped`
  (`spawn`, `timeout`, `abort`, `signal` or `output`) with `error` and
  `signal`. A call past the last reply exits 0 with no output.
- `client`: the client's own settings: `gitDir`, `workTree`, `env`, `config`,
  `timeoutMs`, and `gitVersion`. The version is pinned to `2.50.1` unless the
  case names one; `null` leaves it unpinned, so a version-gated verb probes
  `git --version` first.
- `fs`: folders and files to create in a scratch directory, for the composed
  verbs that look at the disk. The client runs there, and the directory's
  path reads as `<root>` in the input and the result.

Its `expect`:

- `calls`: every git call, in order: `argv` (the client's `-c` and
  `--git-dir` prefix included), and only where set, `cwd` (when it is not the
  client's; `<tmp>` for the temp directory a version probe runs in), `env`
  (sorted, `null` for a removed variable), `input` (stdin), `timeoutMs` and
  `maxOutputBytes`.
- Then `returns`, the value the method gave, or `fails`, the failure it
  threw.

A failure is part of `expect`, not an `error`, because the calls made before
it are part of the result. `fails.kind` is the libraries' own kind string,
kebab-case as both expose it (`not-a-repo`, `remote-unreachable`), so the
suite compares the spelling callers see. `refused` is an argument refused
before git ran: a `TypeError` or `RangeError` in TypeScript, a
`GitFailureKind::Refused` failure in Rust. A refusal's message is each
language's own, so the suite records the kind alone. Any other message is
compared without the `typed-git: <name>: ` lead some carry, which names the
function in each language's spelling. `fails.unreadable`, where present, is
the line of git's output a parse could not read (`GitFailure.unreadable` in
TypeScript, `GitFailure::unreadable()` in Rust).

Returned values are in the TypeScript shapes: a key whose value is
`undefined` is left out, a `Set` is a sorted list, and bytes are text, or
`{ "hex": "..." }` when they are not UTF-8. The Rust runner converts its types
to these shapes, field by field.

## Other sections

- `classify_failure` runs one failed reply through `rawChecked` and records
  every field of the failure.
- `push_report` replays `git push --porcelain` answers recorded from git
  2.47.3 and git 2.56.0 (the TypeScript package's `tests/fixtures/push/`,
  written by `record-push.mjs`).
- `resolve_git_dirs` reads a virtual file system the case describes. Its
  `fails` carries the kind `invalid_git_link`, which is this suite's name for
  the `.git` file with no `gitdir:` line, and the message.
- The `url_*` sections read each URL of one list with every URL reader, so a
  reader's answer for every other reader's inputs is pinned too.

## Platforms and skips

Cases whose values hold unix paths, or that use `fs`, set
`platforms: ["unix"]`.

Two cases are skipped for Rust: a run that exited but whose output was cut
short. command-seam's twins part there. The Rust one reports it as its own
`output-incomplete` kind, and an exited result has no error text to carry;
the TypeScript one reports `exit` with the runner's error as the message.

## Not in the suite

- `AsyncGit`, the backends (`cliBackend`, `partialBackend`) and the `try` and
  `soft` facades: each language composes them from the verbs, in its own
  idiom.
- Real git processes: each library's own tests run git in throwaway
  repositories.
- Values only TypeScript can write: a wrong type, a negative count, an
  unknown enum string. Rust's types refuse them at compile time.
- `checkoutRoot`, `discoverCheckouts`, `scanForCheckouts` and `gitInstall`,
  which read the real file system or `PATH`.

The differences in names, signatures and idiom between the two
implementations are in the Rust crate's guide,
[`docs/guide/from-typescript.md`](../../rust/typed-git/docs/guide/from-typescript.md).
