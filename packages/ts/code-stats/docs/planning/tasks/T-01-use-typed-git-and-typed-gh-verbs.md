---
id: T-01
type: task
state: done
created: 2026-11-22
---

# T-01: Read objects, diffs and pull requests through the typed verbs

## Goal

`code-stats` runs no raw `git` or `gh` argument list that `@osdlc/typed-git` or `@osdlc/typed-gh`
can run for it.

## Today

Four places build their own argv, written when the typed packages lacked the verb. Each now has
one:

- `src/git/blobs.ts` runs `git cat-file --batch-check` and `--batch` itself to read blobs byte for
  byte. `@osdlc/typed-git` has `catFileBatch`, which does the same in bounded chunks.
- `src/git/change.ts` passes `DIFF_FLAGS` to `git diff` so the user's git config cannot change
  what `parseDiff` reads. `@osdlc/typed-git`'s diff verbs pin the same settings.
- `src/git/change.ts` reads a PR's base and head commits with a raw `gh pr view`.
  `@osdlc/typed-gh`'s `PullRequest` has `baseRefOid`.
- `src/git/repo.ts` wraps the `gh` runner to remove colour from its output.
  `@osdlc/typed-gh` forces colour off itself.

## Approach

1. Swap each place for the typed verb, one at a time. Each swap keeps the existing tests.
2. Check that the typed verb gives byte-identical output for a binary file, a file with invalid
   UTF-8, a rename and an untracked file in the working tree.
3. Keep `DIFF_FLAGS` exported while a caller runs `git diff` itself for `parseDiff`.

## Acceptance criteria

- [x] `grep -rn "cat-file\|'pr', 'view'" src` finds nothing.
- [x] `tests/git.test.ts` and `tests/cli.test.ts` pass. Two kinds of fixture changed with the
  verbs: a fake `gh` answers the argv `prView` sends, which always asks for `number`, and a
  counting bytes runner is passed to `openRepo` now that `Repo` has no `gitBytes`.

## Outcome

- Blobs are read with typed-git's `catFileBatchChunks`; `Runners.gitBytes` is the `Git`
  client's bytes runner, and `Repo.gitBytes` is gone.
- A change's diff is `diffText` (`context: 0`, `findRenames: true`), and an untracked file's is
  `diffAddedFile`.
- A PR's base and head come from typed-gh's `prView` with `fields: ['baseRefOid',
  'headRefOid']`, and `withoutColor` is gone, since typed-gh turns colour off for its verbs.
- Output matches the published 0.2.2 byte for byte on a repository with a binary file, a file
  that is not UTF-8, an edited rename, untracked text, binary and empty files, under forced
  colour, `diff.noprefix` and `diff.renames=copies`; and on four ranges of this repository's
  history, up to 1,235 files.
