---
title: Finding checkouts
description: Where osdlc tools look for a person's checkouts of a repository, how a checkout matches, and how to test it.
---

A tool that works on a repository by name, such as pr-update with a `--repo`
that is not the project it runs in, has to find the person's own checkout of
it. `@osdlc/ecosystem/repositories` answers that the same way for every osdlc
tool.

## 1. Where to look: the roots

The roots come from `repositories.yaml` in the osdlc config home:

```yaml
roots:
  - ~/dev/repos
  - /srv/checkouts
```

`resolveRoots(opts)` reads them. An absolute entry or one starting `~/` is a
root. A relative entry is dropped with a warning naming the file, a root that
does not exist is skipped without one, and `roots: []` means scan nothing. A
root that is itself a checkout, such as a home directory kept in git, gives
that checkout alone, since the walk does not enter a checkout.

```ts
import { resolveRoots } from '@osdlc/ecosystem/repositories'

const { roots, source, file } = resolveRoots({ caller: process.cwd() })
// roots: ['/home/me/dev/repos'], source: 'file', file: '/home/me/.config/osdlc/repositories.yaml'
```

Warnings go to `onWarn`, a line on stderr by default. Pass your own to route
them through your tool's output.

## 2. With no file: the default roots

When the file is missing or has no `roots`, `defaultRoots` works them out from
`caller`, a path inside the caller's own checkout (a directory or a file):

1. Find the main checkout (a linked worktree counts as its main checkout). A
   repository kept as a bare store has none, so the store's folder takes its
   place: `proj` for `proj/.bare` or a bare `proj/.git`. With git's
   `safe.bareRepository=explicit`, a caller inside `proj/.bare` itself gives no
   root, since git reads no repository there.
2. Take the directory that holds it.
3. If that directory is named after the owner in the checkout's own `origin`,
   in any letter case, take the one above instead. So
   `~/dev/acme/widgets` with `origin` at `acme/widgets` gives `~/dev`, which
   holds every owner.

It never steps to or above the home directory. `~/widgets` gives `~`,
`~/acme/widgets` gives `~/acme`, and a checkout that is the home directory
gives no root. Outside the home directory, a folder others can write to, such
as `/tmp`, is never a default root (not checked on Windows). Without `caller` there are no default
roots.

## 3. Matching a checkout

```ts
import { CheckoutLocator } from '@osdlc/ecosystem/repositories'

const locator = new CheckoutLocator({ caller: process.cwd() })
const matches = locator.locate('github.com/acme/widgets')
```

The first `locate` walks each root with typed-git's `scanForCheckouts`
(three levels deep by default, `maxDepth` to change it), resolves each
checkout to its main checkout, and reads its `origin` as written. A
repository kept as a bare store has no main checkout; it resolves to the
worktree on the store's HEAD branch, else its first worktree by path. An
`origin` such as `git@github-work:acme/widgets.git` uses an SSH config alias;
`readRemote` asks `ssh -G` for the host behind it, only for a checkout whose
owner and name match the target (`checkouts()`, which lists them all, asks for
every one). Pass `resolveAlias` to answer without ssh.

A target matches when `sameRepo` says so: owner and name in any letter case,
and the host when both name one. `acme/widgets` names no host, so it matches
on any. Every match comes back, sorted by path, each repository once, so a
caller can check each one for unpushed work.

A directory the walk finds (a symlink is followed) counts only when git, run
in it, says it is the top of a working tree (`git rev-parse
--is-inside-work-tree --show-cdup` prints `true` and nothing more). A `.git`
git cannot use, such as an empty or half-made folder, sends git upward to a
repository around it, such as a dotfiles repository at the home directory;
that answer is dropped. git runs with `GIT_CEILING_DIRECTORIES` set to the
directory's parent, but that alone is not enough: the variable cannot hold a
path with `:` (`;` on Windows) in it. This check compares no paths, so a root spelled
in another letter case on a case-insensitive disk finds the same checkouts.

Every git call the package makes, for the default roots too, runs without an
inherited `GIT_DIR`, `GIT_WORK_TREE` or other variable that picks a
repository. So inside a git hook, the default roots come from the caller's
own checkout and the locator reads each checkout, not the hook's repository.

A bare store with its worktrees beside it (`proj/.git` a file pointing at
`proj/.bare`, or a bare `proj/.git` folder) is found as well. `proj` is not a
working tree, but git says its `.git` is a bare repository, so the locator
asks git for that repository's worktrees (`git worktree list`) instead of
entering the folder. The worktree on the store's own HEAD branch (what `git
symbolic-ref HEAD` names in the store, such as `main`) is the repository's
checkout. With none on that branch, the first by path is. Either way git must
say it is the top of a working tree: git lists a worktree whose folder is gone
until it is pruned, and lists one moved or renamed without `git worktree move`
at its old path until `git worktree repair`. When it lists worktrees but none is
on disk, the first one the walk reaches stands, and for this the walk goes on
into `proj`, `maxDepth` levels below it, entering no folder whose name starts with a dot. A worktree of the store that the walk reaches on its own,
inside `proj`, under another root, or with the store outside every root,
resolves to the same checkout. Each repository is resolved once, by its real
common directory, so each store gives one row. A `.git` file pointing at a
missing or empty folder is skipped like any other `.git` git cannot use.

When nothing matches, `locator.depthLimited` says how many directories the
walk left unopened at `maxDepth`. Above zero, the checkout may sit deeper:

```ts
if (matches.length === 0 && locator.depthLimited > 0) {
  console.log(`${locator.depthLimited} directories were deeper than the scan looked`)
}
```

## 4. Many targets, one scan

A locator keeps its index. Make one per run and call `locate` for each
target:

```ts
const locator = new CheckoutLocator({ caller: process.cwd() })
for (const target of targets) {
  const found = locator.locate(target)
  if (found.length === 0) {
    console.log(`${target}: not under ${locator.roots.join(', ')}; set roots in ${locator.file}`)
  }
}
```

A checkout made after the first `locate` is not in that locator's index.
`locateCheckout(target, opts)` is the one-shot form: it scans for that call
alone.

## 5. Asking the person, and writing the answer

```ts
import { repositoriesFile } from '@osdlc/ecosystem/repositories'

const file = repositoriesFile()
const current = file.read()
// ... ask the person ...
file.writeRoots(['~/dev/repos'], { etag: current?.etag ?? null })
```

The write is a compare-and-swap: if the file changed since `read`, it throws
`WriteConflictError`, which `@osdlc/ecosystem/repositories` re-exports from
`@osdlc/etag-write`, and writes nothing. A file deleted since is made again,
holding only `roots`. It edits only the `roots` entry:
every other line stays as written, comments included. The comments inside the
old list go, and the old value's trailing comment replaces the one on the
`roots:` line. It refuses a root the reader would drop.

## 6. In tests

- Pass `home`, and an `env` with no osdlc variables, or a `dirs` rooted in a
  temp directory. The directories then never reach the real home.
- Clear `OSDLC_REPOSITORIES` in `process.env` (`vi.stubEnv('OSDLC_REPOSITORIES', '')`):
  it is read there, as config-layers reads it.
- Pass `resolveAlias`, so `ssh` never runs.
- Keep git off the person's own config: point `GIT_CONFIG_GLOBAL` at an empty
  file and set `GIT_CONFIG_NOSYSTEM=1`. A global `url.<base>.insteadOf` would
  otherwise change what each `origin` reads as.
- Compare real paths: git reports them, and macOS's temp directory is a
  symlink.
