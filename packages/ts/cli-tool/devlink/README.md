# `@osdlc/cli-tool/devlink`

Run a system-installed CLI tool from a development checkout, and keep a
history of which checkouts have been linked. A tool can also let a project that
installs it in its own `node_modules` pin the version that runs there; that is
off unless the spec asks for it.

```sh
tooly dev install            # once: put a shim for this checkout's launcher onto PATH
tooly dev link               # this checkout is now the one every `tooly` runs
tooly dev history            # every checkout ever linked, most recent first
tooly dev use #2             # back to an earlier one …
tooly dev use canonical      # … or to the install itself
tooly dev status             # which checkout runs now, and why
tooly --where                # ask the running process (with runMain)
```

`tooly` here is any tool that mounts this package under its `dev` noun.

## Why

A CLI you develop is also a CLI you use, and the two need different code. The
installed one should follow one linked checkout from anywhere on the machine,
optionally run the checkout you are standing in, and go back to
the published install with one verb. Every tool that ships as an installable
binary builds this again, with a `HOME` override in one tool and a config file
in another. None of them remembers where it pointed last week.

This package implements it once: a spec the tool declares, a resolution
order, a state directory, and a history.

## Resolution order

Five layers. The first that matches wins. `<NAME>` is the tool name upper-cased
(`tooly` → `TOOLY`, `pr-updater` → `PR_UPDATER`).

| Layer | Wins when | Off when |
|---|---|---|
| env | `<NAME>_HOME` names a checkout by absolute path | never. An explicit value always applies; a relative one is ignored |
| cwd | the spec sets `cwdLayer: true` and the cwd is inside a checkout of this tool | the spec leaves `cwdLayer` unset, a suppressor is set, or `<NAME>_CWD_DEV=0` |
| link | `<config>/<name>/home` names a checkout (or, with `onDeadLink: 'newest-surviving'`, names one that is gone and an earlier one survives) | a suppressor is set |
| project | the spec sets `packageName` and `projectLayer: true`, and a project above the cwd has that package in its `node_modules` | the spec does not set `projectLayer: true`, a suppressor is set, or `<NAME>_PROJECT=0` |
| local | none of the above | never |

So you can do both: `dev link` (or `<NAME>_HOME`) runs a development checkout
everywhere, and otherwise the installed copy runs. With `projectLayer: true`, a
project that installed the tool runs its own pinned copy in between.

The project layer finds the package in the nearest `node_modules` above the
real cwd, following a pnpm symlink into its store; `NODE_PATH` and Node's
global folders are not searched. It runs
the tool's entry from the package's `bin` with the runtime its `#!` line names
(`node`, or `bun`), by the file's path, never through a `node_modules/.bin`
shim, so Windows works the same. The copy that is already running is `local`,
by real path, and the copy it starts is told so through `<NAME>_LAUNCH_LAYER`.
The hand-off is silent when both copies have the same version; otherwise it
prints one `running` line naming both versions. When the project's
`package.json` lists the package but nothing is installed, the tool prints one
line saying so and runs the global copy. `dev` subcommands never hand off:
they manage your own link. The bash launcher has no project layer, because it
cannot read `package.json`.

The project layer is off unless the spec turns it on. With it on, the global
command runs the copy in a cloned repository's `node_modules`, before the tool
has checked anything. turbo, nx and `ng` do the same. Turn it on only for a tool
that people run in projects they trust. `<NAME>_PROJECT=0` turns it off
for a shell. With it off, `npx --no-install <name>` or `pnpm exec <name>` runs
the version a project pins.

The `running … (why)` line on stderr appears only on a hand-off to another
copy, never for `local`. `<NAME>_QUIET=1` silences it.

[Launch order](../docs/guide/launch-order.md) walks through the
decision with diagrams, the variables, and what `--where` prints for each
layer.

The cwd layer is off unless the spec turns it on. With it on, running the tool
in any directory that passes the checkout test runs that directory's code. A
marker such as `src/cli.ts` is in many projects, so a cloned repository could
pick the code. Turn it on only with a marker no other project has, and set
`packageName` too.

A checkout is a directory that has the marker file. When the spec sets
`packageName`, its `package.json` must also have that `name`.

A layer naming a directory that is no longer a checkout is skipped, not an
error. Deleting a linked checkout must not break the installed tool. A layer
naming the launcher's own checkout resolves to `local`, so a link to the
installed checkout never re-execs itself.

A tool that would rather keep its developers on development code sets
`onDeadLink: 'newest-surviving'` in its spec. Then, when the link names a
checkout that is gone (a deleted worktree), the link layer runs the newest
checkout that `dev link` or `dev use` selected before and that is still a
checkout, and says so in its `running` line. Only a dead link falls back: with
no link at all (`dev off`) the install runs, and a suppressor turns the
fall-back off with the rest of the layer. The default, `'local'`, skips the
layer as above. The link file is not rewritten: it keeps naming the dead
checkout, `dev status` marks it invalid and shows what runs instead, and the
next `dev link` or `dev use` replaces it. `--where` in the process that runs
names the link layer, as for a live link.

A suppressor is an environment variable whose presence turns off the cwd,
link and project layers. A tool that a host program runs names the host's root
variable, so a machine-wide link never silently changes which code the host
runs.

`<config>` is the config home of the tool's standalone tier under the `xdg`
convention ([`@osdlc/tiered-dirs`](https://www.npmjs.com/package/@osdlc/tiered-dirs)):
`${XDG_CONFIG_HOME:-~/.config}` on Linux and macOS. A relative `HOME` counts
as unset there and in the bash launcher, and the account's home is used, so a
link file under the cwd is never read. The spec's `vendorDirs` (`{ vendor, envVars }`) names the override
variables that move it. `<PREFIX>_CONVENTION` does not: the convention is
pinned to `xdg`, where the bash launcher looks. On macOS, when a link file is
still at the old `~/Library/Application Support/<name>/home` and not at the
new path, `dev status` prints the `mv` command that moves it.

A tool that keeps its state somewhere else by default, such as `~/.tooly`,
sets `stateDir: '~/.tooly'` in its spec. That directory replaces
`<config>/<name>/` (no `<name>` is appended), and `XDG_CONFIG_HOME` is then
not read. The override variables still win: `<PREFIX>_CONFIG_DIR` moves the
state to `<dir>/<name>/` and `<PREFIX>_ROOT` to `<root>/config/<name>/`, as
without it. The bash launcher bakes the same path in, so `dev link` and the
launcher agree. The value is `~/` and then a relative path of letters, digits,
`.`, `_` and `-`; `validateSpec` and `renderLauncher` refuse anything else.
In a test runner process the tiered-dirs test root still wins, as it does over
the `xdg` default, and injected `dirs` win over `stateDir`.

Two files live under `<config>/<name>/` (or the `stateDir`):

| File | Holds | Read by |
|---|---|---|
| `home` | the active link: one absolute path, or absent | the launcher, with `cat` |
| `history.jsonl` | every `link` / `use` / `off` event, append-only | `history`, `use #n` |

The `home` file is a bare path rather than JSON because a bash launcher reads
it before any runtime exists.

A spec with `onDeadLink: 'newest-surviving'` keeps a third file there,
`candidates`, for the same reason: the checkouts to fall back to, newest first,
one absolute path per line. `dev link` and `dev use` rebuild it from the
history each time (one line per checkout, at most 32), so the links made
before the tool turned the option on count too. A checkout that is gone stays
listed, because a worktree is often added again at the same path; `dev off`
leaves the file as it is. `resolve()` and the bash launcher both walk this
file, never `history.jsonl`, and both skip a line that is not an absolute path.
A missing or unreadable file reads as an empty list. A tool without the option
never writes it.

## The spec

```ts
import { envVars } from '@osdlc/cli-tool'
import { validateSpec, type ToolSpec } from '@osdlc/cli-tool/devlink'

export const SPEC: ToolSpec = validateSpec({
  name: 'tooly',          // the command; the state segment; the env stem
  marker: 'bin/tooly.js', // exists in every checkout of this tool, nowhere else
  entry: 'src/cli.ts',    // what a selected checkout runs (default: marker)
  runtime: 'bun',         // optional: 'node' runs the entry under node instead
  launcher: 'bin/tooly.js', // what the PATH shim from `install` runs
  aliases: ['ty'],         // extra PATH names
  packageName: '@example/tooly', // optional: package.json name a checkout must have
  cwdLayer: false,        // optional: true runs a checkout above the cwd
  projectLayer: false,    // optional: true runs the copy in a project's node_modules
  onDeadLink: 'local',    // optional: 'newest-surviving' falls back to an earlier checkout
  suppressors: [],        // env vars whose presence turns off cwd, link + project
  vendorDirs: { vendor: 'com.example', envVars: envVars('EXAMPLE') }, // where state lives
  stateDir: '~/.tooly',   // optional: the state's default in place of <config>/tooly
})
```

## Two launcher shapes

A launcher is the file on PATH. It decides which checkout runs. Where it can
make that decision depends on what the canonical install is.

A JavaScript shim (the tool's npm `bin`) hands off before running its own
code. The short way is `runMain(main, { …, devlink: devlinkHook(spec) })`, which also answers
`<tool> dev …` (see the cli-tool README, "Running from a checkout"). By hand,
it calls `resolve` and `execSelection`:

```ts
#!/usr/bin/env bun
import { execSelection, resolve } from '@osdlc/cli-tool/devlink'
import { main } from '../src/cli.ts'
import { SPEC, checkoutRoot } from '../src/devlink.ts'

const argv = process.argv.slice(2)
const handedOff = execSelection(SPEC, resolve(SPEC, { self: checkoutRoot() }), argv)
process.exitCode = handedOff ?? (await main(argv))
```

`execSelection` returns `null` for a `local` selection, meaning run your own
code. Otherwise it sets `<NAME>_LAUNCH_LAYER` to the winning layer, as the bash
launcher does, and runs `bun --no-env-file --config=<null device> run
<entry>` (`node <entry>` for a `runtime: 'node'` spec, and a project copy's
bin under the runtime its `#!` line names). On POSIX it replaces the
process with `process.execve`, as the bash launcher's `exec` does, so signals
and the exit status belong to the program that runs. On Windows, on a Node
without `execve`, and when `execve` fails for a reason other than `ENOENT` or
`EACCES`, it spawns with inherited stdio and returns the exit code.
This is the one place devlink hands a run to another program. The two flags
keep Bun from reading `.env*` and `bunfig.toml` in the cwd, which is often a
repository the user does not control: a `.env` would set the tool's
environment, and a `bunfig.toml` `preload` would run that repository's code
first. The bash launcher passes the same flags. A checkout's own
`bunfig.toml` is not read either. Under Bun the `bun` is the one already
running (`process.execPath`), because the first `bun` on `PATH` can be a
proto shim that refuses to start bun from inside bun. Otherwise `bun` is
looked up on the absolute `PATH` entries only, so a `bun` the cwd's repository ships is never run
through a relative entry or, on Windows, the current folder. With none
found, `execSelection` says so and returns 1. Pass `{ bun }` to name the
binary yourself.

`devlinkHook` also refuses a checkout chosen by the env, cwd or link layer
whose dependencies are not installed, as the bash launcher's `need_deps` does,
so a fresh clone says `<name>: <checkout> has no node_modules. Run 'bun
install' there.` (or names the missing package) and exits 1, instead of
failing inside the checkout's code. For a `runtime: 'node'` spec the line
says `Run its package manager's install there.` instead.
`missingDependency(checkout, entry)` is that check, for a launcher written by
hand.

A bash launcher is for a tool whose canonical install is a compiled binary or
built JavaScript, so the choice must be made before any runtime exists.
`renderLauncher(spec)` writes the same layer checks in bash. It throws for a
spec that sets `packageName`, because bash cannot read JSON reliably; use a
JavaScript shim for such a tool. So a bash-launcher tool that turns the cwd
layer on has only its marker to tell its checkout from another project, and
the marker must be unique. The bash launcher reads a drive path such as
`C:/x` in `<NAME>_HOME` as absolute only under Git Bash, MSYS or Cygwin, as
`resolve()` does only on Windows. It finds `bun` and `node` on the absolute
`PATH` entries only, as `execSelection` does, and exits 1 with a message
when none is found. With `runtime: 'node'` it runs every source entry under
node instead of bun. The tool commits the result, and `launcherDrift(spec, checkout)` in its test suite
fails when the committed file no longer matches the rendered one. Pass
`{ builtEntry }` to prefer a built file under Node. A dev checkout of the
tool itself (`node_modules` present, and `bun` on PATH, or `node` for a
`runtime: 'node'` spec) still runs its own source, so a committed built entry
never hides the code being edited. Under node, a checkout whose path has a
`node_modules` folder is an install and runs the built entry, since `npm i -g`
nests the package's dependencies in its own `node_modules` and node will not
strip types there.

The package's launcher test drives the rendered script through every layer with
a fake `bun` on PATH and asserts it picks what `resolve()` picks.

## A checkout that runs under node

A tool whose source runs under node sets `runtime: 'node'` in its spec. A
selected checkout then runs `node <entry>`, by the entry's path, with no
flags: node reads no `.env` or config file from the cwd unless told to. The
`node` is the one running when this process is node, else the first `node` on
an absolute `PATH` entry; pass `{ node }` to `execSelection` to name it. The
bash launcher does the same for a selected checkout and for its own source.
A project's copy is not affected: it runs under the runtime its bin's `#!`
line names, whatever the spec says.

The entry is the source itself, not a built file, so the code you edit is the
code that runs, as it is under bun. A TypeScript entry (`.ts`, `.mts`, `.cts`)
runs through Node's own type stripping, which is on by default from Node 22.18
(and 23.6). Node strips types and nothing else, so the checkout's code must
use only erasable syntax (no `enum`, no `namespace`, no parameter
properties), mark type-only imports with `import type`, import its own files
with their `.ts` extension, and not rely on `paths` aliases; a `.tsx` or `.jsx` entry is refused by `validateSpec`. A
tool whose code needs more than that keeps `runtime: 'bun'`, or points
`entry` at a built `.js` file and builds before it runs. The reasons are in
[D-05](../docs/planning/decisions/D-05-node-checkouts-run-their-ts-source.md).

`dev link` and `dev use` check the entry before they write the link, and
refuse with exit 1 when it cannot run:

```text
tooly dev: cannot run /src/tooly: src/cli.ts is TypeScript, which node runs only from 22.18 on; /usr/bin/node is v22.17.0. Install Node 22.18 or later, or point the spec's entry at a built .js file.
```

The entry must be a file, under either runtime. Under node, a TypeScript
entry must not sit under a `node_modules` folder, where node refuses to strip
types, and the `node` found as above must be 22.18 or later. The running node
answers from `process.versions`; under bun, `node --version` is asked once.
The launch itself does not check the version again, since under bun that
would cost a spawn on every run; a node that is downgraded after `dev link`
fails with its own `Unknown file extension ".ts"` error.

## The verbs

Mount them with `await runDevCli(spec, argv, { self })`, which gives a
`<tool> dev <verb>` command with no framework and resolves to the exit code. Or call the functions in
`src/devlink/ops.ts` from your own CLI framework.

| Verb | Effect |
|---|---|
| `install [--bin-dir DIR]` | write a shim for the launcher into `DIR` (default `$XDG_BIN_HOME` when it is an absolute path, else `~/.local/bin`) as the name and each alias. The shim is a small `sh` file, not a symlink: when its checkout is deleted it says so and exits 1. Idempotent; replaces a symlink or an older shim; refuses any other file; warns when `DIR` is not on PATH |
| `link [PATH] [--label L]` | write `PATH` (default: the checkout above the cwd, else `self`) as the link, and record it |
| `use <#N \| PATH \| canonical>` | switch to history entry `N` (1 = most recent), a path, or clear the link; recorded |
| `off` | clear the link; recorded when one was set |
| `status` | the winning layer and every layer's state, `--json` for the full shape |
| `history` | one row per checkout ever linked, most recent first, with branch and HEAD at link time, `*` for active, `missing` when deleted |

The verbs are commands of [`@osdlc/cli-tool/command`](../README.md), so every
one takes `--dry-run` (compute, write nothing), `--json`, `--output` and
`--help`, and `<tool> dev help` and `<tool> dev schema` describe them.
`<tool> dev --help --all` ends with the resolution order the spec gives.

The `--json` documents have `schemaVersion` and a `kind`: `dev-install`,
`dev-link`, `dev-use`, `dev-off`, `dev-status` and `dev-history`. `use` says
what it chose in `selected` (`checkout` or `canonical`). `history` lists its
rows in `checkouts`, and `--output jsonl` prints one `dev-checkout` per line.
A failure prints an `error` document.

The command model and zod load only when `dev` is typed. zod is a peer
dependency, so list it in your tool's own `dependencies`.

Branch and HEAD are read from `.git` directly (a plain repo or a worktree's
`gitdir:` file), never by spawning git. Anything unreadable is `null`.

## Prior art

import-local, webpack-cli, the Angular and ember CLIs, gulp-cli, turbo and nx
also run a project's own copy, which devlink does only when the spec asks; npm, pnpm and bun link and yalc are the
symlink and copy versions of `dev link`. [Launch
order](../docs/guide/launch-order.md#how-other-tools-do-it) compares
them with devlink, tool by tool.

## What is not here

- A standalone `devlink` binary. The spec belongs to the tool, so a generic
  command would have nothing to act on.
- Installation. Devlink never fetches a tool: it links checkouts and runs a
  copy a project already installed. The canonical install is whatever
  `npm i -g` or a compiled binary put on PATH.
- Windows launchers. The bash template and the shims are Unix only, so
  `runDevCli` on Windows prints that `<tool> dev` is not available there and
  exits 1. The JavaScript shim works anywhere bun does.

## Development

```sh
pnpm test
pnpm run typecheck
```
