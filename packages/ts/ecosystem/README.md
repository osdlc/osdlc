# @osdlc/ecosystem

The facts every osdlc tool shares, one module per concern. A tool imports
only the concern it needs, through its subpath.

| Import                          | Concern                                                                                         |
| ------------------------------- | ----------------------------------------------------------------------------------------------- |
| `@osdlc/ecosystem`              | Where the family's directories are: `osdlc` in each home, pinned to the Xdg convention          |
| `@osdlc/ecosystem/repositories` | Where a person's checkouts are: `repositories.yaml`, its default roots, and finding a checkout |

The family's files sit directly in the osdlc config home
(`~/.config/osdlc/` on Linux and macOS with no variable set). This package
owns them: a tool reads and writes them only through it, so every tool parses
them, and asks the person for them, the same way. A tool's own files stay in
`osdlc/<tool>/`. The rules are in the
[machine-files standard](https://github.com/osdlc/osdlc/blob/main/standards/machine-files.md), and
[D-ZVIA](https://github.com/osdlc/osdlc/blob/main/docs/decisions/D-ZVIA-osdlc-ecosystem-package.md) says why
the package exists.

## Guide

- [Finding checkouts](https://github.com/osdlc/osdlc/blob/main/packages/ts/ecosystem/docs/guide/finding-checkouts.md): the roots, the
  defaults, matching a remote, and a run with many targets.

## Install

```sh
npm install @osdlc/ecosystem
```

`pnpm add @osdlc/ecosystem` and `yarn add @osdlc/ecosystem` work too.

ESM only. Node.js `^22.22.2`, `^24.15.0` or `>=26.0.0`, the range of
`@osdlc/typed-git`, which it builds on. It runs `git`, and `ssh -G` for an
`origin` that uses an SSH config alias.

## Quick start

```ts
import { CheckoutLocator } from '@osdlc/ecosystem/repositories'

// One locator per run: it scans the roots once, on the first locate().
const locator = new CheckoutLocator({ caller: process.cwd() })

for (const target of ['acme/widgets', 'github.com/acme/gadgets']) {
  const found = locator.locate(target)
  if (found.length === 0) {
    const where = locator.roots.length === 0 ? 'no roots' : locator.roots.join(', ')
    console.log(`${target}: no checkout under ${where}; roots are set in ${locator.file}`)
  }
  for (const checkout of found) console.log(`${target}: ${checkout.path}`)
}
```

[examples/readme.test.ts](https://github.com/osdlc/osdlc/blob/main/packages/ts/ecosystem/examples/readme.test.ts) runs this example in a
temporary home.

## The family's directories

`osdlcDirs(opts?)` gives the osdlc family's directories, pinned to the Xdg
convention. `OSDLC_VENDOR_DIRS` is the vendor segment and override variables
behind it, `osdlc` moved by `OSDLC_ROOT` and `OSDLC_<HOME>_DIR`, for a tool
that hands config-layers its `vendorDirs`.

```ts
import { OSDLC_VENDOR_DIRS, osdlcDirs } from '@osdlc/ecosystem'
import { machineConfigFile } from '@osdlc/config-layers'
import { schema } from './config.ts' // the tool's own zod schema

// ~/.config/osdlc on Linux and macOS, with no variable set.
const familyHome = osdlcDirs().standalone('osdlc').config().path

// A tool's own machine file, ~/.config/osdlc/mytool/config.yaml, moved by
// its own variable: the default, OSDLC_MACHINE_CONFIG, would move every tool's.
const file = machineConfigFile({
  tool: 'osdlc',
  app: 'mytool',
  env: 'MYTOOL_MACHINE_CONFIG',
  vendorDirs: OSDLC_VENDOR_DIRS,
  dirs: () => osdlcDirs(),
  schema,
})
```

`dirs` pins the file to the family's Xdg directories. Without it,
config-layers resolves under its native convention, which on macOS is
`~/Library/Application Support`. See
[the machine-files standard](https://github.com/osdlc/osdlc/blob/main/standards/machine-files.md).

## `repositories.yaml`

```yaml
# <osdlc config home>/repositories.yaml
roots:
  - ~/dev/repos
  - /srv/checkouts
```

| Entry                                 | Meaning                                                              |
| ------------------------------------- | -------------------------------------------------------------------- |
| An absolute path, `~`, or `~/…`       | A root. `~` and `~/…` are expanded against the home directory        |
| A relative path, or `~user/…`         | Dropped, with a warning naming the file                              |
| A root that does not exist            | Skipped silently: the file may list another machine's directories   |
| A root that is itself a checkout      | That checkout alone: the walk does not enter a checkout              |
| `roots: []`                           | Scan nothing                                                         |
| No file, or no `roots`                | The default roots, worked out from the caller's checkout (below)     |

The schema is strict: an unknown key is reported, with the file's path, and
ignored. `OSDLC_REPOSITORIES` moves the file. Its value must be an absolute
path to the file; a relative one throws before anything is read.

The roots are machine-only. A repository's config cannot set them, so a cloned
repository cannot point a tool at directories on a person's disk.

## Default roots

With no `roots`, the root is the directory that holds the caller's main
checkout, or the one above it when that directory is named after the owner in
the caller's own `origin`, in any letter case. So an `<owner>/<name>` layout
resolves to the directory above every owner. `caller` is a path in that
checkout, a directory or a file.

| Caller's main checkout            | Default root        |
| --------------------------------- | ------------------- |
| `~/dev/repos/widgets`             | `~/dev/repos`       |
| `~/dev/acme/widgets`, owner acme  | `~/dev`             |
| `~/widgets`                       | `~`                 |
| `~/acme/widgets`, owner acme      | `~/acme`, not `~`   |
| `~` itself                        | none                |
| No caller, or not in a checkout   | none                |

It never steps up to the home directory or above it: a checkout directly in
home uses home, the folder it is in, and a checkout that is home itself gets
none. A linked worktree counts as its main checkout, and a worktree of a bare
store counts as the store's folder: `proj` for `proj/.bare` or a bare
`proj/.git`. A store named without a dot is its own folder, so
`~/dev/acme/widgets.git` gives `~/dev`, as a checkout there would, while
`~/src/acme/widgets/widgets.git` gives `~/src/acme/widgets`, since `widgets`
is not the owner. With git's `safe.bareRepository=explicit`, a caller inside
the store itself (`proj/.bare`) gives none, since git reads no repository
there. One in `proj` or in a worktree is not affected. Outside the home directory, a folder others can write to is
never a default root: a checkout at `/tmp/proj` gets none, since anyone can
put a checkout in `/tmp` (POSIX only, from the `o+w` bit, sticky or not).

## Finding checkouts

`new CheckoutLocator(opts)` resolves the roots at once, so `roots`, `source`
(`file` or `default`) and `file` are there for a caller's messages. The first
`locate(target)` walks the roots with typed-git's `scanForCheckouts`, reads
each checkout's `origin` as written, and keeps the index for every later
call. An SSH config alias in an `origin` is resolved with `readRemote` only
for a checkout whose owner and name match the target, so the hosts of
checkouts that name another repository never reach `ssh -G`. `checkouts()`
lists them all, and resolves every alias. `locateCheckout(target, opts)` is the one-shot form.
`depthLimited` counts the directories the walk left unopened at `maxDepth`
(three levels by default), so a caller can say a checkout may sit deeper.

A directory the walk finds counts only when git, run in it, says it is the
top of a working tree. A `.git` git cannot use, such as an empty folder, is
then skipped, rather than answering with a repository that encloses it, such
as a dotfiles repository at the home directory. git also runs with
`GIT_CEILING_DIRECTORIES` set to the directory's parent.

Every git call the package makes, in the caller's checkout for the default
roots and in each checkout or bare store of the scan, runs without an inherited
`GIT_DIR`, `GIT_WORK_TREE` or other variable that picks a repository. So the
default roots and the locator give the same answer inside a git hook as
outside one.
It runs them through typed-git's `withoutRepositoryVars`, which a tool can
use for its own git calls in a checkout the locator found.

A repository kept as a bare store with its worktrees beside it, where
`proj/.git` is a file pointing at `proj/.bare` (or is the bare repository
itself), is found too. The walk stops at `proj`, git says its `.git` is a bare
repository, and the locator asks git for its worktrees. The repository has no
main checkout, so its row is the worktree on the store's own HEAD branch, or,
when no worktree is on it, the first by path. Either must still be on disk. A
worktree of it the walk reaches directly gives the same row, wherever the
store is. git lists a worktree moved or renamed without `git worktree move` at
its old path. When none it lists is on disk, the row is the first one the walk
reaches, and for this the walk goes on into `proj`, `maxDepth` levels below it.
Run `git worktree repair` in it, or a later `git worktree prune` drops it.

The same goes for a worktree of any bare repository that the walk reaches
under a root, such as one beside `widgets.git`, and to a linked worktree of a
repository whose main worktree folder is gone (a `--separate-git-dir` clone,
say). pr-update's managed clones are bare repositories with run worktrees, but
the default roots never reach them: they sit in the XDG cache directory
(`~/.cache` unless `XDG_CACHE_HOME` moves it), deeper than `maxDepth`, and
under a dot folder the walk skips in the default case. Only a root listed
inside that cache would find them.

`target` is `owner/name`, which matches on any host, `host/owner/name`, or a
typed-git `RepoCoordinate`. `parseRepoTarget(text)` turns the first two into
the third, and throws on any other shape, so a tool can check a `--repo` value
before it scans:

```ts
import { locateCheckout, parseRepoTarget } from '@osdlc/ecosystem/repositories'

const target = parseRepoTarget('github.com/acme/widgets') // { host, owner, repo }
const found = locateCheckout(target)
```

Owner and name match in any letter case, and the host when both sides name
one (`sameRepo`). Every match comes back, sorted by
path, each repository once:

```ts
interface LocatedCheckout {
  path: string // the main checkout (for a bare store, a worktree), absolute
  origin: RemoteRepo // { host, owner, repo }, with an SSH alias resolved
}
```

## Writing roots

A tool that asks the person where their checkouts are writes the answer
through the package, with a compare-and-swap:

```ts
import { repositoriesFile, WriteConflictError } from '@osdlc/ecosystem/repositories'

const file = repositoriesFile()
const current = file.read() // { text, etag } or null
try {
  file.writeRoots(['~/dev/repos'], { etag: current?.etag ?? null })
} catch (err) {
  if (!(err instanceof WriteConflictError)) throw err
  // Another tool wrote the file since `read`: read it again and ask again.
}
```

It edits only the `roots` entry. Every other line stays as written, comments
included. The comments inside the old list go, and so does the one on the
`roots:` line: the old value's trailing comment (on its last item, or after a
flow list) takes its place. When the file changed since it was read, it throws `WriteConflictError`,
which this module re-exports from `@osdlc/etag-write`, and writes nothing. A
file deleted since is made again, holding only `roots`. It reads, checks and writes while holding the lock file `repositories.yaml.lock`
beside it (`@osdlc/file-lock`), so when two processes write over the same
read, one writes and the other gets `WriteConflictError`; it waits up to 30
seconds for another writer. A lock is taken over once the process that holds
it has exited, or once it is 10 minutes old, far longer than a write takes.
If writes keep timing out on `repositories.yaml.lock` and no osdlc tool is
writing, delete that file. It refuses a root the reader would drop.

## Testing a tool that uses it

Every function takes `env`, `home` and `dirs`, so a test keeps off the real
home. Always pass `home`, or an `env` whose `HOME` is a temp directory, with no
osdlc variables: `~` in a root, and the stop at the home directory when roots
are found beside a checkout, use that home. A `dirs` rooted in a temp directory
only moves `repositories.yaml`; on its own it leaves `~` pointing at the real
home. `OSDLC_REPOSITORIES` is read from `process.env`, as
config-layers reads it, so a test clears it. Pass `resolveAlias` so `ssh` never
runs. git reads the person's global and system config too, so a `url.<base>.insteadOf`
there changes what `origin` reads as: point `GIT_CONFIG_GLOBAL` at an empty
file and set `GIT_CONFIG_NOSYSTEM=1`. A test that spawns a tool follows the isolation rule in the
machine-files standard.

## Stability

0.x. Every export may change in a minor release while the first tools adopt
it.

## Runtimes and platforms

Node.js on Linux and macOS is tested, and blocks a release. Windows is tested
too, through `@osdlc/tiered-dirs`' Windows table, in the repository's Windows
tier-2 workflow, which reports but does not block.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
