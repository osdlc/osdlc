# @osdlc/trust-repo

Per-repository consent to run a repository's own scripts, remembered across
runs.

## Install

```sh
npm install @osdlc/trust-repo
```

`pnpm add @osdlc/trust-repo` and `yarn add @osdlc/trust-repo` work too.

ESM only. Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of its
dependency `@osdlc/typed-git`. Bun also works.

## Quick start

```ts
import { resolveExecGate, trustStore, withheldHint } from '@osdlc/trust-repo'

const trust = trustStore({ tool: 'tooly' })

// `tooly repo trust [path]`
const { root, alreadyTrusted } = await trust.trust(path ?? process.cwd())
console.log(alreadyTrusted ? `already trusted: ${root}` : `trusted: ${root}`)

// wherever project-sourced behaviour is about to run
const gate = await resolveExecGate(trust, { root: repoRoot, configured, flag: flags.trust })
if (!gate.allowExec) {
  throw new Error(`${verbName}: ${withheldHint('tooly', { verb: 'repo trust', flag: '--trust' })}`)
}
```

## Why

Some things a tool does to a repository it did not write run that
repository's code: its own scripts, its build config, its hooks. A setting
inside the repository (its config file, its build config) cannot authorize
this. The repository could grant itself that setting. So the tool asks a
person once per repository and stores the answer here.

Any CLI tool gets its own store by name.

## The store

`trustStore({ tool, app?, vendorDirs?, dirs?, env?, home?, dir?, shareWorktrees? })` returns:

| Member | Does |
|---|---|
| `dir()` | the store's directory: `dir` verbatim when given, else `<state home>/<tool>[/<app>]/trusted/` when `vendorDirs` is given, else `$XDG_STATE_HOME/<tool>/trusted/`, or `~/.local/state/<tool>/trusted/` when unset ([Where the store lives](#where-the-store-lives)) |
| `resolveRoot(key)` | the key a grant is stored under, in the kind it was given: the absolute, symlink-resolved root, or `{ repo }` with the lower-cased key. Either can be passed back to every other method |
| `markerPath(key, scope?)` | the marker file's path for a grant, without creating it (for a `--show` command) |
| `isTrusted(key, scope?)` | whether the key has a whole-repository grant or a grant for `scope` |
| `trust(key, scope?)` | records a grant and returns `{ root, kind, scope, marker, alreadyTrusted }`. With no `scope` the grant covers the whole repository; an explicit `'*'` throws. Safe to repeat. `alreadyTrusted` says whether this exact grant already existed |
| `untrust(key, scope?)` | removes exactly that grant; `false` when there was none |
| `untrustAll(key)` | removes every grant for the key (its marker and its whole `.scopes/` folder) and returns the scopes removed |
| `list()` | every key with a whole-repository grant, roots first, then repositories, each sorted; `[]` when the store has never been written to. A marker an older release wrote for a key or scope that is now refused is no grant, and `list` and `listGrants` leave it out |
| `listGrants()` | every grant as `{ root, kind, scope, marker }`, roots first, then repositories, each sorted by key, then scope with `*` first. `kind` is `path` or `repo` |
| `tighten()` | sets the store directory and each marker's `.scopes/` folder to 0700 and each marker to 0600 where looser, and touches no file or folder with another kind of name; returns the paths it changed |

A key is a root (a path) or a repository, `{ repo: 'host/owner/name' }`. See
[What a decision is keyed on](#what-a-decision-is-keyed-on).

`scope` defaults to `WHOLE_REPO_SCOPE` (`'*'`), the whole repository. A scope
is trimmed first, so `'just '` and `'just'` are one grant. A scope that is
then empty, longer than 200 characters or holds a control character throws a
`TypeError`.

`trust()` refuses an explicit `'*'`. A whole-repository grant is
`trust(root)`, with no scope, so a scope a person typed can never widen into
one. `isTrusted`, `untrust` and `markerPath` still take `'*'`, since reading
or removing a grant widens nothing. `parseTrustScope(input)` applies the same
rules to a `--scope` value before it reaches the store: it trims, checks and
refuses `*`, and throws a `TypeError` a CLI can report as a usage error.

`home` defaults to `homeDir()`, `@osdlc/tiered-dirs`'s home: `HOME`
(`USERPROFILE` on Windows) when it is absolute, else the OS account's home. A
relative `HOME` is treated as unset, so the store never lands inside the
folder the tool runs in.

A test passes its own `env` and `home`, so it never reads or writes the
developer's real trust store. `dir` sets the store's directory directly and
skips every other lookup. Use it when a tool has its own environment
variable (for example `TOOLY_TRUST_STATE`) that names the marker directory
itself, not a state home to add `tool` and `trusted` to.

`trustStoreDir(options)` returns the directory a store built from the same
options uses, without reading the disk.
`trustStoreDir(tool, env?, home?)` returns the old place for `tool`.

### Where the store lives

In a state directory, not a config directory. Trust is state a program
keeps, not configuration a person edits, so it is not stored next to a
tool's `config.yaml`. People sync config files between machines, for
example in a dotfiles repo. A consent record for one machine that is copied
to another machine is no longer consent.

A tool that passes `vendorDirs` gets its store from `@osdlc/tiered-dirs`,
like its other machine-local files: `<state home>/<tool>/trusted/`, or
`<state home>/<tool>/<app>/trusted/` with `app`. `vendorDirs` is the value
`@osdlc/config-layers`' `machineConfigFile` takes, `{ vendor, envVars }`, and
this package re-exports `envVars` to build it. So the store follows the same
rules as the tool's machine file:

| Case | Store |
|---|---|
| Linux, or macOS under the `xdg` convention | `$XDG_STATE_HOME/<tool>/trusted/`, else `~/.local/state/<tool>/trusted/` |
| macOS under the `native` convention | `~/Library/Application Support/<tool>/trusted/` |
| Windows | `%LOCALAPPDATA%\state\<tool>\trusted\` |
| `<PREFIX>_ROOT=/r` | `/r/state/<tool>/trusted/` |
| `<PREFIX>_STATE_DIR=/s` | `/s/<tool>/trusted/` |
| a family root, `tool: 'osdlc', app: 'pr-update'` | `<state home>/osdlc/pr-update/trusted/` |

The convention is tiered-dirs' default, `native`, unless `<PREFIX>_CONVENTION`
names another. A tool that pins its convention, as the osdlc family pins
`xdg`, passes the same `dirs` factory it gives `machineConfigFile`:

```ts
import { envVars, trustStore } from '@osdlc/trust-repo'
import { systemDirs } from '@osdlc/config-layers'

const vendorDirs = { vendor: 'osdlc', envVars: envVars('OSDLC') }
// `env` is the tool's run environment.
const dirs = () => systemDirs(vendorDirs, { env, convention: 'xdg', conventionFromEnv: false })
const trust = trustStore({ tool: 'osdlc', app: 'pr-update', vendorDirs, dirs })
```

The factory alone places the store, so it closes over the environment and
home it resolves from. Passing `env` or `home` to `trustStore` beside `dirs`
throws a `TypeError`, since they would be ignored.

A store with an `app` is that app's alone. A grant through app `a` is not
seen through app `b`, nor through the family root with no app, because
consent given to one tool must never cover another. Pass the tool itself as
`app`, never only the family.

A tool that passes neither `vendorDirs` nor `dir` keeps the place every
release before this one used: `$XDG_STATE_HOME/<tool>/trusted/`, or
`~/.local/state/<tool>/trusted/` when the variable is unset, on every
platform. A relative `XDG_STATE_HOME` is ignored, as the XDG spec says, so
the store never lands inside the directory a tool runs in. No tool changes
place until it opts in.

### Where a store may not be

A store inside the repository it is asked about grants it nothing. Whoever can write in the repository
could write a marker there, and so trust themselves. This happens when `XDG_STATE_HOME`, or a tool's own
variable, names a folder in the checkout. The path to the store is checked with its links resolved, and
so is each folder on the way, since a link in the repository is the repository's to change.

`trust` rejects with a `TrustStoreInRepositoryError`, which names both folders. `isTrusted` is `false` and
the gate says `untrusted`, whatever the store holds. A per-run flag still answers, and `untrust`,
`untrustAll` and the lists still work, to clean up. A repository key, `{ repo }`, has no folder, so the rule does not apply to it: a tool that asks about one must keep its store out of every checkout itself.

A home folder that is itself a repository holds the store at its usual place, so it cannot be trusted
there. Use the per-run flag, or keep the store somewhere else.

### Linked worktrees

Each folder has its own grant, and a linked worktree (`git worktree add`) is a folder of its own. A
tool can choose to let worktrees share the grant of their main checkout:

```ts
const trust = trustStore({ tool: 'tooly', shareWorktrees: true })
```

- The main checkout must have the worktree registered in its own `.git`. A folder with a `.git` file
  that only claims to be a worktree shares nothing, and neither does a submodule.
- `trust` in a worktree records the grant for the main checkout, and `untrust` removes it, for all of its
  worktrees. A policy's `paths` still match the worktree's own path.
- A grant made for the worktree's own folder still counts.
- One grant then covers every branch checked out in a worktree, someone else's pull request included.

The check reads git's files and runs no program.

### Opting in reads only the new place

A store opened with `vendorDirs` reads only its new place. Grants made
before, in the old place, are not carried over, so the person runs the
tool's `trust` command again, once per tool per machine. The old markers are
never read or touched, so an older release of the tool keeps using the old
place and still finds every grant it knew.

The new place is the old folder only outside Windows and macOS `native`, with
no `app`, no `<PREFIX>_ROOT` or `<PREFIX>_STATE_DIR`, and an `XDG_STATE_HOME`
that does not start with `~`. There the grants are already in place; anywhere
else the store starts empty.

Carrying grants over was tried and dropped. Each way of telling whether the
copy had already been made, and whether the old and new places really
differ, had a case that brought back a grant the person had revoked. Asking
once more is the safe failure.

### What a decision is keyed on

A key and a scope. The key is a root or a repository. The scope is `*` for the whole repository, or one tool:
any string the tool chooses, such as a runner id. This package gives a scope
no meaning. A whole-repository grant covers every scope.

```ts
await trust.trust(root, 'just') // trust only the repository's justfile
await trust.isTrusted(root, 'just') // true
await trust.isTrusted(root, 'mise') // false, until `trust(root)` or `trust(root, 'mise')`
```

The root is the absolute, symlink-resolved repository root. It is a path, not a hash of
the repository's contents. Two paths that lead to one repository share one
decision, because the person answered about the repository, not about the
path they typed. A `..` after a symlink is followed as the OS follows it. A
root that is or leads to a path too long for the operating system is refused:
every store method and the gate reject it with a `PathError` of kind
`unresolvable`, and so does a policy with `paths` rules. A
trusted repository stays trusted if it later pulls hostile changes, until
`untrust` or `untrustAll` removes the grant. A content
hash would ask again after ordinary edits. People asked that often learn to
approve without reading, which is less safe than a simple path rule.

A repository is `{ repo: 'host/owner/name' }`. It is for a clone that a tool
makes and may prune and make again in another folder: a grant on its path
would be lost each time. Scopes work the same as for a root.

```ts
await trust.trust({ repo: 'github.com/acme/api' })
await trust.isTrusted({ repo: 'GitHub.com/Acme/API' }) // true: keys are lower-cased
await trust.isTrusted('/work/github.com/acme/api') // false: a path is never a repository
```

`parseTrustRepo(input)` reads a key as every method does, and throws a
`TypeError` a CLI can report as a usage error. The key is trimmed and
lower-cased, and must be three parts: a host name (letters, digits, `-` and
`.`, so no `:` and no port), then an owner and a name of 1-200 characters
each. No part may be empty, `.` or `..`, and no space, backslash or control
character is allowed. A name ending in `.git` is refused, so a clone URL's
name and the bare name never make two grants: pass the name without `.git`.
There is one grant per host name, whatever the port: a key has no `:`, and
that is what keeps a repository apart from a Windows root such as `C:\x`
(below). Two servers on one host name, on different ports, share their grants.

A repository and a root never share a grant. A root starts with `/`, or with
a drive letter and `:` on Windows. A repository starts with a host name,
which is never empty and has no `:`. So a folder named `github.com/acme/api`,
wherever it is, is a path with grants of its own. A plain string is always a
path: `isTrusted('github.com/acme/api')` asks about that folder under the
current directory.

### How it is stored

A directory of marker files, one per trusted root, named
`${basename(root)}-${sha256(root).slice(0, 16)}`, containing the resolved
absolute path. In the name each character outside `A-Za-z0-9._-` becomes `-`,
and at most 220 characters of the basename are kept.
A repository's marker follows the same rule with its key in
place of the root: `api-<hash>`, holding `github.com/acme/api`. An older
release lists it as a root of that name and never reads it as a grant on a
folder. Creating and deleting a file are atomic and independent, so
two processes that trust two repositories at the same time cannot lose each
other's write. Each marker is written to a temp file and then renamed, so a
marker that exists is always complete. A marker counts only when it holds the
root it is named after, so a blank, damaged, renamed or copied one is no grant.

A grant for one scope is a file in `<marker>.scopes/` (a folder that keeps up to
231 characters of the basename), named from the scope
and its hash, holding the root and the scope on two lines. Whole-repository
markers keep the name and content they always had, so a store written by an
older release reads as it is, with no migration step.

The store directory is mode 0700 and each marker 0600, because the list of
trusted repositories is private. `trust()` tightens a store that an older
release left at 0755 and 0644, and `tighten()` does it on demand. On Windows
these modes do not apply and `tighten()` does nothing.

Two stores for two different `tool` names, or two `app`s under one `tool`,
never share a directory, so `tooly`'s grants and another tool's grants are
independent even on one machine.

## The gate

`resolveExecGate(store, { root, configured, flag?, scopes?, trusted? })` combines a
tool's configured value, an explicit per-run flag and the store into one
boolean the tool acts on. Every caller that uses it gets the same answer:

| flag | configured | trusted | allowExec | reason |
|---|---|---|---|---|
| `false` | any | any | `false` | `configured-off` |
| `true` | any | any | `true` | `allowed-by-flag` |
| (none) | `false` | any | `false` | `configured-off` |
| (none) | `true` | `false` | `false` | `untrusted` |
| (none) | `true` | `true` | `true` | `allowed` |

`flag: false` returns at once and does not read the store. `flag: true` is
consent for one run. The result's `trusted` field still reports whether the
root is trusted, but the flag is never saved. A one-time `--trust` does not
become a lasting grant that nobody remembers giving.

`root` is a root or a repository, `{ repo: 'host/owner/name' }`. The result's
`root` is the resolved key either way.

`scopes` lists what the run needs trusted, `['*']` by default. The root counts
as trusted only when every scope is. The result's `scopes` echoes the list and
`missing` names the scopes that are not trusted, so a tool can offer a grant
for each.

A tool can run another tool. A mise task runs mise, and mise can run its own
hooks. A task that a tool manager wraps runs that manager too. Pass every tool
a command will run, not only the one it names:

```ts
const gate = await resolveExecGate(trust, { root, configured, scopes: ['mise', 'just'] })
if (!gate.allowExec) console.log(`not trusted: ${gate.missing.join(', ')}`)
```

When `args.trusted` is set, it is used instead of `store.isTrusted(root, scope)`.
It is a boolean for every scope or a function of the scope.
This lets a tool add a policy on top of the marker store. A caller that has
already decided trust from a marker or a path/owner policy (as
`trustDecision` and `policyExecGate` do) passes that boolean in. A second,
marker-only lookup could disagree with it. `root` is still resolved through
`store.resolveRoot` in both cases, so the marker key and the policy match
use the same resolved path.

`withheldHint(toolName, { verb = 'trust', flag = '--exec' })` returns the
sentence every interface (CLI, TUI, web page) shows when the gate withholds
something, so users see the same instruction everywhere. `flag: null` drops
the per-run part, for a command that has no such flag. The sentence must
not suggest a flag the command will reject.

## The standing policy

A marker is one person's decision about one repository. A tool whose machine file
has a `trust:` block (`paths` globs and `owners`, in the tool's own
`@osdlc/config-layers` machine schema) can apply that policy on top of the store:

```ts
import { policyExecGate, trustDecision } from '@osdlc/trust-repo'

const policy = { paths: ['~/work/**'], owners: ['my-org'] }
const decision = await trustDecision(trust, root, policy, { expandPath, ownerOf })
// { trusted: true, by: 'marker' | 'path' | 'owner', rule? } or { trusted: false, by: null }

const gate = await policyExecGate(trust, policy, { root, configured, flag }, { expandPath, ownerOf })
```

`flag: false` (a `--no-exec`) returns `configured-off` before any lookup. It
reads no marker and does not call `ownerOf`, so no git runs.

`policy.scopes` holds rules for one scope each, checked after the top-level
rules, which cover every scope. `trustDecision` and `policyDecision` take the
scope as `opts.scope`, trimmed and checked as the store does. `policyExecGate`
takes `scopes` like `resolveExecGate`, calls `ownerOf` at most once, and
returns one decision per scope in `decisions`. A decision's `scope` says which grant or rules decided: `*` or the
scope itself.

```ts
const policy = { paths: [], owners: [], scopes: { just: { paths: ['~/work/**'], owners: [] } } }
const gate = await policyExecGate(trust, policy, { root, configured, scopes: ['just'] }, { expandPath })
// gate.decisions.just: { trusted: true, by: 'path', rule: '~/work/**', scope: 'just' }
```

The order is marker, then `policy.paths`, then `policy.owners`. `paths` are globs
(`**` crosses segments, `*` and `?` stay inside one; `pathGlobToRegExp`) matched as strings
against the resolved, symlink-free root, after the caller's `expandPath` has expanded `~` and
its own `{name}` tokens. `owners` match case-insensitively against `ownerOf(root)`, the
host and owner of the root's `origin` remote as `host/owner`. An entry is
`host/owner` (`gitlab.com/my-org`) or a bare `owner`, which means
`github.com/owner`. A bare owner from `ownerOf` is read the same way. So
`my-org` does not match a clone from `gitlab.com/my-org`. Without an `ownerOf`
the `owners` rule never matches a root. A repository key gives its own host
and owner, so it needs no `ownerOf`.

The policy takes a repository key as well as a root. `paths` never matches a
repository: it is not a path, and `**` would otherwise match every one.
`owners` matches the host and owner the key names, without calling
`ownerOf`, so `owners: ['acme']` trusts `{ repo: 'github.com/acme/api' }`.

For a root, owner trust believes the repository about itself. A git-backed `ownerOf`
reads the remote URL the repository's own git config reports, and that
config arrives with the directory. A folder unpacked from an archive, copied
from a shared drive, or cloned by someone else can name any owner. So
`owners` fits clones you made yourself. `paths` is the stronger form: it
names where the repository is on your disk, which the repository cannot
choose. A repository key does not have this weakness: its owner is the one
named in the key, by the person or by the tool that made the clone.

### Expanding paths

`expandTrustPath(raw, home, { platform?, resolveRoot? })` is the `expandPath`
most tools want. It expands a leading `~` (and `~\` on Windows), then resolves
symlinks in the pattern's static prefix, the folders before the segment with the
first `*` or `?`.
Without it, `/tmp/**` never matches on macOS, where the root resolves to
`/private/tmp/...`. Write patterns as absolute or `~` paths. A relative one
resolves against the current directory. A pattern that is or leads to a path too
long for the operating system matches nothing.

```ts
import { expandTrustPath } from '@osdlc/trust-repo'

const expandPath = (raw: string) => expandTrustPath(raw, home)
```

### The git owner lookup

`@osdlc/trust-repo/git` exports `originOwner(root)`, the `ownerOf` for the
`owners` rule. It returns the host and owner of `root`'s `origin` remote as
`host/owner`, or `null`. It runs `git remote get-url origin` with
`core.fsmonitor` off, with hooks off (typed-git's `hooksOffEnv`), and without
the caller's repository variables (typed-git's `REPOSITORY_VARS`: `GIT_DIR`,
`GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR` and the others) or its
`GIT_CONFIG`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT` and
`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` variables, so they cannot point git at
another repository or rewrite the remote. They are left out of git's
environment only; `process.env` is not changed. `GIT_CONFIG_GLOBAL`,
`GIT_CONFIG_SYSTEM` and `GIT_CONFIG_NOSYSTEM` are kept on purpose, as user
setup, so they can still change how the remote URL is read. A remote that is a local path, a
`github:` style shortcut or an unknown host has no owner.

```ts
import { originOwner } from '@osdlc/trust-repo/git'

const gate = await policyExecGate(trust, policy, { root, configured }, { expandPath, ownerOf: originOwner })
```

The main entry point runs no program. Only `@osdlc/trust-repo/git` runs git.

### Windows paths

Trust keys and `paths` globs are compared in one form. On Windows, `\`
becomes `/` and the drive letter becomes lower case, so `C:\Work\app` and
`c:/Work/app` are one repository. `normalizeTrustPath(path, platform?)` does
this, and `resolveTrustRoot` and `expandTrustPath` apply it. The rest of the
path keeps its case; `realpath` already gives an existing path its case on
disk.

Only the drive letter is folded. A root that no longer exists, typed in
another case (`C:\work\App` for `C:\Work\app`), does not match its old
marker, and a `paths` glob must use the case the folders have on disk. Two
different folders never share a key this way; a mismatch only makes a
grant miss.

## Wording

`withheldHint` takes the trust verb and the per-run flag in an optional second
argument. A tool with a nested verb (`tooly repo trust`) or a different flag name
(`--trust`) passes its own and does not need to write its own message.

## Runtime

Runs under Bun and Node. It uses `node:fs/promises`, `node:path`, `node:crypto`,
`@osdlc/etag-write`, `@osdlc/path-guard` and `@osdlc/tiered-dirs`. It does not use `child_process`.
`@osdlc/trust-repo/git` runs git through `@osdlc/command-seam` and `@osdlc/typed-git`.

## Stability

The package is 0.x, so any minor release may break the API. Every export is
experimental. The package decides whether a repository's own scripts may run,
and its policy layer is new. Its shape stays open until it has had a security
review. Any release may change or remove an experimental export. The one
exception is `envVars`, a re-export of `@osdlc/tiered-dirs`, where it is
stable; this package re-exports it as it is.

The experimental exports of `@osdlc/trust-repo`:

`ExecGate`, `ExpandTrustPathOptions`, `PolicyBy`, `PolicyDecision`, `PolicyDecisionOptions`,
`PolicyExecGate`, `ResolveExecGateArgs`, `TRUST_MARKER_DIR`, `TrustBy`, `TrustDecision`,
`TrustGrant`, `TrustKey`, `TrustKeyKind`, `TrustPlatform`, `TrustPolicy`, `TrustRepoKey`, `TrustResult`,
`TrustRules`, `TrustStore`, `TrustStoreInRepositoryError`, `TrustStoreOptions`, `TrustVendorDirs`, `WHOLE_REPO_SCOPE`, `expandTilde`,
`expandTrustPath`, `homeDir`, `normalizeTrustPath`, `parseTrustRepo`, `parseTrustScope`, `pathGlobToRegExp`, `policyDecision`, `policyExecGate`, `resolveExecGate`, `resolveTrustRoot`,
`trustDecision`, `trustStore`, `trustStoreDir`, `withheldHint`, `xdgHome`

The experimental exports of `@osdlc/trust-repo/git`:

`originOwner`

A test compares this list with the `@experimental` tags in the source.

## Platforms and runtimes

Linux and macOS for the 0.x line. Trust paths match on Windows (see Windows
paths), and those rules are tested on every platform. A store with
`vendorDirs` lives in Windows' own state home, `%LOCALAPPDATA%\state`; one
without keeps the old XDG place, under `%USERPROFILE%\.local\state`. File
modes do not apply there. Full Windows support is planned before 1.0.

Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`, ESM only. Bun also runs it, through the compiled `dist/`. The tests run
on Vitest under Node.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
