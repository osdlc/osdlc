# @osdlc/package-history

The commits that shaped one package in a repository, even after it moved. They come grouped by the
merge that brought them to the default branch, with the pull request number and a hint of whether the
public API changed.

It is for working out what version a package should have, or writing its changelog, when tags and
commit messages do not tell you. It gathers and groups. Whether a change is breaking, a feature or a
fix is for you to decide.

`git log <directory>` stops where a package was moved from another directory, and `git log --follow`
follows a single file. This follows the whole package.

## Install

```sh
npm install @osdlc/package-history @osdlc/typed-git
```

The package is ESM only. It needs git, and Node.js 22.22.2, 24.15 or 26 and later.

## Example

```ts
import { packageHistory } from '@osdlc/package-history'
import { Git } from '@osdlc/typed-git'

const git = new Git(process.cwd())
const { homes, units } = packageHistory(git, { packageDir: 'packages/parser' })

homes.map((h) => h.paths) // [['packages/parser'], ['lib/parser']]
units.map((u) => [u.pr, u.subject, u.touchesPublicApi])
// [[12, 'feat: add parser (#12)', true], [15, 'refactor: move to packages (#15)', true]]
```

## Options

| Option | What it is |
| --- | --- |
| `packageDir` | The package, from the top of the repository; `.` for the top itself |
| `ref` | Where to read the package; `HEAD` by default |
| `defaultBranch` | The default branch's name; by default the one `origin` names, else `main`. The copy at `origin` is used when there is one |
| `boilerplate` | More file names to treat as boilerplate, with `*` for any characters |
| `hostPr` | Called with a commit when its subject names no pull request, to look one up on your code host; it must answer at once, not with a promise |

It throws a `PackageHistoryError` when there is no repository, no such ref or no file in the package,
with `code` set to `NO_REPOSITORY`, `REF_NOT_FOUND` or `NO_FILES`.

## What you get

- **`units`**, oldest first. A unit is one merge or squash on the default branch, with every commit
  it brought in. A pull request merged into an integration branch belongs to the merge that landed that
  branch. A commit not on the default branch yet is a unit of its own, with `onDefault: false`.
- **`homes`**: every directory the package has been in, and single files that moved into it.
- **`touchesPublicApi`** and `publicDeclChanges`: whether a public file changed, and the `export` or
  `pub` lines that did. Public files are the ones `package.json` names and what they re-export, or
  everything under `src/` of a crate.
- **`boilerplateOnly`**: the unit changed only licences, ignore files and the like.

## What it can miss

- A move that git does not see as a rename: a file rewritten in the same commit, or a copy whose
  original stayed.
- Commits that a shallow clone does not have. `shallow` is then true, and the oldest commit it does
  have looks as if it added everything. In CI, fetch the whole history.
- Homes past the fiftieth, the current one included. `truncated` is then true.
- Files copied into many packages, such as a licence, are never followed, because git pairs identical
  files at random.
- The commit that moves the package counts every public line of the files it moved as added.
- `touchesPublicApi` is a hint. It looks at lines, not types, and at the files that are public at
  `ref`.

## Exports

Every export is experimental and may change in any 0.x release.

| Export | What it is |
| --- | --- |
| `packageHistory(git, options)` | A `PackageHistory` |
| `PackageHistoryError` | What it throws, with a `PackageHistoryErrorCode` |
| `defaultBranchRef(git, name?)` | The ref of the default branch |
| `prFromSubject(subject)` | The pull request a merge or squash subject names, or `null` |
| `DEFAULT_BOILERPLATE` | The file names that always count as boilerplate |

The other types are `PackageHistoryOptions`, `ReleaseUnit`, `HistoryCommit`, `DeclChange`, `Home`,
`IgnoreRule` and `Ecosystem`.

## Licence

Licensed under `MIT OR Apache-2.0`, at your option: see [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
