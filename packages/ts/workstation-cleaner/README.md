# @osdlc/workstation-cleaner

Get disk space back on a developer's machine, without losing work. Disks fill
up with tool caches (`target/` and `node_modules` folders, package manager
stores, Docker images, editor storage), git worktrees and branches whose work
has landed, and local AI models nobody has used for weeks. workstation-cleaner
finds them across the machine, says what deleting each one would cost, checks
everything again just before it deletes, and deletes only what nothing objects
to: a worktree an editor or an agent still has open stays, and so does a
branch with commits no remote has, unless you allow it by name.

It is for developers who keep many checkouts and worktrees, often made by
coding agents, and want one command for the whole machine in place of one
prune command per tool. It is also a library, for adding your own kinds of
thing to clean, or your own reasons not to delete one.

Do not use it:

- for scheduled or unattended cleaning: it runs only when a person runs it,
  and `clean` asks before it deletes;
- to free space at once, by a set amount, whatever it takes: it skips what it
  cannot check, and does not delete files in use;
- for stores only root can clean, such as a system package cache;
- on Windows, where it is untested ([Install](#install) says what to expect);
- as the only copy of work you care about: it keeps unlanded work by default,
  but a worktree's ignored files, such as a local `.env`, go with it.

### How it works

A plugin proposes **candidates** (things that could be deleted) and
**objects** to candidates. The core decides what runs, checks again, and has
each owner delete its own candidates, with one flat plan and one receipt. The
`git` plugin is
[`@osdlc/repo-cleaner`](https://github.com/osdlc/osdlc/blob/main/packages/ts/repo-cleaner/README.md):
its sweep supplies worktrees and branches, and its `removeCandidate` deletes
them, under repo-cleaner's safety model.

This release is the library, the `git`, `cargo`, `node`, `vscode`, `cursor`, `orca`, `docker`, `ollama`, `agent-history`, `jetbrains` and `toolchains` plugins, and the `workstation-cleaner` command.
It runs only when a person runs it: there is no scheduled or unattended run
([why](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/planning/decisions/attended-only.md)).

[How it works](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/guide/how-it-works.md) says how the package is built.
The [decision notes](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/planning/decisions/) say why it has this shape: the
[plugin model](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/planning/decisions/plugin-model.md), [attended runs only](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/planning/decisions/attended-only.md)
and [the name](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/planning/decisions/name.md).

## Install

The command, installed once or run with `npx`:

```sh
npm install --global @osdlc/workstation-cleaner
# or, without installing
npx @osdlc/workstation-cleaner status
```

The library, in a project of your own (ESM only):

```sh
npm install @osdlc/workstation-cleaner
```

Node 22.22.2 or later (or 24.15.0+, or 26+).

Platforms: macOS and Linux; Windows untested. CI runs the tests on both
macOS and Linux. On Windows it installs and runs, but expect it to propose
little: it reads the process table with `ps` and `lsof`, which Windows lacks,
so the plugins that check what is running refuse what they cannot check, and
the shipped descriptors name folders for macOS and Linux only.

## Quick start

### Command line

```sh
workstation-cleaner setup               # asks which folders hold your code, and saves them
workstation-cleaner status              # every candidate, what deleting it costs, what objects to it
workstation-cleaner plan -o plan.json   # the same, saved
workstation-cleaner clean --plan plan.json   # checks again, shows the steps, asks, then deletes
```

`status` and `plan` delete nothing; `clean` asks first, `clean --dry-run`
shows what it would delete, and `serve` opens a local web view.
[Command line](#command-line) has every command and flag.

### Library

A program runs the same phases itself. Here a plugin owns one candidate:
`survey` runs scope, discover and object; `plan` decides what runs; and
`clean` checks again, then deletes. [Phases](#phases) says what each phase
does and how to write a plugin with `@osdlc/workstation-cleaner/plugin`.

```ts
import { join } from 'node:path'

import { clean, plan, survey, type Plugin, type RunCtx } from '@osdlc/workstation-cleaner'

// A plugin that owns one candidate: a cache directory idle for a week, inside the target.
const dir = join(process.cwd(), 'build-cache')
const cache: Plugin = {
  name: 'cache',
  detect: () => true,
  discover: () => [
    {
      id: `artifact:${dir}`,
      kind: 'artifact',
      path: dir,
      owner: 'cache',
      why: 'idle for a week',
      evidence: { bytes: 4096 },
    },
  ],
  delete: (c) => `removed ${c.path}`,
}

const ctx: RunCtx = { cwd: process.cwd(), targets: [process.cwd()], targetsGiven: true, allow: [] }
const found = await survey([cache], ctx) // scope, discover, object
const receipt = await clean(plan(found), [cache], ctx) // re-check, prepare, delete, deleted
```

## Compared with

workstation-cleaner puts many tools' leftovers in one plan, with one check
before the delete and objections across tools. When you need only one part
of that, a tool made for it can be the better pick:

- **[npkill](https://github.com/voidcosmos/npkill)**: pick it to browse
  `node_modules` and other build folders (its profiles cover Python, Rust and
  more) in a fast interactive list and delete them by hand. It does not look
  at git, open editors or caches outside your projects.
- **[kondo](https://github.com/tbillington/kondo)**: pick it to clean the
  build output of 20+ project types, by age, from a CLI or a GUI, on Windows
  too. It is "essentially `rm -rf` with a prompt", in its own words: it does not
  check what is in use.
- **[disk-space-saviour](https://github.com/link-foundation/disk-space-saviour)**:
  the closest in purpose. Pick it for the widest set of caches, for Docker
  data inside running containers, or for an emergency mode that frees a set
  amount. It protects git work, but does not remove landed worktrees or
  branches, and its README describes no plugins of your own.
- **Single-tool prune commands** (`docker system prune`, `brew cleanup`,
  `cargo sweep`, `pnpm store prune`, `uv cache prune`): pick one when a single
  tool's cache is the problem. They know their own data best; several of
  workstation-cleaner's plugins and descriptors run such a command
  (`pnpm store prune`, `uv cache prune`, `bun pm cache prune`,
  `docker builder prune`) after their own checks.
- **[`@osdlc/repo-cleaner`](https://github.com/osdlc/osdlc/blob/main/packages/ts/repo-cleaner/README.md)
  alone**: pick it when only git worktrees and branches matter, or to judge
  remote branches and pull requests. It is workstation-cleaner's `git` plugin,
  with the same safety rules, and has no caches or other plugins to wait for.

## API reference

Three entry points, and the descriptor schema:

| Entry | For | Main items |
| --- | --- | --- |
| `@osdlc/workstation-cleaner` | Running a cleanup from code | `survey`, `plan`, `clean`, `inspect`, `recheck` and `decide`; `BUILT_IN_PLUGINS` and each built-in plugin (`gitPlugin`, `cargoPlugin`, `nodePlugin`, …); loading plugins and descriptors (`loadPlugins`, `readDescriptor`, `descriptorPlugin`); the errors (`StalePlan`, `HookTimeout`, `DescriptorError`); and all of `./plugin` |
| `@osdlc/workstation-cleaner/plugin` | Writing a plugin | `definePlugin`, `PLUGIN_API`, `pluginKit`, the contract's types (`Plugin`, `Candidate`, `Objection`, `Ctx`, `RunCtx`), `FatalRun`, the explanation helpers (`fromLegend`, `legendEntry`, `ExplainedError`) and `z` |
| `@osdlc/workstation-cleaner/testing` | Testing a plugin | `contractSuite`, `fakeContext`, `fakeRunner`, `fakeProcesses`, `tempHome`, `ageTree` |
| `@osdlc/workstation-cleaner/schemas/descriptor-1.json` | Editors | The descriptor format as JSON Schema |

Every export has TSDoc, and the declaration files the package ships are the
full reference: an editor shows them on hover, and
[unpkg](https://unpkg.com/@osdlc/workstation-cleaner/dist/) shows them online
(`dist/index.d.ts`, `dist/plugin.d.ts`, `dist/testing.d.ts` and the files they
re-export). The sections below explain each part.

### Reference only

The examples in
[`examples/`](https://github.com/osdlc/osdlc/tree/main/packages/ts/workstation-cleaner/examples)
run every TypeScript block in this README against the built package, and use
most of the main entry. A test checks that each value it exports is used by
an example or named here. These are reference only, to read or compare
with, and no example runs them:

- Objection codes: `OUTSIDE_ROOTS`, `DISCARD_USER_DATA`, `UNMEASURED`,
  `AGENT_WORKTREE`, `FOLDER_UNREADABLE`, `DUPLICATE_ENTRY`, `IN_USE`,
  `NO_PRUNE_TOOL`, `CLOSE_TERMINALS`, `VSCODE_IN_USE`,
  `VSCODE_STATE_UNREADABLE`, `VSCODE_UNKNOWN_WORKSPACE`, `CURSOR_IN_USE`,
  `CURSOR_STATE_UNREADABLE`, `CURSOR_UNKNOWN_WORKSPACE`, `OLLAMA_IN_USE`,
  `OLLAMA_PS_FAILED`, `OLLAMA_UNREACHABLE` and `OLLAMA_USE_UNKNOWN`.
- Candidate kinds: `DOCKER_VOLUME`, `DOCKER_IMAGE`, `DOCKER_BUILD_CACHE` and
  `OLLAMA_MODEL`.
- Limits and defaults: `DELETE_LIMIT_MS`, `MEASURE_BUDGET_MS`,
  `RUN_LIMIT_MS`, `VAR_COMMAND_LIMIT_MS`, `VAR_FILE_LIMIT_BYTES`,
  `DEFAULT_MAX_ENTRIES`, `DEFAULT_IDLE_HOURS`, `DEFAULT_SELECTION` and
  `idleHoursSetting`.
- Lists of values: `COST_DESCRIPTIONS`, `DELETE_OUTCOMES`, `DROP_REASONS`,
  `HOOKS`, `LEVELS`, `OSES`, `RUN_OUTCOMES`, `CORE_LEGEND`, `BUILT_IN_VARS`,
  `PERSONAL_FOLDERS` and `DEFAULT_AGENT_FOLDERS`.
- Formats and versions: `VERSION`, `PLAN_VERSION`, `RECEIPT_VERSION`,
  `DESCRIPTOR_VERSION`, `DESCRIPTOR_SCHEMA_URL`, `PlanSchema`,
  `ReceiptSchema`, `DescriptorRecordSchema`, `DescriptorSchema`,
  `DescriptorCandidateSchema`, `ProjectEntrySchema` and
  `SHIPPED_DESCRIPTORS`.
- Errors no example raises: `HookTimeout`, `SelectionError`, `PackageError`,
  `PackageLoadError` and `DescriptorLoadError`.
- The command line's and the built-in plugins' own helpers: `checkSelection`,
  `runOutcome`, `outsideHomeNote`, `pathProblem`, `osOf`, `agentFoldersOf`,
  `CURSOR_WORKTREES` and `ORCA_BUNDLE_CLI`.

## Stability

The package stays on 0.x for now. What each part promises:

- **Stable:** `@osdlc/workstation-cleaner/plugin`, `@osdlc/workstation-cleaner/testing`
  and the rest of the main entry. Tests pin what each entry exports. A change
  that breaks one comes only in a minor release, and its changelog entry
  starts with **Breaking:**. A patch release never breaks one.
- **Experimental:** the items listed below, which carry `@experimental` in
  their TSDoc. They are the command line's and the web view's own parts. Any
  minor release may change them, or move them off the main entry.
- **Values may be added:** `RunOutcome`, `DropReason`, `DeleteOutcome` and
  `Level` may gain values in a minor release, so handle one you do not know.

### Experimental items

<!-- tests/api.test.ts checks this list against the @experimental tags. -->

- Plan and receipt files: `PLAN_VERSION`, `RECEIPT_VERSION`, `PlanSchema`,
  `ReceiptSchema`, `DescriptorRecordSchema`, `parsePlan`, `readPlan`,
  `writePlan`, `writeReceipt` and `runOutcome`. The `Plan` and `Receipt`
  types that `plan` and `clean` return are stable.
- Results as the command line and the web view word them: `summarize`,
  `summaryText`, `outcomeOf`, `SummaryOptions`, `ResultSummary`,
  `ResultOutcome`, `ResultSection`, `ResultCard`, `ResultRow`, `Tally` and
  `Tilde`.
- The command line's selection checks: `decidePlan`, `checkSelection`,
  `SelectionError` and `GrantedFor` (with `clean`'s `grantedFor` option).
- Loading plugins the way the command line does (see
  [Loading plugins from code](#loading-plugins-from-code)): `findPlugins`,
  `loadPlugins`, `Loaded`, `Packages`, `PackageError`, `PackageLoadError`,
  `loadPackages`, `packageEntries`, `packageRoots`, `LoadedPackage`,
  `PackageEntry`, `PackageFailure`, `loadDescriptors`, `findDescriptors`,
  `DescriptorLoadError`, `SHIPPED_DESCRIPTORS`, `DescriptorProblem`,
  `DescriptorSource`, `DescriptorSources`, `FoundDescriptors` and
  `LoadedDescriptor`. Reading and checking one descriptor (`readDescriptor`,
  `parseDescriptor`, `descriptorPlugin`) is stable.
- Helpers the built-in plugins share: `osOf`, `ORCA_BUNDLE_CLI`,
  `CURSOR_WORKTREES` and `agentFoldersOf`.

## Phases

Plugins run in the order they are given. The command line runs the shipped
ones, `BUILT_IN_PLUGINS`, in that list's order: `git`, `cargo`, `node`, `vscode`, `cursor`, `orca`, `docker`, `ollama`, `agent-history`, `jetbrains`, `toolchains`.
The order decides which plugin keeps a duplicate, and the order `prepare` and `deleted` run in.

Each shipped plugin is one `definePlugin({ name, api, settings, create })`
value: `api` is `PLUGIN_API`, `settings` is the zod schema of its entry in the
config's `plugins` (the core adds `enabled` and makes it strict), and `create`
builds the plugin from those settings, validated with defaults filled in, and
the plugin kit (see [The plugin kit](#the-plugin-kit)). A plugin of your own is
written the same way, from `@osdlc/workstation-cleaner/plugin`, which holds
`definePlugin`, `PLUGIN_API`, the contract's types, the kit, `CommandFailed`
and `z` (the zod the core validates settings with), and nothing of the run; the
main entry exports all of it too. [Writing a
plugin](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/guide/writing-a-plugin.md) is the guide: writing, testing and
publishing one.

```ts
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { PLUGIN_API, definePlugin, z } from '@osdlc/workstation-cleaner/plugin'

export default definePlugin({
  name: 'scratch',
  api: PLUGIN_API,
  // The core refuses a root that is not absolute.
  settings: z.object({ dir: z.string().refine(isAbsolute, 'dir must be an absolute path') }),
  create: ({ settings, kit }) => ({
    name: 'scratch',
    detect: () => true,
    roots: () => [settings.dir],
    discover: () => {
      const out = join(settings.dir, 'out')
      return existsSync(out) ? [kit.candidate({ kind: 'scratch', path: out, why: 'built' })] : []
    },
    delete: (c, ctx) => kit.remove(c.path!, ctx),
  }),
})
```

| Phase | Who | What |
| --- | --- | --- |
| scope | each plugin | adds roots to look in; the only way a plugin adds a repository |
| discover | each plugin | proposes candidates; two with the same id, or path candidates with the same real path, are one: the first plugin's stands, with a warning naming both |
| object | each plugin | objects to any candidate; sees no other plugin's objections |
| object, offline | each plugin left out because it reads state outside home | `objectOffline`, in place of `object`: the objections it can make without reading outside the home folder (see below) |
| decide | core | `refuse` blocks, `protest` needs `--allow <code>`, `note` does not gate |
| re-check | core | discovers and objects again; a candidate now refused is `blocked`, a protest not granted `not-allowed`, a vanished one `gone`, one whose evidence moved, that its owner holds now and did not in the plan, or a `capped` one that grew, `changed`; a plan with a candidate whose owner is no known plugin throws `StalePlan` |
| prepare | every plugin | before the delete; a throw stops only that candidate, a `FatalRun` stops the run. `ctx.run` holds the candidates the run deletes. A returned sentence is kept in the step's `prepared`, even if the candidate then fails |
| delete | the owner | returns the receipt sentence, or `{ text, outcome?, freed? }` (see [What a delete came to](#what-a-delete-came-to)) |
| deleted | every other plugin | after the delete; best effort, failures are in the receipt. Returns `{ outcome: 'not-tracked', text? }` when it keeps no record of the candidate, which the receipt notes and is not an error |

Any hook may answer straight away or return a promise. The core awaits each
one in turn, one plugin at a time, so `survey`, `recheck` and `clean` return
promises. Each call has a time limit: 30 seconds (`HOOK_LIMIT_MS`), or 10
minutes for `delete` (`DELETE_LIMIT_MS`); a plugin may set its own per hook in
`limits` (a positive number of milliseconds; any other value is warned of and
the default used). Past the limit the core aborts `ctx.signal`, the call's own signal,
and counts the call as a throw: a timed-out `detect` leaves the plugin out, a
timed-out `object` refuses every candidate, and a timed-out `delete` fails
that step.

A limit stops a hook that waits: on a promise, a timer or a program. It cannot
stop synchronous work, such as a folder walk or a program run to its end: the
core times such a hook out when it answers past its limit, and drops the
answer. A `delete` that answers late is the exception: it has deleted by
then, so its answer counts, the other plugins' `deleted` run and what
requires it goes ahead. A hook that works for long should await between two pieces
of work and stop once `ctx.signal` has aborted, as `cargo` and `node` do
between checkouts.

`detect` answers `true`, `false`, or `{ active, note }`: `active` is whether
the plugin runs, and `note` is a sentence for a person, such as why a plugin
that still runs is degraded (Orca installed but not running: its worktrees
must still be refused, so it stays active). The core keeps each plugin's note,
whether it runs or not, in the survey's `notes` (plugin name to note, plain
JSON). `status`, `plan` and `clean` print each as a warning line naming the
plugin, so a degraded plugin shows on the commands that act too, and
`status --format json` and `clean --format json` carry them under `notes`. The
answer may also give `vars`, the variables the plugin's folders use and the
source of each, as a descriptor's plugin does; `inspect` returns them and
`workstation-cleaner plugins` shows them. A sweep does not read them, and `inspect`
drops `vars` that are not that shape with a warning and keeps the plugin. An
answer of any other shape leaves the plugin out with a warning.

`discover` can say what its answer cannot, such as a target that leads to
nothing or a search that stopped early: `ctx.warn?.(text)` adds a line to the
survey's `warnings`, after the plugin's name. It is set only in `discover`, and
only when the core calls it.

Every hook's `ctx` carries `targetsGiven`: true when a person named the
targets, in the config or on the command line, and false when the command line
fell back to the directory it runs in (and when a `RunCtx` leaves it unset). A
plan keeps it, so `clean --plan` tells the plugins the same; a plan without it
is refused: sweep again. In `detect`, `ctx.running` holds the names of the
plugins found active so far, in run order.

A `RunCtx` may name `home`, the home folder no root may be or hold (see the
roots rules); unset, it is the process's. The CLI sets it from `HOME`, the
same home it expands `~` with.

A plugin that reads or changes state outside the home folder, which a
throwaway `HOME` does not move (a running app, a daemon, a system-wide
install), sets `readsOutsideHome: true`, on the plugin and on its definition;
`orca`, `docker`, `ollama` and `toolchains` do. When the run's home is not the
account's own, such as a test's or a demo's temporary `HOME`, the core leaves
such a plugin out, unless the `RunCtx`'s `outsideHome` names it. None of its
hooks run, `detect` included, but one: `objectOffline`, asked in place of
`object`, which makes the objections the plugin can make without reading
outside the home folder, so a candidate of another plugin it would refuse is
still refused. `orca` refuses there every `git` worktree under Orca's
workspaces folder, as when Orca cannot be asked; the other three object only
to their own candidates, which are not proposed while they do not run, so they
have none. The survey lists such plugins in `guarded`, and its note says why
(`outsideHomeNote`): `skipped: HOME is not your real home, and this plugin
reads state outside it`, or `skipped: your real home could not be found, …`,
followed by `; it still refuses what it can tell without reading outside it`
for one with `objectOffline`. A `recheck` or `clean` of a plan made where such
a plugin ran, in a home where it does not, cannot check again or `prepare`
what the plugin objected to: each candidate it objected to in the plan, at any
level (an Orca worktree's `orca-managed` note too), is `blocked`, and each it
owns is `gone`, both saying the plugin was skipped. The account's home is the one its
password entry gives (`os.userInfo().homedir`; on Windows the profile folder),
which neither `HOME` nor `USERPROFILE` changes, and the two are compared by
real path, so `/var` and `/private/var` on macOS are one. When the password
entry cannot be read, the home counts as another one. A `RunCtx` may give
`accountHome` instead, for a test that must not depend on the home it runs in;
`null` is an account home that is not known. This holds for `survey`,
`inspect`, `recheck` and `clean` alike, so a program calling the library gets
it too.

A candidate's `requires` lists the candidates that must go first. If one is
refused, dropped or fails, the candidate is too; requirements are deleted
before their dependents (a branch after the worktree that holds it). The core
adds one itself: a path candidate requires every path candidate inside it, by
real path, since deleting it would delete them. So `cargo`'s `target/` goes
before the git worktree that holds it, and a `target/` that does not run
(refused, spared, held, or carrying a protest not allowed) keeps the worktree
too. The worktree is then `blocked`, and its reason names each candidate
inside it that does not run and what would let it run. Its wording, and where
it shows, are under [nesting](https://github.com/osdlc/osdlc/blob/main/packages/ts/workstation-cleaner/docs/guide/how-it-works.md#nesting) in
how-it-works.

`inspect` asks the plugins where they stand without proposing anything: it
calls `detect`, `scope` and `roots` as `survey` does, and nothing else, as
`workstation-cleaner plugins` does. Each `PluginState` says whether its plugin is
detected, why not (what `detect` threw, or why its answer was left out), the
note and the variables (`vars`) `detect` gave, and its roots, less those the
core refuses. When a detected plugin's `roots` threw, timed out or had every
root refused, `rootsFailed` says so, since its candidates outside the targets
are then refused. A failed `scope` or `roots` is a warning. A plugin its `skip`
option picks is listed as `skipped` and none of its hooks run, as
`workstation-cleaner plugins` lists a plugin the config disables. With the
[library quick start](#library)'s `cache` and `ctx`:

```ts
import { inspect } from '@osdlc/workstation-cleaner'

const seen = await inspect([cache], ctx) // detect, scope, roots; seen.ctx has the scoped targets
for (const p of seen.plugins) console.log(p.name, p.detected ? p.roots : (p.reason ?? 'not detected'))
```

`recheck(plan, plugins, ctx, known)` and `clean`'s `known` option name every
plugin the install has, left-out ones too; they default to the names in
`plugins`. A plan candidate whose owner `known` lacks throws `StalePlan` and
nothing runs: sweep again. A known plugin left out of `plugins` has its
candidates dropped as `gone`, so a caller that passes only some plugins passes
`known` as well:

```ts
clean(saved, [git], ctx, { known: ['git', 'cargo'] }) // cargo's candidates are `gone`
```

`clean`'s `onProgress` option is called with each step as it happens (a
`CleanEvent`): the re-check's survey events, then `checked` with how many run
and how many were dropped, then each candidate's `step`, `running` and then
its result. `recheck` takes the survey's options as a fifth argument. Its
`signal` option stops the run between candidates once aborted: the one
deleting finishes, and each after it is `skipped` ("the run stopped:
interrupted"), so the receipt ends `failed`.

A receipt's `status` is `failed` when any row's step failed or was skipped.
Its `outcome` says how much was done: `done`, `partly-done`, `nothing-deleted`
or `stopped`. Rows the re-check left out (`dropped`) count only in `outcome`,
so `status: complete` can come with `outcome: partly-done`.

What a plan runs uses repo-cleaner's words, with their meaning:

- **The default:** every candidate nothing refuses or protests and no owner
  holds for review (`held: true`).
- **`select`:** exactly these candidate ids instead of the default.
- **`pick`:** these as well; a candidate held for review runs only when picked
  or selected. One the plan did not hold and its owner holds at the re-check is
  dropped as `changed`, picked or not; one held in the plan and held no longer
  still runs.
- **`spare`:** leave these alone: an id, a path (a ref candidate's `ref`,
  the folder it is `at`, or `<at>:<ref>`, as in `~/dev/app:release-1.2`), a name (every candidate of that name, as a branch
  and the worktree that has it checked out), or a glob over ids, paths and
  names. A spared candidate that would have run is
  dropped as `spared`.

Each candidate that runs is still judged by the rules above.

### What deleting costs

A candidate may say what deleting it costs, in `costDescription`: `none`
(nothing you would miss, because the data is unused, as a prune removes, or
belongs to something already gone), `re-download` (it can be fetched again),
`rebuild` (it can be built again) or `lost` (it is gone for good). `none` is
not a promise the data could come back: VS Code's state for a deleted folder
cannot, but nothing needs it. In a descriptor, `none` is only for a prune
(`removes: unused`). Of the cost labels, only `lost` holds a candidate: the
core holds it for review and gives it a `discard-user-data`
protest (by `workstation-cleaner`), so it runs only when it is picked and
`--allow discard-user-data` is given. When the candidate's own plugin already
protests that loss by name, its protest says so (`coversLoss: true` on the
objection) and the core adds none: the named protest alone is allowed, as
with git's `abandon-unmerged`. A candidate with any other value is
dropped with a warning. `status` shows the cost in a column of its own, `-`
when a candidate does not say. Which candidates say what is in each plugin's
section: `git`'s work no remote holds is `lost`, `cargo`'s folders are
`rebuild`, `node`'s are `re-download`, and `vscode`'s storage for a folder that
is gone, with no chat history, is `none`, as is the `uv` cache, which is
pruned.

### Paths, refs and containment

A candidate is a **path** (`path`), a folder its owner deletes, or a **ref**
(`ref`, with an optional `at`, the directory it belongs to), a thing with no
folder of its own that its owner deletes by name, such as a branch or a record
another program keeps. Ids stay `<kind>:<path>`, or `<kind>:<ref>`.

Every path candidate, whatever its plugin, must sit strictly below one of its
owner's roots or a target, or be or sit inside a linked worktree of a
repository a target is in, or of a repository whose main checkout is or sits
inside a target (git's `--git-common-dir`, on real paths). So with
`targets: ["~/dev"]`, a worktree of `~/dev/app` kept in `~/worktrees/app-fix`
is inside, while a worktree of a repository outside `~/dev`, and any other
folder outside it, is not. The worktree must be one its repository lists, so a
copied `.git` file or a worktree moved from where it was added does not count,
nor does one whose folder has since become a link: nothing at or below it, or
where the link points, is inside. A worktree whose folder is gone, or left
without its `.git`, has no checkout to find its repository from, so `git`
declares it as a root `{ path, self: true }` of its own, and its record can
still be pruned.
A repository's main checkout counts only as far as a target covers it. A
plugin that cleans outside any checkout (a
cache directory, a toolchain folder) declares `roots(ctx)`: the directories it
cleans, fixed or taken from its own settings. Without `roots`, a plugin is held
to the targets alone. Containment is proven on real paths with
`@osdlc/path-guard`, so a `..` or a symlink that leaves is not inside, and a
plain root or a target itself is never a candidate. A store that is removed
whole, such as `~/.npm`, is declared `{ path, self: true }` among the roots:
that folder may then be a candidate itself, as well as anything inside it.

The core refuses a root, plain or self, that is not an absolute path or has a
`..` in it, is the filesystem root (`/`), is or holds the home folder, is a
personal folder (`PERSONAL_FOLDERS`: `~/Documents`, `~/Desktop`,
`~/Downloads`, `~/Pictures`, `~/Music`, `~/Movies`, `~/Library`, `~/.ssh`,
`~/.config`), is or holds a target or a linked worktree, is a checkout
(holds `.git`), or is a file or cannot be looked into, and a self root that is a
symlink. It leaves such a root out
with a warning (`<plugin>: roots: left out the root <path>: <why>`), so its
candidates are refused `outside-roots`. The same check runs again right before
`delete`, against the linked worktrees git lists then, and in `kit.remove`, so a
self root that has become a checkout or a symlink since the survey, or a root
that now holds a new linked worktree, is not removed.

A `scope` answer is a target, so it bounds what any plugin may propose. The
core leaves out one that is not an absolute path or has a `..` in it, is the
filesystem root, is or holds the home folder, or is a personal folder, with a
warning (`<plugin>: scope: left out <path>: <why>`). Unlike a root it may be a
checkout, since `scope` adds repositories.

Real paths are read with `realpathSync.native`, which spells a path as the
filesystem does: where it ignores case, as macOS's does, `~/documents` is
`~/Documents`, and compares so. A candidate that is itself a link
is judged by its target, so a link pointing out is refused. A plugin's `delete`
must act on the candidate's path alone. The core refuses one that is not
(`outside-roots`, by `workstation-cleaner`) and checks again right before `delete`,
failing that step if the path moved out since the re-check. The short gap
between that last check and the delete is out of scope: only a program running
as you could swap the path in it, and such a program can delete your files itself.
`containedIn(roots, path)` is exported for plugin code that wants the same
check.

A ref gets no folder checks, and the core never removes a folder for one.
`ignore` applies to a path, and to a ref's `at`.

Coding agents keep worktrees of their own in fixed folders, track what they made
there, and clean it up themselves. The core refuses (`agent-worktree`, exported
as `AGENT_WORKTREE`, by `workstation-cleaner`) every candidate, whatever its plugin,
that is in or holds one of these folders, and a ref whose `at` is in one, by
the path's own spelling and its real path, through links above a folder that
is gone. So a `git` worktree an agent made there is never removed, nor a
`node_modules` inside it. The folders are the built-in ones
(`DEFAULT_AGENT_FOLDERS`) and the config's [`agentFolders`](#files-and-config),
which add to them (`RunCtx.agentFolders`, absolute paths, for code that calls
`survey`):

| Folder | Agent | Source |
| --- | --- | --- |
| `~/.cursor/worktrees` | Cursor's parallel agents and its `cursor-agent` CLI | Fixed, with no setting: [Cursor forum, staff answer](https://forum.cursor.com/t/configure-worktree-location/149222) |
| `~/.codex/worktrees` | The Codex app | `$CODEX_HOME/worktrees` ([Codex docs](https://learn.chatgpt.com/docs/environments/git-worktrees)), and `CODEX_HOME` is `~/.codex` when unset (`codex-rs/utils/home-dir`) |

`~` is the run's home (`RunCtx.home`, else the process's). A Codex app with
another worktree root, or a moved `CODEX_HOME`, needs its folder in
`agentFolders`. Claude Code keeps its worktrees in each repository, in
`.claude/worktrees/` at its root, so no folder under home covers them; list a
repository's `.claude/worktrees` in `agentFolders` to protect it. The same
check runs again right before `prepare` in `clean`, so a candidate that a link
has put in an agent folder since the survey fails that step.

### The plugin kit

`create` gets `kit`, the safety helpers the shipped plugins use, bound to the
plugin's name, so a plugin measures, removes and runs things the same way
(`pluginKit(name, options)` builds one, for tests; both entries export it). Each run, once the
plugin's `roots` hook has answered, the core binds the kit it was created with
to those roots, the run's targets and their linked worktrees (as above), so `kit.remove`
needs no more than the path. The plugin `create` returns through
`definePlugin` is tied to its kit, and `cargoPlugin` or `nodePlugin` called
without it to the kit it builds; a kit no run has bound removes nothing.

| Helper | What it does |
| --- | --- |
| `kit.idle(path, { skip })` | How long the folder sat unchanged: the newest modification time under it and the hours since, fractions included, links not followed, within a time budget (`MEASURE_BUDGET_MS`, 10 seconds). Several folders, as a list, are one answer within one budget. A path that is a file is aged by itself. Out of time, it is `{ unmeasured: true }`. |
| `kit.overBudget()` | A check that turns true once the same budget has passed since the call, by the kit's clock: for a plugin that measures several things as one. |
| `kit.now()` | The time now, by the clock `kit.idle` reads (`KitOptions.now`). |
| `kit.size(path)` | Bytes on disk, by repo-cleaner's `sizeOf` (`du`) within the same budget; `null` when unread. |
| `kit.running(name \| { name } \| { in }, ctx)` | The processes of a program, by name, or the busy processes working in a folder (an idle shell is not busy), as `names` (`<command> (pid <n>)`, for a sentence) and `processes` (`{ pid, command }`, to match on); `unknown` when the process table cannot be read. A name matches a word of a process's command line (`ps -axo pid=,ppid=,args=`): a word whose last path segment is the name or has it as one of its dot-separated parts (`commandHasName`). So `pnpm` finds `node /opt/homebrew/bin/pnpm dev` and corepack's `.../pnpm.cjs`, and `GradleDaemon` or `gradle` finds `java ... org.gradle.launcher.daemon.bootstrap.GradleDaemon`. Case counts. workstation-cleaner's own process and the unbroken line of ancestors above it whose command lines name workstation-cleaner as a word (as `commandHasName` finds one, a version after an `@` left off) are left out, so the `npm exec` or `pnpm dlx` that started it does not count, but an editor, terminal or `tmux` it runs inside does. The table is read fresh once per hook call; one that could not be read stays `unknown` for the rest of it. |
| `kit.alive(pid, startedAt?)` | Whether a process is running, by the process probe's `alive`. With `startedAt` (such as epoch milliseconds recorded when it started), a pid reused by a process that started later is not it. `true` when it cannot be told. |
| `kit.onPath(program)` | Whether a program is on PATH. |
| `kit.candidate({ kind, path \| ref, ... })` | A candidate with its id (`<kind>:<path>` or `<kind>:<ref>`) and the plugin as owner. |
| `kit.run(argv, { signal, check })` | Runs a program through `@osdlc/command-seam`, with a time limit (`RUN_LIMIT_MS`, 30 seconds) and stopped when `ctx.signal` aborts; `ok` when it exited 0, a `CommandFailed` throw with `check`. |
| `kit.removeFolder(path, ctx?)` | `kit.remove`, answered as `delete` may answer: `{ text, outcome: 'removed', freed }` with the bytes measured just before (no `freed` when they could not be read), or `{ text, outcome: 'already-gone' }`. Return it from `delete`. |
| `kit.remove(path, ctx?)` | Removes a folder only if it is still inside the plugin's roots, is one of its self roots, or is inside a target or a linked worktree of one (as in [containment](#paths-refs-and-containment)) by its real path, as the core bound them this run; checks it is gone and returns the receipt sentence. Where something in it may not be removed, its read-only folders and files are made writable and the removal tried once more. It removes nothing in a survey's hooks before that survey binds it, in a ref candidate's `delete`, or once `clean` is over. With `ctx`, it removes nothing once `ctx.signal` has aborted, and given `delete`'s `ctx` it holds to that call's bounds even while another run binds the same plugin. |

`idleHoursSetting` is the `idleHours` setting: a plugin that declares it
inherits the config's top-level `idleHours` when its own entry sets none, and
`idleHoursOr(idle)` is the threshold it names, the default when unset. The core
tells `create` where each setting came from (`init.sources`: `config`, `shared`
or `default`), and a definition's `idleHoursOf(idleHours, source)` lists the
parts with a threshold of their own, for `config` to print. A plugin
that walks checkouts itself skips those `coveredBy(path, ctx.ignore ?? [])`
finds ignored; `present(path)` says whether something, a link included, is
there.

A candidate whose idle time ran out of the budget sets `unmeasured: true`. It
is not held; the core gives it an `unmeasured` protest (by `workstation-cleaner`), so
it runs only with `--allow unmeasured`. The flag stays out of `evidence`, so a
walk that finishes at the re-check does not read as `changed`.

A candidate whose delete takes whatever is there by then, as a prune does, sets
`capped: true`. The re-check drops one whose `bytes` are more than the plan
showed as `changed`; fewer are fine.

### What a delete came to

`delete` may return a plain string, the receipt sentence, or an object that
says more:

```ts
delete: (c) => ({ text: `removed ${c.path}`, outcome: 'removed', freed: 1_234_567 })
```

| Field | Meaning |
| --- | --- |
| `text` | The receipt sentence, as a string answer is. |
| `outcome` | `removed`: it deleted something. `already-gone`: there was nothing left to delete. `freed-nothing`: it ran, as a prune or a cache command does, and took no space back. Leave it out when you cannot tell. |
| `freed` | Bytes it freed, measured: a folder's size just before it went, or a cache's size before less its size after. |

The receipt keeps them on the step (`outcome`, `freed`), and the results every
view shows count on them: the headline's freed total, and the cards for
deleted, already gone and freed nothing. `kit.removeFolder` answers this way.
An unknown `outcome` or a `freed` that is not a count of bytes is dropped; a
string answer is still a whole answer. `DELETE_OUTCOMES` lists the outcomes.

A `deleted` hook that had nothing to do because it keeps no record of the
candidate returns `{ outcome: 'not-tracked', text? }`, as the `orca` plugin
does when Orca had already let the worktree go. The receipt records it beside
the plugin (`notified[].outcome`), and the results list it as a note, not an
error. A throw is still an error.

### Explaining states

Every held, refused, protested, skipped or failed state can carry an
explanation for a person: `{ title, means, why?, todo? }`, where `todo` is
what the reader can do, in order, each with its command-line `flag` when there
is one (`--allow <code>`, `--pick <id>`, `--plugin <name>`). The terminal keeps
its one-line reasons; the explanations ride in the plan and the receipt, and
`report` and `serve` show them: folded under each row, and once more in a
"What these mean" card at the end.

A plugin gives a `legend` on its definition: one entry per code it raises,
`{ title, means, todo? }`. The core fills an objection the plugin did not
explain from that legend, with the objection's reason as `why`, and adds
`--allow <code>` to a protest. A plugin explains a row itself where it knows
more: `explain` on an `Objection` it returns, `heldBecause` on a candidate it
holds, `explain` on a `Detection` beside its `note`, and a delete that throws
`new ExplainedError(message, explain)`. `fromLegend(legend, code, why, todo)`
builds one from the legend, and `legendEntry(legend, code, why, { fill })`
does the same with each `<name>` in a todo's flag filled in, through
`shellQuote`, so an id or a path cannot run as shell when pasted. Every id or
path put into a `flag` goes through `shellQuote`. The web view checks each
`--pick` and `--allow` step against the plan: an `--allow` covers every row
with that code, so a step that would run other rows gets a `--spare` for
each, or gives way to `clean -i`. The core
explains its own states (`CORE_LEGEND`): its objections, a `lost` row it
holds, each dropped row and each skipped or failed step. Every field is
optional; a plugin without them shows its reasons as before.

### Testing a plugin

`@osdlc/workstation-cleaner/testing` holds what a plugin's own tests need, and no test
runner:

| Export | What it is |
| --- | --- |
| `fakeContext(over)` | A hook's context: no targets, `targetsGiven: false`, nothing allowed, a signal never aborted. |
| `fakeRunner({ program: answers })` | Fake programs for the kit: spread it into `pluginKit`'s options. A program in the table is on PATH and answers as command-seam's `fakeRunner` does; `calls` records each run. |
| `tempHome()` | A new empty folder, by its real path, with `cleanup()`. |
| `fakeProcesses({ folder: processes })` | A process table for the kit: spread it into `pluginKit`'s options. `/` lists every process, by command line; any other folder, those working in it. |
| `ageTree(dir, hours)` | Sets the modification time of a folder and all in it to `hours` ago; links are not followed. |
| `contractSuite(plugin, ctx, { deleteLimitMs })` | Surveys the plugin twice and returns one line per broken rule. |

The suite checks that `limits` name hooks; that the survey warns of nothing
(every limit is a positive number, no hook throws or runs past its limit, `detect`'s answer and each root has a
shape the core takes, ids are unique, each candidate is the plugin's and has
one of a path and a ref; a `detect` note is not a problem); that every path
candidate is inside the plugin's roots or the targets, or is one of its self
roots; that ids and evidence are the same in both
surveys; that candidates and objections hold only what JSON keeps, so a plan
reads back; and that `delete` refuses a folder outside the roots and the
targets. For that last check it moves one of the plugin's own path candidates
into a folder of its own, outside the roots and the targets (it checks that),
leaves a symlink in its place and calls `delete`. `delete` must throw within
`deleteLimitMs` (`SUITE_DELETE_LIMIT_MS`, 30 seconds) and leave the moved
folder as it was; the suite then puts it back. A plugin with no path candidate
on disk gets a made-up one outside instead. Give it a fixture where the plugin
is detected and proposes something: a plugin that does not is a problem too.
Every shipped plugin passes it:

```ts
expect(await contractSuite(plugin, { cwd: root, targets: [root] })).toEqual([])
```

On a real machine, `workstation-cleaner plugins` says whether a plugin is detected and
where it may delete, and `workstation-cleaner status --plugin <name>` runs that plugin
alone and shows its candidates and objections. Neither deletes anything.

### Descriptors

A descriptor is a plugin written as a YAML (or JSON) file, `descriptor: 1`:
named folders in `paths`, one value for `all` or one per OS, and the
`candidates` under them. Where the command line finds descriptor files is under
[Command line](#command-line).

```yaml
# yaml-language-server: $schema=https://unpkg.com/@osdlc/workstation-cleaner/schemas/descriptor-1.json
descriptor: 1
detect:
  any: [{ onPath: uv }, { exists: cache }]
paths:
  cache: { all: ~/.cache/uv }
candidates:
  - path: cache
    costDescription: none
    command: [uv, cache, prune, --cache-dir, '{path}']
    removes: unused
inUse:
  processes: [uv]
```

```ts
import { DescriptorError, readDescriptor } from '@osdlc/workstation-cleaner'

try {
  const descriptor = readDescriptor('uv.yaml')
  console.log(Object.keys(descriptor.paths)) // [ 'cache' ]
} catch (err) {
  // One line per problem, such as `line 8: candidates.0.path: no folder named "models" in paths`.
  if (err instanceof DescriptorError) console.error(err.issues)
}
```

`parseDescriptor(text, source)` reads text instead of a file;
`descriptorIssues(value)` checks a parsed value and lists its problems without
lines. A folder must start with `~/`, be absolute, and name something below
the home folder or the root, not a home folder itself such as `/home/alice`. A
glob names entries inside its path, in every `{a,b}` alternative too, and a
project `marker` names a file in every alternative. A tool's
`command` must name the checked folder, as a `{path}` argument or in `env`, no
argument or `env` value may have a `..` segment (an option's value after `=` too, as in `--dir=..`), no
argument or `env` value may be an absolute path that is not built from `{path}`, an option's value after `=` too
(so `[rm, -rf, '{path}', /]`, `[tool, --cache-dir, /var/cache, '{path}']`, `--cache-dir=/`
and `env: { GOCACHE: / }` are refused; `'{path}/sub'` and `--cache-dir={path}/sub` are not).
The command runs from the home folder, so no argument or `env` value that is not built from `{path}`
may be `.` or `~`, or start with `./`, `.\`, `~/` or `~\`, an option's value after `=` too
(so `[rm, -rf, '{path}', .]`, `--dir=~/x` and `env: { GOCACHE: . }` are refused).
For the same reason, no argument or `env` value that is not built from `{path}` may have a `/` or `\` in it,
an option's value too, and a URL is refused the same way
(so `[rm, -rf, '{path}', Library/Caches]`, which would act on `~/Library/Caches`, `--dir=dev/x`
and `env: { GOPROXY: 'https://proxy.golang.org' }` are refused).
Plain words such as `cache`, `.cache` or `--all` are allowed.
These checks catch paths, not every folder name.
A single word such as `Documents` would still be read from the home folder, as `~/Documents`.
A descriptor's command is code you are trusting, like a plugin, so load only descriptors you trust.
`env` may not set `PATH`, `LD_*`, `DYLD_*`, `NODE_OPTIONS` or `BASH_ENV`.
`paths`, `vars` and `inUse.locks` may use a `${VAR}` that `vars` declares or
that is built in (`HOME` and the `XDG_*` folders); a `${` in any other string
(such as a candidate's `command`, `env` or `glob`, `inUse.processes`,
`detect`'s `onPath`, a `project` entry, or a variable's `command`, its `env`
or `key`) is refused.
`DescriptorSchema` is the zod schema, and `schemas/descriptor-1.json`, which
the package ships (`@osdlc/workstation-cleaner/schemas/descriptor-1.json`), is the
same schema as JSON Schema for editors.

`descriptorPlugin(name, descriptor)` turns a checked descriptor into a
`definePlugin` value built only on the kit, with an `idleHours` setting, and
`vars` (a folder per variable) when the descriptor declares variables:

```ts
const d = readDescriptor('pip.yaml')
const plugin = descriptorPlugin('pip', d)
```

- **detect:** its `detect` (`onPath`, `exists`), or any of its folders
  existing. A `system: true` descriptor (`skipReason`) and one whose
  `supersededBy` plugin runs answer `{ active: false, note }`. Otherwise it
  first resolves the variables its folders and locks use, once per survey; a
  folder whose variable has no value is left out, and the note says why. A
  lock whose variable has no value can't be checked, so it refuses every
  candidate (`in-use`).
- **roots:** each of its `paths` for this OS that `pathProblem` passes, as a
  self root. A path may not be a symlink (a trailing `/` is dropped first),
  be or hold home, a personal folder, a target or a checkout, sit outside
  home (unless a variable set in the config, or an `XDG_*` folder the
  environment sets that passes the folder checks, gives it), or hold or sit
  inside workstation-cleaner's own folders.
- **discover:** one candidate per folder, or per `glob` match inside it
  (`globMatches`; a match may be a file, and `{a,b}` takes either, as in a
  `marker`). Matches past `maxEntries` are
  combined into one candidate at the first of them, held while any of them
  changed within the threshold, and measured together in the time one folder
  gets. `project` entries find build folders beside a marker in the targets'
  checkouts, in one walk, and in a repository's primary checkout only inside
  the targets. A build folder that several `project` entries give is one
  candidate, by the longest of their `idleHours` and the highest of their
  costs. An entry's own `idleHours` gives way to the config's
  ([below](#command-line)). Any other folder that two entries give is refused
  (`duplicate-entry`). Home is the run's (`ctx.home`), else `HOME`. It has a
  10 minute limit, which can stop it between two folders.
- **object:** a running `inUse` process or lock refuses its candidates
  (`in-use`); a prune with no program on PATH, or one older than its
  `minVersion` or whose `--version` fails or prints no version, gets a
  `no-prune-tool` protest.
  A folder, glob match or build folder that is there but whose idle time
  cannot be read (a folder in it gives `EACCES`, say) is listed, not sized,
  and refused `folder-unreadable`, since it may hide recent changes. (Of the
  matches past `maxEntries`, one that cannot be read is left when the others
  are deleted.)
- **delete:** checks the candidate again, and that one the plan ran as idle
  is still idle and measured (a prune excepted). A held one a person picked is
  not checked for idle time, unless its entry holds it (`held: true`) or it is
  `lost`: those must be idle now. Then it runs the tool's command
  from the home folder, pointed at the folder, or removes it with
  `kit.remove`. A combined candidate removes each of its matches, none when
  one is no longer idle. One that cannot be removed does not stop the others,
  and the error says which went.

### Loading plugins from code

The command line builds its plugin list from these exports, and a program that
runs `survey` and `clean` itself can do the same. They are experimental (see
[Stability](#stability)), except the ones that read one descriptor:

| Export | What it does |
| --- | --- |
| `packageEntries(config.plugins)` | The `plugins` entries with a `package`, by name. Throws `PackageError` for one that is not an npm package name or is named as a built-in plugin. |
| `packageRoots(env)` | The `node_modules` folders a package is looked for in, in order. |
| `loadPackages(entries, roots)` | Imports each entry's package: `{ loaded, failed }`. A failure is a `PackageFailure`, not a throw. |
| `loadDescriptors({ shipped, user, flag }, reserved)` | The descriptors a run uses, each with its `source` and the file it `replaces`. Throws `DescriptorLoadError` for a name clash, `DescriptorError` for a bad file. |
| `loadPlugins(sources, opts, { loaded, entries })` | The built-ins, then the packages, then one `descriptorPlugin` per descriptor: `{ definitions, packages, descriptors }`. Throws `PackageError` for a package named as a built-in plugin, and as `loadDescriptors`. |
| `findPlugins(sources, opts, { loaded, entries })` | As `loadPlugins`, but a descriptor that can't be used is one of `problems`, not a throw. |
| `parseDescriptor(text, source)`, `readDescriptor(path)` | One descriptor, checked; `DescriptorError` lists each issue with its field and line. `descriptorIssues(value)` returns them instead. |
| `descriptorPlugin(name, descriptor, opts)` | The `PluginDefinition` for one descriptor. |
| `DescriptorSchema`, `descriptorJsonSchema()` | The format as a zod schema and as the JSON Schema in `schemas/descriptor-1.json`. |

```ts
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadPackages, loadPlugins, packageEntries, packageRoots } from '@osdlc/workstation-cleaner'

const entries = packageEntries(config.plugins)
const { loaded, failed } = await loadPackages(entries, packageRoots(process.env))
const user = join(homedir(), '.config', 'workstation-cleaner', 'descriptors')
const { definitions } = loadPlugins({ user }, {}, { loaded, entries })
```

`sources` names the shipped folder (`shipped`, default `SHIPPED_DESCRIPTORS`),
the user's (`user`, none when unset) and single files (`flag`). Each of
`descriptors` (`LoadedDescriptor`) says its `name`, `source`, `path`, the file
it `replaces`, and the checked `descriptor`. `findDescriptors(sources,
builtIns)` is `loadDescriptors` that collects each `DescriptorProblem` (`name`,
`path`, `error`) instead of throwing the first. A descriptor folder that can't
be read throws `DescriptorLoadError` from it, `loadDescriptors`, `findPlugins`
and `loadPlugins`.

A descriptor whose `supersededBy` plugin runs is told so by `ctx.running`,
which holds only the plugins before it in `survey`'s list: put a descriptor
after the plugin it names.

## The `git` plugin

`gitPlugin(options)` proposes repo-cleaner's worktrees, as paths, and branches,
as refs (`ref` the branch's name, `at` its repository). Its
blockers are `refuse` objections and its risks `protest`s, so
`--allow abandon-unmerged` and the others work as in repo-cleaner. A branch
freed by a worktree requires it. With `archive` (`clean --archive` on the
command line), unlanded work is pushed to the remote first: `prepare` pushes one
archive of everything the run deletes in a repository (`ctx.run`) before its
first candidate there, or before another plugin's candidate inside one of the
run's worktrees. Without `ctx.run`, it archives each candidate it was not given
before. The step that pushed it records the archive in `prepared`. A failed push
throws `FatalRun`, and a candidate with unlanded work in a repository with no
remote is refused (`no-remote`). Work that changed since the archive fails that
candidate, and stays: so does a worktree whose files another plugin's delete
inside it changed. Grant the named risks; the `discard-archived` cover is not
yet offered here. Its `delete` refuses a worktree whose folder has become a
symlink, since `git worktree remove` would follow it and empty the folder it
leads to. Its `discover` sweeps every
repository in one synchronous call, so it has a 10 minute limit, as its
`prepare` does, which pushes the archive.

A worktree or branch whose risks include `abandon-unmerged` or
`discard-changes` holds work no remote has (commits not landed, files not
committed, a submodule's unpushed work, the HEAD of a gone worktree that no
ref holds), so it is `costDescription: lost`. A local or remote branch is
`lost` only when no other local branch or remote-tracking branch holds its
tip: one pushed but not merged, or merged into a branch other than the base,
loses no commit by itself, so it says no cost, though it still carries
`abandon-unmerged`. Deleting the branch that holds it in the same run loses
the commits all the same, which the label does not say. Remote-tracking
branches are as of the last fetch, so `--fetch` makes that check current. The risk's own protest names the loss (`coversLoss`), so the
core adds no `discard-user-data` protest: picking such a row takes
`--allow abandon-unmerged` (or `discard-changes`) and nothing more.

A held git row's `heldBecause` says why it is held. A branch or worktree
whose commits match commits on the default branch by patch, squashed or one
by one, but whose content `git merge-tree` did not confirm, says that
(`held:squashed-unconfirmed`, `held:rebased-unconfirmed`) in place of the
general `held:work`, with a `git diff` to check it by. It is still `lost`,
held and protested `abandon-unmerged`, as before: only the explanation
differs. One that also has files not committed or a submodule's commits
says `held:work`.

No cost on a git row means only that no risk the sweep checks applies: no
commit outside a ref, and no modified, staged or untracked file. It does not
cover what `git worktree remove` deletes without looking: ignored files, such
as build output, `node_modules`, a local `.env` or the benchmark baselines
under `target/`. (Stashes are the repository's, and stay.) A merged branch, a clean worktree
whose work landed or is on a remote branch, the prune of a gone worktree whose
HEAD a ref holds, a row with only `confirm-open-pr` and a blocked row say no
cost. With `archive` the rows are still `lost`, as the `discard-archived`
cover is not offered.

`BUILT_IN_PLUGINS` holds git as `gitDefinitionWith()`, sweeping worktrees and
local branches. A program that wants other kinds, as `--worktrees` and
`--branches` give the command line, or `archive`, as `clean --archive` does,
puts `gitDefinitionWith({ sweep: { only: ['worktree'] } })` in its place.

## The `cargo` and `node` plugins

Build caches fill agent machines, so two plugins list them. Both are built
on the plugin kit alone and propose `artifact:<absolute path>` candidates with
their size on disk. Settings: `plugins.<name>.idleHours` (default 24).

- `cargo`: `costDescription: rebuild`, since cargo builds it again; anything else kept under `target/`, such as criterion's benchmark baselines, does not come back with a build. The `target/` at the top of a checkout,
  and beside each `Cargo.toml` in it such as `packages/rust/target`, with a
  `CACHEDIR.TAG` and whose last build is at least `idleHours` ago: the newest of cargo's fingerprints,
  in `target/*/.fingerprint/` and since 1.100 in `target/*/build/*/*/fingerprint/`, and of the results
  directly in `target/*/` and in its `examples/`. One with no
  `CACHEDIR.TAG` is judged [by what else is in it](#a-target-cargo-did-not-mark). Where incremental
  builds are off (`CARGO_INCREMENTAL`, else `CARGO_BUILD_INCREMENTAL`, else `cargo config
  get build.incremental`, which only nightly cargo answers), `target/*/incremental` is its own candidate,
  held for review while it is not idle.
- `node`: `costDescription: re-download`, since an install fetches it again. `node_modules` of a linked worktree where nothing outside
  `node_modules`, `.git` and `target` changed for `idleHours`. A primary
  checkout is never proposed. A `.pnpm` tree frees less than it measures. Only the `node_modules` at the
  top of the worktree goes: the package store, workspace packages and other worktrees it links to stay. A
  workspace package's own `node_modules` stays too, with links that may be broken until the next install. A
  link into the deleted folder from somewhere else is not noticed, and breaks the same way.

### Folders of checkouts

A target may be a checkout, a folder in one, or a folder of checkouts, so one
entry in the [config](#files-and-config) covers every repository below it:

```json
{ "targets": ["~/dev/repos"] }
```

`cargo`, `node` and a descriptor's `project` entries share one search a run:

- A folder that is in no repository is searched three levels down, so
  `<owner>/<repo>` is found, as deep as `git` looks. Folders whose name starts
  with a dot, `node_modules` and links are not entered.
- Each repository found gives every worktree git lists for it, wherever it is.
- Each checkout is then read for the folders that hold a `Cargo.toml` and for
  other checkouts nested in it, such as a clone inside a clone, which are swept
  as their own. It does not enter `node_modules`, `.git`, `target`, a folder
  whose name starts with a dot, or a link. In a repository's primary checkout
  it reads only what is inside the target.
- Folders in `ignore` are not entered.

What the search could not cover is a warning, so nothing to sweep is never the
only answer: a target that is not a folder or leads to no checkout, folders
below the depth limit (named, so you can make one a target or ignore it), a
folder that cannot be read, a search that ran out of its 10 seconds for one
checkout, and a repository whose worktrees git could not list within 10
seconds. That repository's own checkout still counts, as a primary one, which
`node` leaves alone; `cargo` refuses a `target/` git cannot be asked about, and
neither deletes in a checkout git does not answer for. With no targets
given, a current folder that holds no checkout is not warned of.

The rules for a row do not depend on how its checkout was found. A target such
as `~/dev` therefore gives `node` every idle linked worktree under it;
`plugins.node.enabled: false` leaves them out, and `ignore` and `agentFolders`
keep a folder.

### A `target/` cargo did not mark

Cargo writes `CACHEDIR.TAG` only in a `target/` it makes itself. A folder that
was there before the first build never gets one, and may hold what someone else
put there. So one without it needs a `Cargo.toml` beside it and more proof:

| What is found | What happens |
| --- | --- |
| Neither `.rustc_info.json` nor a profile with cargo's fingerprints | Not listed: it is only a folder of that name. |
| Both, nothing else in it, and git ignores all of it | A candidate, like a marked one. |
| Only one of the two, or something else in it, or git does not ignore all of it | Held for review; the row says which. A build may not bring all of it back, so its cost is `lost`: it runs only when picked and allowed with `--allow discard-user-data`. |

"Something else" is anything at its top, or beside the profiles of a platform
such as `target/x86_64-unknown-linux-gnu/`, that is not a file cargo puts there,
a profile with fingerprints and cargo's `.cargo-lock`, or a folder that holds only
cargo's locks and empty folders. A platform's folder needs the `CACHEDIR.TAG` cargo puts in it. A name proves nothing:
`doc/`, `package/` and `tmp/` with a file in them hold the row, since cargo and
a person both use those names. What sits inside a profile is not looked at.

Its idle time is that of everything in it, not of its fingerprints alone, and
its `incremental/` folders are not listed on their own.

### What both check

A folder with a file git tracks in it, such as a test fixture's `target/` or a
committed `node_modules`, is refused `tracked-files`, since changes to that file may
not be committed. One git cannot be asked about is refused `git-unknown`.

A folder whose idle time cannot be measured in the kit's budget is proposed
`unmeasured` and not sized. Its evidence leaves out the newest modification
time and the size, so the re-check judges idleness again instead: one no
longer idle is `gone`. Since `discover` walks every checkout, both plugins
give it a 10 minute limit instead of the default 30 seconds, and let that limit
fire between two checkouts.

Any busy process working in the checkout, not only `cargo` or `rustc` (an idle
shell is not busy), or a process table that cannot be read, is a `refuse`. So is an artifact whose
idle time cannot be read (a folder in the worktree, or among cargo's fingerprints,
gives `EACCES`, say): `folder-unreadable`, not sized. A path that leads outside
its checkout (checked with `@osdlc/path-guard`) is a `refuse` and is never
measured; it says no cost, since what it leads to is not known. `delete` reads the candidate's checkout and project again over a fresh process
table, then removes the directory with `kit.remove`; a directory that is already
gone (its worktree went first) is not a failure.

## The `vscode` plugin

VS Code keeps state for every folder it opened in `workspaceStorage/<hash>/`
and never removes it when the folder goes. Its root is
`~/Library/Application Support/Code/User/workspaceStorage` on macOS and
`~/.config/Code/User/workspaceStorage` on Linux (`$XDG_CONFIG_HOME/Code/...`
when `XDG_CONFIG_HOME` is set), or `$VSCODE_APPDATA/Code/...` on either when
that is set, as VS Code itself finds it; the plugin is detected when that
folder exists (and is not when it is not an absolute path, as with an empty
`HOME`), and has no settings.

| Phase | What it does |
| --- | --- |
| discover | Reads each folder's `workspace.json`. One whose `folder` or `workspace` (a `.code-workspace` file) is a `file:` URI naming nothing on disk is `workspace-storage:<path>`, with its size and `costDescription: none`: it cannot be fetched again, but it is state for a folder that is gone. One that holds chat or agent history is `costDescription: lost` instead, so it is held and runs only when picked with `--allow discard-user-data`: history is a `chatSessions/` chat (VS Code's chats, a `.json` file or a `.jsonl` log) with at least one request, a `chatEditingSessions/<session>/` whose `contents/` has something in it (the file contents an agent's edits changed), anything in the Copilot extension's `GitHub.copilot-chat/transcripts` or `GitHub.copilot-chat/memory-tool/memories`, or a `state.vscdb` with an `interactive.sessions` row holding a chat with at least one request, where VS Code kept chats before `chatSessions/` (one whose bytes name the key is read with `node:sqlite`, and counts unless it can tell that no such row does; then `evidence.history` says why, as `state.vscdb (<reason>)`). An empty chat file, a chat with no requests, an editing session with an empty or missing `contents/`, and other files in `chatSessions/` do not count; a chat file it cannot parse, and a folder it cannot read, do. The `why` and `evidence.history` name the folders found. A remote URI, a folder with no `workspace.json` (an empty window's), a link, and a path on a volume that is not mounted are left alone. A `workspace.json` of any other shape is never guessed at: the folder is proposed held and refused `vscode-unknown-workspace`, naming what was found, so it shows under `--all-rows`. |
| object | While VS Code runs, or the process table cannot be read, refuses (`vscode-in-use`) a `git` worktree a VS Code process works in (by its working directory, such as a `Code Helper (Plugin)` process an extension started there), one the window state (`User/globalStorage/storage.json`, `windowsState`) names as open, and one a storage folder written since VS Code started names. Both name a worktree by a folder in it or a folder it is in (a window on `/repo` names `/repo/.worktrees/feat`), or by an open `.code-workspace` file's root in it or above it. The window state can miss a window opened since VS Code started; its storage does not. When VS Code's start cannot be read (`ps -o lstart=`), every worktree that storage names is refused; one that none names is not. Its own candidate is refused the same way: when a window still names the gone folder, or the candidate was written since VS Code started (or at any time, when that is not known). A window state, or an open workspace file it names, that cannot be read refuses every worktree and storage candidate not refused already (`vscode-state-unreadable`); a `workspace.json` or workspace file of storage written since that cannot be read refuses every such worktree. A worktree that is not refused and whose processes could not be listed carries a `note` (`vscode-unchecked`). |
| prepare | Checks each `git` worktree and each of its own candidates again as `object` did, right before it is deleted, and fails it when VS Code may now have it open or works in it. Each check reads the process table afresh. |
| delete | Reads the folder's `workspace.json` again, checks it is a folder directly in `workspaceStorage`, its workspace is still gone, and it holds no chat or agent history unless it was planned as `lost`, then removes it with `kit.remove`. |

## The `cursor` plugin

Cursor is a fork of VS Code and keeps the same `workspaceStorage`. The `cursor`
plugin is the `vscode` plugin's code over Cursor's folders,
`~/Library/Application Support/Cursor/User/workspaceStorage` on macOS and
`~/.config/Cursor/User/workspaceStorage` on Linux (moved by `XDG_CONFIG_HOME`
and `VSCODE_APPDATA` as VS Code's is), and over Cursor's processes
(`Cursor`, `Cursor Helper (…)`, `cursor`). It finds, refuses and deletes what
the `vscode` plugin does. Three differences. Cursor keeps its chat history in that
storage, so every dead workspace's folder is `costDescription: lost`, not only
one with the history folders the `vscode` plugin looks for. It is held,
protested `discard-user-data`, and runs only with
`--pick <id> --allow discard-user-data`. Cursor's agents make and track
their own worktrees under `~/.cursor/worktrees`, one of the core's
[agent folders](#paths-refs-and-containment), so every candidate there is
refused (`agent-worktree`) whether or not Cursor runs, and whether or not this
plugin is detected; the plugin, like the `vscode` one, looks no further at a
`git` worktree in any agent folder. And the `cursor-agent` CLI runs as `node`, so
the process table does not show which process is Cursor's agent: the plugin
refuses (`cursor-in-use`) any `git` worktree that any process other than an idle
shell works in, whether or not Cursor runs. The plugin is detected when its
storage or `~/.cursor/worktrees` exists; on a host with only the CLI, that is once
it has made a worktree there. On Windows, which has no `lsof`, it checks no `git`
worktree itself; the core still refuses those in an agent folder. Its
codes are the `vscode` plugin's under its own name: `cursor-in-use`,
`cursor-unknown-workspace`, `cursor-state-unreadable` and `cursor-unchecked`.

```ts
import { CURSOR_PLUGIN, cursorPlugin, cursorUserDir, survey } from '@osdlc/workstation-cleaner'

// Cursor's `User` folder here: undefined on a platform the plugin does not know.
const userDir = cursorUserDir(process.env, process.platform)
const s = await survey([cursorPlugin({ userDir })], { cwd: process.cwd(), targets: [], allow: [] })
const ofCursor = s.candidates.filter((c) => c.owner === CURSOR_PLUGIN)
```

## The `orca` plugin

Orca keeps its own record of some worktrees and holds terminals and agents open
in them. Removing one with plain git leaves the record and the terminals behind,
so this plugin works beside `git`, which still removes the directory.

Detected when the `orca` CLI is on `PATH` (or at
`/Applications/Orca.app/Contents/Resources/bin/orca`). Orca missing is silent.
When it is installed but not running, or `orca status` fails, prints no JSON or
takes over 20 seconds, Orca cannot be asked, and there is no fallback to git:
every `git` worktree whose real path is under `/orca/workspaces/` is refused
with `orca-unreachable`, and the other worktrees are left to `git`. Orca then
adds no repositories and proposes no records, and `detect` gives the reason as
its note. It never fails the run. Every call goes through
`@osdlc/command-seam` with `--json`.

Orca's records and repositories are the running app's, not the home folder's,
so a run whose `HOME` is not your real home would still list your real
worktrees. There the plugin does not run, and `orca status` is not asked,
unless you name it with `--plugin orca` or set `plugins.orca.outsideHome: true`
in the config (see [Which plugins run here](#which-plugins-run-here)). It still
refuses, with `orca-unreachable`, every `git` worktree whose real path is under
`/orca/workspaces/`, as when Orca cannot be asked; and a plan made where it ran
keeps every worktree it objected to (`orca-managed` included), since its
`prepare` and `deleted` cannot run.

| Phase | What it does |
| --- | --- |
| scope | Adds each repository `orca repo list` names (`plugins.orca.repos: false` turns this off). |
| discover | A record in `orca worktree ps` whose directory is gone is `orca-record:<path>`, a ref to Orca's record (`at` is the gone directory), held for a pick. |
| object | On a `git` worktree that Orca manages: a `note` with its Orca id; a `refuse` `orca-agent-active` when an agent is at work (any state not `idle` or `done`); a `refuse` `orca-terminal-unverifiable`; a `protest` `close-terminals` when terminals are open. If Orca is running but its worktrees cannot be read, every `git` worktree is refused with `orca-unreachable`; while it cannot be asked at all (above), only those under `/orca/workspaces/` are. |
| prepare | Sees again that no agent is at work, then `orca terminal close --worktree id:<id> --all`. |
| deleted | After `git` removed the directory, `orca worktree rm --worktree id:<id> --force` so Orca forgets the record. It is never asked while the directory exists, since it would delete it. The branch is kept. |

```sh
workstation-cleaner clean --pick worktree:/path/to/wt --allow close-terminals
```

## The `docker` plugin

Docker's volumes, images and build cache live in its own data folder, which
only Docker knows how to read, so every candidate is a ref and Docker deletes
it itself. The data folder is never touched.

Detected when `docker` is on `PATH` and `docker info` answers. Docker missing is
silent; installed but not running adds a note with Docker's reason, and the
plugin stays out of the run. Docker's daemon is the machine's, not the home
folder's, so when `HOME` is not your real home the plugin does not run and
Docker is not asked, unless you name it with `--plugin docker` or set
`plugins.docker.outsideHome: true` in the config (see [Which plugins run
here](#which-plugins-run-here)).

| Candidate | Found by | Deleted by | Cost |
| --- | --- | --- | --- |
| `docker-volume:<name>` | `docker volume ls --filter dangling=true`: no container, running or stopped, uses it. Not one named in `plugins.docker.keepVolumes`. | `docker volume rm` | `lost`: held, and runs only when picked with `--allow discard-user-data` |
| `docker-image:<id>` | `docker image ls --filter dangling=true`: no tag. One a container (running or stopped) was made from is left out. | `docker image rm`, unless `docker image inspect` finds a tag on it now | `re-download` |
| `docker-build-cache:reclaimable` | The `Reclaimable:` total of `docker builder du`, when it is more than 0. | `docker builder prune --all --force` | `rebuild`: only a build makes it again |

Docker refuses to remove a volume or image a container took up after the
plan, so that candidate fails instead of being deleted. A volume removed and
made again under its name since the plan has another creation time, so the
re-check drops it as `changed`, and the delete looks once more before it removes
anything. Docker gives that time to the second, so a volume made in the ten
minutes before the daemon's clock (`docker info`) is not proposed, and neither
is one Docker gives no creation time for. The build
cache is `capped`: it is pruned only while its `Reclaimable:` total, read again
right before the prune, is no more than was shown. An image's size counts only
the layers no other image shares, from `docker system df -v`, and is left out
when Docker does not say. A volume or image already removed by someone else is
`already gone`, not a failure.

When one of the three listings fails, the other two are still proposed, with a
`not-listed` note on the first candidate saying what failed; with nothing to
propose, it is a warning.

```sh
workstation-cleaner clean --pick docker-volume:pgdata --allow discard-user-data
```

## The `ollama` plugin

Models that nobody has pulled or changed for `plugins.ollama.idleHours` (default
24, or the config's top-level `idleHours`). Detected when `ollama` is on `PATH`
and its server answers. Each hook first asks the server over HTTP
(`$OLLAMA_HOST/api/version`), because the `ollama` CLI starts the app on macOS
and Windows when the server is down. If the server does not answer, or
`OLLAMA_HOST` names another machine, uses a scheme other than `http` or
`https`, or cannot be read, `detect` leaves the plugin out and says why in its
note. This machine is a loopback or unspecified
address (IPv4-mapped too), its host name, or an address of one of its network
interfaces. The ping goes straight to the server: it does not read
`HTTP_PROXY`, `HTTPS_PROXY` or `NO_PROXY`, which ollama's own client honours.
The server's models are the machine's, not the home folder's, so when `HOME`
is not your real home the plugin does not run and the server is not asked,
unless you name it with `--plugin ollama` or set
`plugins.ollama.outsideHome: true` in the config (see [Which plugins run here](#which-plugins-run-here)).

| Phase | What it does |
| --- | --- |
| discover | Each model in `ollama list` is `ollama-model:<name>`, a ref with `costDescription: re-download` and the most its SIZE text can mean (ollama cuts 10 and more to a whole number and rounds less to a tenth unless it is whole, so `19 GB` is up to 20 GB, `3.9 GB` up to 3.95 GB, and `4 GB` is exact). Tags that share an ID share their files, so removing one alone frees nothing: each names the size and the other tags in its reason, the first carries the size when none of them is held, and the rest carry 0 bytes. Models with different IDs may share layers, which `ollama list` does not show, so a size is the most that removing one frees. Its age is the least time the MODIFIED text can mean (`4 days ago` is at least 95.5 hours); a model younger than the threshold, or with an age or size it cannot read, is held for a pick. Cloud models (SIZE `-`), with nothing on disk, are left out. Evidence is the name and the ID. |
| object | A model `ollama ps` shows loaded, by name or ID, is refused `ollama-in-use`. Every other model gets an `ollama-use-unknown` protest. If the server cannot be reached then, every model is refused `ollama-unreachable`; if `ollama ps` fails, or has not answered in 20 s, every model is refused `ollama-ps-failed`. |
| delete | Reads `ollama list` and then `ollama ps` again, the loaded check last because `ollama rm` unloads a loaded model: a model now loaded or with another ID is not removed, one already gone is not a failure. Then `ollama rm <name>`, and checks the list no longer shows it; a list that fails after a successful `rm` is noted in the receipt, not a failure. The receipt says the most it freed, or which tags keep its files. |

ollama records when a model was pulled, not when it was last run, so a model
you run every day can look old. That is why every model carries the
`ollama-use-unknown` protest: nothing is removed until you pass
`--allow ollama-use-unknown`.

```sh
workstation-cleaner clean --allow ollama-use-unknown
```

## The `agent-history` plugin

Claude Code keeps each project's sessions in `~/.claude/projects/<name>/`
(`CLAUDE_CONFIG_DIR/projects` when that is set, a relative one under the folder
the command runs in; `~` is the run's home folder). When a worktree is removed, its history stays. This
plugin proposes the history of a project whose folder no longer exists, as
`claude-history:<folder>`, with its size.

`<name>` is the project's path with every character but a letter or a digit
turned into `-` (past 200 characters, its first 200 and a hash), which cannot
be turned back. So the path is read from what
the folder records: the first `cwd` of each transcript (`<session>.jsonl`) and
each `projectPath` in `sessions-index.json`. A folder that records no path, or
a path that does not give its name (it was moved, or its records disagree), is
skipped, never guessed, and so is one with a transcript that gives no `cwd` in
its first 4 MiB. A folder is proposed only when every path it records is gone,
and not when that path could be on a volume that is not mounted: the nearest
folder above it that exists is `/Volumes`, `/mnt`, `/media`, `/run/media` or
below one and no volume is mounted between (its device is that folder's), is
a mount point in `/etc/fstab` with nothing mounted on it, or is the root (a path from
another machine, or a drive that is away). A link there is followed, and one
that leads nowhere counts as a volume that is away. A project folder in
`projects` that is a link is skipped; `projects` itself may be one.

A `~/.claude` folder synced with another machine, or shared with a container
or another pid namespace, can hold that machine's live history. Its project
path can be missing here only, and its sessions' processes look dead here, so
no check on this machine can tell it from history whose folder is gone. Such a
folder is proposed like any other; since it is `lost` (below), it is deleted
only when you pick it, so check where a project ran before you pick it.

History cannot be fetched or built again, so its `costDescription` is `lost`:
it is held, and runs only when picked and allowed:

```sh
workstation-cleaner clean --pick claude-history:~/.claude/projects/-Users-me-dev-app-wt --allow discard-user-data
```

It is a `refuse` while a Claude Code session in it is running (`live-session`:
a `~/.claude/sessions/<pid>.json` whose process is alive and whose session is
the folder's, or whose `cwd` gives the folder's name, or past 200 characters
the name of a path the folder records; a process that started after the file was last
written, and after its `startedAt`, reused the pid and does not count), while a
process still works in the gone folder (`live-process`; macOS gives no name for
a removed folder, so there such a process is not seen), or when either cannot
be read (`session-state-unreadable`, `process-table-unreadable`). `delete` reads the folder and the sessions again,
then removes it with `kit.remove`. No settings.

As a library: `agentHistoryDefinition` is the plugin as the command line
builds it; `agentHistoryDefinition.create({ settings: {}, env, kit })` reads
`CLAUDE_CONFIG_DIR` from `env`, and the home folder from the run's `ctx.home`
(the process's when that is empty).

Codex is left out: it keeps sessions by date
(`~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl`), with the working
folder inside each file, so it has no folder per project to remove.

## The `jetbrains` plugin

JetBrains IDEs keep a cache and a log folder per version, and caches per
project inside it. The IDE rebuilds the caches when needed
(`costDescription: rebuild`); nothing rebuilds the macOS log folders (`lost`),
so they wait for a pick. Roots: `~/Library/Caches/JetBrains` and
`~/Library/Logs/JetBrains` on macOS, `~/.cache/JetBrains` (or
`$XDG_CACHE_HOME/JetBrains`, when that is inside the home or the home is your
real one) on Linux, under the core's `home` when it is set,
else `HOME`. Detected when one of them exists.
Settings: `plugins.jetbrains.idleHours` (default 24).

- `ide-version:<path>`: a version folder, such as `RustRover2025.1`, that no
  install names. An install is known by `dataDirectoryName` in its
  `product-info.json`, read from each tool the Toolbox's `state.json` lists and
  from the application folders (`/Applications` and `~/Applications` on macOS;
  the Toolbox's `apps` folder, `/opt`, `/usr/local`, `/usr/share`, snaps under
  `/snap`, `~/opt`, `~/.local/share`, `~/Applications`, `~/bin`, `~/tools`,
  `~/Downloads` and the home itself on Linux), and from the install each `jetbrains-*.desktop` entry starts
  (`Exec=<install>/bin/...`, in `~/.local/share/applications`,
  `/usr/local/share/applications` and `/usr/share/applications`). It is held
  while it changed within `idleHours`, in case an install sits somewhere not
  looked in; one used again between plan and clean is dropped as changed. A
  Toolbox state or `product-info.json` that is there and cannot be read refuses
  every version folder (`installs-unreadable`), and so does a Toolbox install
  of an IntelliJ-platform IDE (it has a `bin/idea.properties`) with no
  `product-info.json`, or whose `product-info.json` has no
  `dataDirectoryName`; a Toolbox tool with neither file, such as Fleet, or one
  whose `dataDirectoryName` is no `<Product><year>.<n>`, which no version folder
  can be, is passed over. In the application folders, an
  entry that cannot be looked into, or whose `product-info.json` names no
  `<Product><year>.<n>` folder, is taken as some other app and passed over.
- `project-cache:<path>`: inside an installed version, `projects/<name>.<hash>`
  whose project is gone. The hash is Java's `String.hashCode` of the project's
  path, matched against the version's recent projects
  (`options/recentProjects.xml` in its config folder). It is held while it
  changed within `idleHours`, as a project missing for a moment (a share that
  is down, a checkout being cloned again) still uses its cache. A cache whose
  hash matches no recent project is left alone, and so is a project on a volume
  that is not mounted: under `/Volumes`, `/mnt`, `/media`, `/run/media` or
  `/net`, a missing project is gone only when its nearest existing folder is on
  a mounted volume of its own, inside that mount folder.

A running process of the product (`rustrover`, `idea`, and so on, or
`rustrover64` as in the `.vmoptions` file a Linux `.sh` launcher passes to
`java`), whatever its version, or a process table that cannot be read, is a
`refuse`. Folders other than version folders, and links, are never looked into.
`delete` finds the folder again and checks its idle time and processes, then
removes it with `kit.remove`. `jetbrainsPlugin(options, kit)` builds the plugin
directly, with `apps`, `desktop` or `platform` of your own.

## The `toolchains` plugin

rustup toolchains, and Node versions installed by nvm or Volta, that no
checkout in your targets asks for. Each is `rust-toolchain:<folder>` or
`node-version:<folder>`, with its size and `costDescription: re-download`;
a Node version holding global packages npm installed (other than `npm` and
`corepack`), or whose packages cannot be listed, is `lost`, since they go with
it: it is held, and runs only when picked and with `--allow discard-user-data`.
Settings: `plugins.toolchains.idleHours`, which inherits the top-level
`idleHours` (default 24).

It runs the `rustup` and `node` found on `PATH`, reads the mount options of
the versions folders, and takes those folders from `RUSTUP_HOME`, `NVM_DIR` and
`VOLTA_HOME`, none of which a throwaway `HOME` moves. So when `HOME` is not
your real home the plugin does not run, unless you name it with
`--plugin toolchains` or set `plugins.toolchains.outsideHome: true` in the config
(see [Which plugins run here](#which-plugins-run-here)).

- Nothing is proposed unless you gave the targets, in the config or on the
  command line. When the command line falls back to the folder you run from,
  the plugin proposes nothing and `status` warns
  `toolchains: no targets were given (the folder it runs from is not enough), so it proposes nothing`.

- The checkouts under the targets are read for `rust-toolchain`,
  `rust-toolchain.toml`, `.nvmrc`, `.node-version` and `package.json`'s
  `volta.node` (through `volta.extends` too), at their root and wherever git
  lists one below it. That is the whole repository a target sits in, every
  checkout up to 8 folders below a target, each repository's worktrees (a bare
  one's too), and the submodules of a checkout and the repositories up to 3
  folders below a folder it does not track. A target that is a link is
  followed. A target with folders deeper than 8 refuses every candidate, since
  a checkout may sit there, and so does one that is missing or not a folder
  that can be read.
- Not searched: folders whose names start with a dot, and folders a checkout's
  git ignores. Every candidate carries an `unsearched-folders` note that says
  so. When a repository a target sits in is the home folder, or holds it, its
  own files are read, and what it does not track only in the targets.
- A folder whose `.git` is broken (a pruned worktree's, an empty one) has no
  git to list it, so all of it is read but its `node_modules` (only the
  targets in it, when it is or holds the home folder). A repository found
  inside a checkout has its linked worktrees read too, wherever they sit.
- Kept: what they name, by prefix (`1.80` keeps `1.80-<host>` and
  `1.80.1-<host>`; `18` keeps every `18.x.y`), rustup's default, its directory
  overrides, `RUSTUP_TOOLCHAIN` and the pin files in the folder you run
  from and above it, nvm's `default` alias, Volta's default, and the `node` on
  `PATH` (asked with `node --version`; Volta's shim is passed over, since it
  installs a version it lacks). With no rustup default set, none is kept
  as the default. nvm aliases such
  as `lts/*` are followed through nvm's `alias` folder, and `node` or
  `latest` keep the newest version nvm has.
- Also kept: any version used in the last `idleHours`, so `cargo +nightly`
  with no pin file keeps nightly while you use it. Used means the newest
  access or modification time of the files in the version's `bin` folder,
  links followed. Every use runs one of them (rustup's proxies, nvm's `PATH`,
  Volta's shims), and running a file updates its access time. Linux's
  default `relatime` updates the access time at most once a day, so on a
  volume mounted `relatime` a version is kept for 24 hours past `idleHours`.
  A backup or indexer that reads those files only
  makes a version look used, and keeps it.
- On a volume mounted `noatime` a run leaves no trace, so a versions folder
  there proposes nothing, and `status` warns
  `toolchains: <folder> is on a volume mounted noatime, so last use can't be measured and every version in it is kept`.
  The volume is the one `df` names for the folder, and its options come from
  `mount` on macOS and `/proc/self/mounts` on Linux. On Linux, options that
  cannot be read (`df` failing, `/proc/self/mounts` unreadable or not naming
  that volume) count as unmeasured too: the folder proposes nothing, and
  `status` warns
  `toolchains: <folder> is on a volume whose mount options could not be read, so it may be mounted noatime, last use can't be measured and every version in it is kept`.
  On macOS such a folder proposes nothing either (below). On any other
  platform the options are not read, and the access times are trusted.
- macOS stops updating a file's access time once it is newer than its
  modified time, so after a version's first use there its access times cannot
  show a recent one: unless the volume is mounted `strictatime`, a versions
  folder on macOS proposes nothing either, and `status` warns
  `toolchains: <folder> is on a macOS volume, which stops updating a file's access time once it is newer than its modified time, so last use can't be measured and every version in it is kept`.
- A version with a process working in its folder (one whose current
  folder is in it, an idle shell aside) is refused `live-process`, and every
  version is refused `process-table-unreadable` when that cannot be read, as
  the `cargo` and `node` plugins refuse an artifact. A process started from a
  version's `bin` that works in another folder is not seen this way.
- Checkouts are listed only when some installed version is past
  `idleHours`; when none is, nothing is proposed and git is not asked.
- As a library: `toolchainsPlugin(kit, env, { idleHours, mountOptions, platform })`
  builds it on your kit, reading `HOME`, `RUSTUP_HOME`, `NVM_DIR` and
  `VOLTA_HOME` from `env` (one set empty counts as unset). Idle time is
  read from `kit.now()`.
- When any of that cannot be read (an alias nvm does not have, a checkout git
  cannot list, rustup not answering), every candidate of that tool is refused
  with `unused-unknown` (nvm's default refuses only nvm's versions, Volta's
  only Volta's, a `package.json` that cannot be read, or that names `volta` and
  is not JSON, only Volta's, and any other pin or the `node` on `PATH` both); a
  version whose `bin` folder cannot be read is refused on its own. A linked
  toolchain or one that is not a release is never proposed.
- `delete` reads everything again, then runs `rustup toolchain uninstall
  <name>` for a toolchain, or removes an nvm or Volta folder with
  `kit.remove`. The list of checkouts and pin files alone is kept, for a minute
  from when it was made, so a clean of many versions does not ask git about
  every checkout each time: until then a new checkout, or a new pin file below
  a checkout's root, is not seen. It refuses a folder that is not in the tool's
  versions folder or has become a link, and a Node version whose global
  packages changed. A version pinned or used since the plan is gone at that
  check, and is left alone.

Locations come from `RUSTUP_HOME`, `NVM_DIR` and `VOLTA_HOME`, else `~/.rustup`,
`~/.nvm` and `~/.volta`.

## Command line

The command works in repo-cleaner's phases, with its flags. Nothing runs until
a phase is named; the bare command explains them and exits 2.

```sh
workstation-cleaner status [target...]   # every candidate, what deleting it costs, and what objects to it; deletes nothing
workstation-cleaner plan -o plan.json
workstation-cleaner clean [--plan plan.json] [--pick <id>] [--spare <id|name|glob>] [--allow <code>] [--archive [--archive-exclude <glob>]] [-i] [--yes | --dry-run]
workstation-cleaner setup [--all] [--answers <file|->] [--format json]   # asks which folders to sweep, and saves them in the config; deletes nothing
workstation-cleaner config [--format json]   # every plugin's effective settings
workstation-cleaner config set <key> <value>   # saves one setting in the config
workstation-cleaner config unset <key>   # removes it, so its default applies again
workstation-cleaner plugins [target...] [--format json]   # every plugin: where it came from, detected or why not, its roots
workstation-cleaner report <plan.json|receipt.json> [-o out.html] [--plan plan.json] [--raw]   # one HTML file; deletes nothing
workstation-cleaner serve [target...] [--port N] [--no-open]   # a local web view; cleans only the rows you tick, once you confirm
```

`report` writes a saved plan, or a receipt, as one HTML file with its styles
inline and no script. For a plan: each plugin's candidates with the path,
kind, reason, cost of deleting, size, idle time (read from the reason when it
gives hours), what a plain `clean` would do with it and every objection, then
what a plain `clean` would delete in all, by plugin and by cost. For a receipt:
each step and its result, what was left out and why, and the space freed. A
receipt records ids and sentences only, so sizes and reasons come from the plan
it names, when that file is still there, or from `--plan`. With `--raw`, each
row also has a `raw` fold with its data (a plan's candidate with the
objections to it, or a receipt's step), and the whole file's data ends the
page, re-formatted with two-space indents. The raw JSON hides nothing: it has
full paths, with your user name, and every plugin's evidence, so check it
before passing the page on. It makes the page about three times the size of
the JSON.

`serve` is a prototype web view on 127.0.0.1, signed in by a link that works
once. It shows each plugin (`plugins` and `config`), runs the
survey `status` and `plan` run on a button and shows it as `report` does, with
filters by plugin, cost and default action, and lists the receipts and the run
log in the state folder. While the survey runs, the page shows each plugin's
phase, how long each hook took, what it found so far and each warning as it
comes; it asks the server every quarter second. Two viewers, or two presses,
share one survey and see the same progress. A Raw JSON button on the survey
and on each receipt shows the plan, as `plan -o` would save it, or the
receipt's data, re-formatted, with Copy and Download; each row's `raw` fold shows its own
part. The data is fetched only when asked for. A library caller gets the same
steps from `survey(plugins, ctx, { onProgress })`. It takes
`status`'s flags for which plugins and targets it surveys.

The survey deletes nothing. To clean from the page, tick rows of the last
survey and press Clean:

- Every row the clean could delete has a tick. A refused row has none, with
  its reason shown as before, and so has a row that waits on one that cannot
  be cleaned.
- The group ticks take the rows of a plugin or a cost, and "All shown that
  delete by default" takes every such row; Clear unticks all. A group tick
  takes only the rows the filters show that delete by default, never a held
  or protested one. The bar shows how many rows are ticked, their size, and
  how many of them the filters hide.
- A row held for review (by its plugin, or a `lost` cost) or protested is
  ticked on its own. That tick is a yes for that row alone, as answering yes
  in `clean -i` is: its protest codes are allowed for it and for no other
  row, at delete time too. A row that waits on a row inside it (`blocked`)
  runs only when that row is ticked too.
- Clean first runs a dry run of the ticked rows on the server: the same
  re-check `clean --plan` runs. A panel lists every row it would delete, with
  its plugin, cost and size (folded past 20 rows, and marking any the filters
  hide), then the size by plugin, each held or protested row you say yes to
  with its protests, each `lost` row, and each ticked row the re-check left
  out, with why. Nothing is deleted until you press Delete there.
- Delete sends only the rows the dry run said would run; the server refuses
  any row, or any yes, the last dry run of that survey did not show. It
  checks them once more and deletes them as `clean --plan` does, with the
  same re-check, fingerprints, receipt and run-log line; a row that changed
  since is left out, never another added. The page shows each step as it
  runs, then the receipt, with a link to it in History, and runs the survey
  again.
- Ctrl-C while a clean runs says so in the terminal and stops it after the
  row it is deleting: the rest are skipped, the receipt ends `failed` with
  its run-log line, and the server exits once the clean has stopped. During
  the re-check it says so, and the clean stops before it deletes any row. A
  second Ctrl-C (or SIGTERM) does not cut a delete short; a third quits at
  once, for a delete that hangs, and leaves that clean's receipt `running`.

The browser sends `POST /api/clean` the survey's number, the ticked ids and,
per protest code, the held rows it is allowed for; never a plan. The server
uses the plan it kept from that survey. It refuses a survey that is not the
last to end (a survey that fails leaves none), or that a clean has run from
since; a real clean of rows its last dry run did not show; an id that survey did not
find, or that it refused; an allow for a row not ticked or for a code the row
does not carry; and any request while a survey or another clean runs. The
route takes the bearer token, JSON only, and checks Host, Origin and
`Sec-Fetch-Site` as every route does. The receipt goes to the state folder's
`receipts/`, as `clean`'s does. A real clean also saves the plan of the rows
you ticked in the state folder's `plans/` as `plan-<time>.json`, once its
first receipt is written: the survey's plan with those rows as its selection.
The receipt names that file as `clean --plan`'s names its plan, so History
shows a web receipt's sizes and reasons as it does a CLI one's. The file keeps
none of the page's yeses: `clean --plan` on it runs only the ticked rows, and
a held or protested one among them needs its yes again (`-i` or `--allow`). A
dry run saves nothing. A library caller gets the same progress from
`clean(plan, plugins, ctx, { onProgress })`.
`node scripts/demo-home.mjs <folder>` in this package builds a demo home with
repositories, worktrees, build folders and editor state to try it on.

| Flag | Meaning, as in repo-cleaner |
| --- | --- |
| `--pick <id>` | Also run this candidate. One its plugin holds for review runs only when picked. |
| `--spare <id\|name\|glob>` | Leave these alone: an id, a path, a branch name (its worktree too) or a glob. |
| `-i` | Choose from a checklist, the default candidates ticked; each ticked protest is asked for by code. Needs a terminal. |
| `--allow <code>` | Accept a protest by its code. |
| `--archive` | `clean`: before deleting unlanded work, push it to `archive/<repo>-local-<date>` (`<date>` is the UTC date) on the repository's remote, as repo-cleaner does. `abandon-unmerged` and `discard-changes` still need `--allow` by name. |
| `--archive-exclude <glob>` | With `--archive`, leave files matching this glob out of a worktree's snapshot. Repeatable. |
| `--worktrees`, `--branches` | Only the git plugin's worktrees, or only its local branches. Remote branches are repo-cleaner's. |
| `--all-rows` | `status`: also show candidates a plugin refuses. |

The text output writes the home folder in an id as `~`
(`worktree:~/dev/wt`, `branch:~/dev/repo:main`), and `--pick` and `--spare`
take that form, also when `HOME` goes through a symlink. `status`, `plan`, `clean`, `setup`, `plugins` and `serve` refuse to run as root (exit 1), and so do `config set` and `config unset`; plain `config` and `report` still answer. `status`,
`plan` and `clean` print each plugin's `detect` note as a warning line naming
the plugin, with the survey's warnings. A plan's `warnings`, which its receipt
copies, hold what the setup warned of too: a descriptor the run leaves out, a
package that did not load, a config that is not read.

`--plugin <name>` runs only those plugins and `--skip-plugin <name>` never
runs these.
Targets default to the config file's `targets`, then the directory you are in.
`clean` re-checks, shows the steps, asks (`--yes` skips the question; with no
terminal and no `--yes` it exits 2), deletes, and writes one receipt to
`--receipt` or the state directory's `receipts/`, plus a line in the log. It
deletes only what it showed as `delete`: one it showed as `skip` stays, even
when what blocked it clears before the delete, and the receipt lists those
skips ahead of its own (the library's `clean` takes them as `dropped`).
`clean --plan` drops, as `gone`, a planned candidate no plugin proposes now,
as one of a plugin the run skips, or of a package the config names that the run
does not load. It refuses a plan whose candidates belong to a plugin this
install does not have (exit 2): sweep again with `plan`.

With `--archive`, a run makes one archive per repository, before it deletes any
of its worktrees or branches. A second run on the same day goes to
`archive/<repo>-local-<date>-2`, and so on. The archive does not hold submodule
commits and files, stashes, ignored files, or the files a snapshot leaves out
(secret-shaped, `--archive-exclude`, over 10 MiB). `--archive` with a run that
does not use the git plugin, and `--archive-exclude` with `--branches` alone,
are refused with exit 2; an exclude that matches no worktree in the run does
nothing. The preview says how many candidates have unlanded work pushed, and
`--format json --dry-run` lists them under `archive`. Any failed archive step
(the push, or reading the remote's default branch) stops the whole run, across
every repository: that candidate and every one after it are left, with no plugin
having acted on them, and the run exits 11. A worktree that changed since its
archive is left too, and the run goes on. A repository with no remote cannot be
archived, so the git plugin refuses (`no-remote`) its candidates that hold
unlanded work, and the preview shows them skipped.

```sh
workstation-cleaner clean --archive --pick branch:/path/to/repo:topic --allow abandon-unmerged
```

Descriptors (plugins written as YAML or JSON files) come from three places,
and each file's name, less `.yaml`, `.yml` or `.json`, is its plugin name: the
package's `descriptors/`, `descriptors/` in the config directory, and
`--descriptor <file>` for one run. A file in the config directory replaces a
shipped one of the same name, and `--descriptor` replaces either for that run.
Every plugin has one name, so any other clash, such as a descriptor named `git`
or two files of one name in one folder, is a file that can't be used. Descriptors
run after the built-ins, by name. To try one you are writing:
`workstation-cleaner status --descriptor ./uv.yaml --plugin uv`. A plan records
each descriptor behind the plugins it ran, not those the run left out: its
name, where it came from (`shipped`, `user` or `flag`), its file and the
file's sha256. `clean --plan` does not load a `--descriptor` file by itself:
when one is not given it stops (exit 2) and names each `--descriptor` flag to
add. It also stops (exit 2, sweep again) when a descriptor the plan records
is not loaded now, comes from another source or file, or was edited, or when
a plugin the plan's candidates belong to is now a descriptor the plan does
not record, so a plan deletes only through the descriptors it was made with. A descriptor's
`supersededBy` must name a built-in plugin, or a package the config names.

`config` reports a descriptor file that can't be used (not a descriptor, a name
that is no plugin name, or a name clash) and goes on. `status`, `plan` and
`clean` stop (exit 2) unless the run leaves that name out (`--skip-plugin`,
`--plugin` naming others, or `enabled: false`), and then warn of it. `--config
<file>` replaces the config file alone: descriptors still come from the config
directory. With no home directory to place that directory in, such a run has
no user descriptors, with a warning.

A descriptor names its folders per OS under `paths`, then lists what may be
deleted under `candidates`:

```yaml
descriptor: 1
paths:
  hub: { all: ~/.cache/huggingface/hub }
candidates:
  - path: hub
    glob: 'models--*/' # one candidate per match; past maxEntries (200) the rest are one
    costDescription: re-download
    idleHours: 720
```

A candidate deletes its folder, or with `command` runs the tool's own command
(naming the folder as `{path}`), with `removes: unused` for a prune,
`removes: old` for a prune by age or `removes: all` for a wipe. `minVersion`
names the first version of the program with that command: an older one, by its
`--version`, or one whose `--version` fails or prints no version, counts as not
on PATH. `inUse` lists `processes` and `locks` that make every
candidate wait, `project` adds folders inside each checkout of the targets, and
`detect` (`all` or `any` of `onPath` and `exists`) decides when it runs. A
descriptor with `system: true` never runs, nor one whose `supersededBy` names a
built-in or package plugin that runs this time; `status` gives a note for
each. Every folder must sit inside home and pass the same checks as a plugin's
root. The full format is the JSON Schema in `schemas/descriptor-1.json`.

The package ships these, for macOS and Linux: `bun` (the cache, pruned with
`bun pm cache prune --max-age 30`, which removes the package versions bun
downloaded more than 30 days ago, used or not, at the cost `re-download`; bun
before 1.4.4 has no prune and counts as missing), `pnpm` (the store, pruned with
`pnpm store prune`, and the metadata cache; the store stays `re-download`,
since a project with no `node_modules` right now downloads what the prune
removed again), `uv` (the cache, pruned with `uv cache prune`, at the cost
`none`), `huggingface-hub` (one candidate per model, dataset or space,
after 30 idle days; models are held, so one goes only when picked), `gradle`
(the caches after a week and each wrapper distribution after 30 days; wrapper
distributions are held, so one goes only when picked), `npm` (the package
cache), `pip` (the cache), `yarn` (Classic's global cache; Berry's is left out,
since Plug'n'Play projects run from it), `maven` (the local repository, at the
cost `rebuild`; always held, so it goes only when picked) and `go` (the module
cache after 30 days with no change, the build cache after a week, emptied with
`go clean`). While the tool runs, every candidate of `bun` (bun or bunx), `pnpm`, `uv`, `gradle`
(any Gradle build or daemon), `npm` (npm or npx), `pip` (pip, pip3 or
`python -m pip`), `yarn`, `maven` (mvn, `./mvnw`, mvnd or any process naming
`maven`, such as IntelliJ's Maven server) and `go` (go, gopls, or any process
naming `go`, such as an editor open on `main.go`) is refused as `in-use`, at
the survey and again before each delete, so a long-running `pnpm dev` keeps
the pnpm store from being pruned, a server run with `npx` (such as an MCP
server) keeps the npm cache from being removed while it runs, and the Gradle
daemon an IDE starts keeps every Gradle candidate while the IDE is open. Idle
time is the newest modification time inside a folder, and reading a file
doesn't change it: a Hugging Face model or
a Gradle wrapper distribution in daily use counts as idle from its download,
which is why they are held. So does a Maven repository whose artifacts are all
downloaded, and it may hold what only a local `mvn install` gives back, which
is why it is held too.

Each finds a store from the environment variables its tool reads, from
`uv.toml`, or by asking the tool (`npm config get cache`, `pnpm store path`,
`pnpm config get cache-dir`, `uv cache dir`, `go env`) when it is on PATH, else
at the default folder. Some settings the tools read are not followed: Maven's
`localRepository` in `settings.xml` and `-Dmaven.repo.local` in `MAVEN_OPTS`,
pip's `cache-dir` in `pip.conf`, Yarn's `cache-folder` in `.yarnrc`, and
`-Dgradle.user.home` in `GRADLE_OPTS`. A store moved by one of those, or by
any setting not listed here, is not found, and the folder it left behind, if
any, is what gets cleaned. Name such a store in the config with
`plugins.<name>.vars`:

```json
{ "plugins": { "maven": { "vars": { "LOCAL_REPOSITORY": "/data/m2/repository" } } } }
```

A descriptor finds a moved folder with variables: `${NAME}` in a `paths` entry,
a lock, or another variable's `file` or `value`. Each variable lists sources,
tried in order on every survey; the first that gives an absolute folder wins:

```yaml
vars:
  GOPATH:
    - env: GOPATH
    - value: ~/go
  GOMODCACHE:
    - env: GOMODCACHE # an environment variable
    - command: [go, env, GOMODCACHE] # one line of output; argv only, run from home, 5 s limit
      env: { GOTOOLCHAIN: local } # optional entries for the command's environment
    - { file: ~/.config/go/env.toml, key: cache.mod } # a dotted key in a TOML, JSON or YAML file
    - value: '${GOPATH}/pkg/mod' # a fixed folder, per OS or `all`
paths:
  modcache: { all: '${GOMODCACHE}' }
```

`HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME` and
`XDG_STATE_HOME` are built in; each `XDG_*` folder falls back to its XDG default
under home on every OS. One set to a folder that is not absolute, such as
`XDG_CACHE_HOME=~/c`, is ignored, as the XDG spec says, and so an `env` source
of that name gives no value either. A variable is resolved only when a folder or lock on
this OS uses it, or another such variable uses it; variables that don't use each
other are resolved at the same time. A `detect` that its `onPath` conditions
already leave inactive resolves none, and a `file` source is read only when it
is a regular file, and given up on after the command limit. A `file` source
larger than 1 MiB (`VAR_FILE_LIMIT_BYTES`) is not read, and gives the variable
no value: the sources after it are not tried, since one of them could name
another folder than the one the file sets. A folder whose
variable has no value is left out, and `status` notes which variable and why
each source gave none. `${` is refused in every other field, such as a
candidate's `command`: a command is pointed at its folder with `{path}`. A
resolved folder must sit inside home, except one under a variable set in the
config's `plugins.<name>.vars`, which is trusted, so a cache moved to another
disk can be cleaned. An `XDG_*` folder your environment sets is trusted too, as
your own setting, with nothing in the config, whether a folder uses the
built-in or a variable with an `env: XDG_CACHE_HOME` source: a folder under
`XDG_CACHE_HOME=/var/cache`, say, may be cleaned. That holds only when the run's
home is your account's real home (the one your password entry gives, as for the
plugins that read state outside home). A run with a throwaway `HOME` inherits
your real `XDG_*` values, so there they are not trusted, and a folder under one
outside that home is refused as outside home. `jetbrains` (its `XDG_*` folders
on Linux), `vscode` and `cursor` (`VSCODE_APPDATA`, and `XDG_CONFIG_HOME` on
Linux) and `agent-history` (`CLAUDE_CONFIG_DIR`) follow the same rule: under
a throwaway `HOME` they ignore a folder outside it and use the default under
that home. A trusted folder must still pass the checks on a descriptor's
folders (no `..`, not a home folder or a root):

```json
{ "plugins": { "go": { "vars": { "GOMODCACHE": "/Volumes/build/go/mod" } } } }
```

`resolveVars(declared, at)` resolves a descriptor's `vars` outside the engine
(`VarSource`, `VarsAt`): each variable's `value`, the source it came `from`,
whether it is `trusted`, and each source `tried` before it (`VarValue`, in
`Vars`). `fillTemplate(template, vars, home)` fills one folder from them.
`BUILT_IN_VARS` lists the built-ins with their defaults under home, and
`VAR_COMMAND_LIMIT_MS` (5 s) is how long a command may run, or a file be read:

```ts
const vars = await resolveVars(d.vars ?? {}, { home, os: 'linux', env: process.env, kit, signal })
const store = fillTemplate('${STORE}', vars, home) // { path, trusted }, or { missing }
```

A code plugin published as a package runs when the config names it:
`"plugins": { "podman": { "package": "@acme/workstation-cleaner-podman" } }`.
It runs in workstation-cleaner's process with your full permissions: it can
read, change and delete anything you can, and the core's checks cover only the
candidates it hands back. Name only packages you trust. Only a
package the config names is loaded, by its npm name and never from a path: from
the `node_modules` folders workstation-cleaner itself is installed in, then the global
npm prefix, found as npm finds it for `npm i -g`: `npm_config_prefix`, else
`prefix` in your `~/.npmrc` (or `npm_config_userconfig`), the global npmrc, or
the npmrc shipped with the `npm` on your PATH (Homebrew's sets it), else npm's
default (`%APPDATA%\npm` on Windows, else `PREFIX`, else the one Node is
installed under). A project `.npmrc`, an `npm` in a `node_modules` folder and a
relative prefix are not used. Its default
export must be a `definePlugin` value whose `name` is the config key and whose
`api` is this workstation-cleaner's `PLUGIN_API`. A name a built-in has is refused
(exit 2). A package replaces a shipped descriptor of its name, and a
descriptor of its name in the config directory or `--descriptor` is a file
that can't be used.
Packages run after the built-ins and before the descriptors, by name. No
package is imported until the config's other entries and the descriptors have
been checked. When one fails to load (not installed, its import throws or
takes over 30 seconds, a wrong export, name or api), `status` and `plan` warn and go on without it, and
`clean` exits 2 unless you pass `--skip-plugin <name>`, since its objections
would be missing too. A package the config disables, or that `--skip-plugin`
names, is not loaded, except by `workstation-cleaner config`, which loads every
package the config names to print and check its settings, and names each with
its version and folder.

### Setup

`git`, `cargo`, `node` and other plugins look in the config's `targets`, the
folders that hold your code. With none set, a run looks in the directory you
are in. `setup` asks for them and saves them:

```text
$ workstation-cleaner setup
targets: Which folders hold your code?
Plugins such as git, cargo and node look in these.
A folder (Enter for none): ~/dev
Another folder (Enter for none): ~/src
Another folder (Enter for none):
targets will be:
  ~/dev
  ~/src
Save targets to /Users/me/.config/workstation-cleaner/config.json? [y/N] y
Saved targets = ["~/dev","~/src"] to /Users/me/.config/workstation-cleaner/config.json
Next: workstation-cleaner status
```

Type as many folders as you like. One it cannot take is refused with the
reason, and the others stay. It writes only once you say yes. With no folder
typed it asks whether to keep `targets` empty and stop asking: yes, and yes
again to the save, writes `[]`; no saves nothing and leaves the question for
another time. Input that ends early exits 1 with nothing saved. With no
terminal to ask on it exits 2.

`setup` asks only what the config does not answer. To add a folder or remove
one later, run `setup --all`. It lists the folders set now: Enter keeps them
all, and a number unticks one to remove it. Then you can type more:

```text
$ workstation-cleaner setup --all
targets: Which folders hold your code?
Plugins such as git, cargo and node look in these.
Set now. Untick a folder to remove it.
  1 [x] ~/dev
  2 [x] ~/src
Toggle numbers (1 3-5), or Enter to accept: 2
  1 [x] ~/dev
  2 [ ] ~/src
Toggle numbers (1 3-5), or Enter to accept:
Another folder (Enter for none): ~/work
Another folder (Enter for none):
targets will be:
  ~/dev
  ~/work
Save targets to /Users/me/.config/workstation-cleaner/config.json? [y/N] y
```

While the config does not answer it, `status` with no target typed says on
stderr that it looked in the folder you are in, and names `setup`. Its exit
code stays the same. It does not say so while your only config is one that is
not read, since `setup` refuses then. `status --format json` lists the open
questions in `unanswered` (`["targets"]`, else `[]`) and prints no such line.
`plan` and `clean` never mention it, and none of the three ever asks.

A program or a script uses these flags instead:

```sh
workstation-cleaner setup --format json      # the questions, and what is set now
echo '{"targets": ["~/dev", "~/src"]}' | workstation-cleaner setup --answers -
```

- `--format json` prints a `version`, now 1, and `questions`, each with its
  `key`, its wording (`ask`, `why`), whether it is `answered`, its `value`, its
  `default`, and the JSON Schema of an answer; also `file`, `fileExists` and
  `warnings`. It writes nothing.
- `--answers <file>` saves a JSON object with a value per key; `-` reads it
  from stdin. With `--format json` it prints a `version`, the `file`, and which
  keys it `saved` and left `unchanged`.
- A question is answered once its key is in the config file. A key left out of
  the answers stays unanswered. `{"targets": []}` is an answer too: no targets,
  as when there is no config.
- `targets` takes any number of folders; one named twice is saved once.
- A target must be a folder that exists, written in full or from `~/`. `setup`
  refuses `/`, the home folder, a folder that holds it, and personal folders
  such as `~/Documents`.
- One answer it refuses (exit 2) means it saves none of them.
- `--config <file>` writes that file instead, and makes it when there is none.
- While your only config is one that is not read, such as one under the old
  name, `setup` refuses with exit 2: move that file first. Naming the default
  file with `--config` does not get past this.

`setup` changes only the keys it asked about. It checks the whole config before
it writes, keeps the rest of the file as you wrote it, spacing and file mode
included, and writes through a symlink. The text it replaced stays beside the
config as `config.json.bak`. A config it cannot read or change is refused with
exit 2, before it asks anything: one that is not JSON or not UTF-8, has a key
written twice, or is a link to a file that does not exist. One that something
else changed or removed while it ran is refused with exit 1. Each is left as it
is.

### Files and config

workstation-cleaner keeps its files in three folders, from `@osdlc/tiered-dirs`'
`standalone('workstation-cleaner')` tier under the `xdg` convention, so macOS uses the
same folders as Linux:

| What | Path, macOS and Linux | Moved by |
| --- | --- | --- |
| Config | `~/.config/workstation-cleaner/config.json` | `WORKSTATION_CLEANER_CONFIG_DIR`, or `XDG_CONFIG_HOME` |
| Receipts | `~/.local/state/workstation-cleaner/receipts/` | `WORKSTATION_CLEANER_STATE_DIR`, or `XDG_STATE_HOME` |
| Log | `~/.local/state/workstation-cleaner/workstation-cleaner.log` | `WORKSTATION_CLEANER_LOGS_DIR`, or `XDG_STATE_HOME` |

Plans, receipts and the log list paths in your home, so they are written 0600,
and the folders workstation-cleaner keeps them in are made 0700; a folder or log
an older version left readable by others is narrowed when it next writes there.
A folder you name with `--receipt` or `plan -o` keeps its mode.

Each variable names the base folder, and workstation-cleaner adds `workstation-cleaner/` to
it: with `WORKSTATION_CLEANER_CONFIG_DIR=/srv/cfg` the config is
`/srv/cfg/workstation-cleaner/config.json`. A `WORKSTATION_CLEANER_*` folder must be an
absolute path, and `~` in it is not expanded, so a relative or `~` path is
refused with exit 2. A relative `XDG_*` value is ignored, as the XDG spec says.
`WORKSTATION_CLEANER_ROOT` moves all three folders, which is useful for tests.
`WORKSTATION_CLEANER_CONVENTION=native` puts them back in macOS's own folders under
`~/Library`. Spaces around the value are ignored and an empty value counts as
unset; any value other than `native` or `xdg` is refused with exit 2. When
`HOME` (`USERPROFILE` on Windows) is unset, empty or relative, the OS account's
home is used. `~` in an `ignore` entry is that same home, so the entry covers
the folder it names. `~` in a target is too when `HOME` is unset; when it is
set but empty or relative, a target that starts with `~` is refused with
exit 1, so `~/dev` never sweeps the account's real `~/dev`. With no home
directory to place the folders in, and no variable that places them, a
`clean` that deletes and every command that reads the default config exit 1;
`status`, `plan`,
`config` and `clean --dry-run` given `--config` still run, unless a target or
ignore entry starts with `~`, which is then refused with exit 1.
Windows has no `xdg` folders and keeps its own: the config is
`%APPDATA%\workstation-cleaner\config.json`.

<!-- rename:keep -->

Up to 0.4 the package was `@osdlc/host-cleaner` and the command was
`host-cleaner`. Nothing under the old name is read. That covers a config at
`~/.config/host-cleaner/config.json`, at
`~/Library/Application Support/host-cleaner/config.json` (where 0.3 kept it on
macOS), or in a folder that `HOST_CLEANER_CONFIG_DIR` names. A config in the
macOS native folders under the new name is not read either. While such a file
exists, every command that reads the default config warns on stderr
(`status --format json` lists it in `warnings`). While it is the only one, with
nothing at the new path and no `--config`, `clean` refuses with exit 2
(`clean --dry-run` only warns), since its `ignore` list would not apply: move
the file to the new path.

User descriptors in a `descriptors/` folder under the old name, such as
`~/.config/host-cleaner/descriptors/`, are not read either. While such a
folder holds one, every command warns, and while the new `descriptors/` folder
holds none, `clean` refuses with exit 2, with `--config` too
(`clean --dry-run` only warns), since a descriptor that replaces a shipped one
would not apply: move the descriptors to the new folder.

The `HOST_CLEANER_*` variables are not read either. While one is set, every
command warns, and `clean` refuses with exit 2, with `--config` too
(`clean --dry-run` only warns), until it is renamed to its
`WORKSTATION_CLEANER_*` name or unset. Without that, an ignored
`HOST_CLEANER_CONFIG_DIR` would make the run use the defaults and drop its
`ignore` list.

Old receipts and logs stay where they were written, under
`~/.local/state/host-cleaner/`, or on macOS up to 0.3 in
`~/Library/Application Support/host-cleaner/receipts/` and
`~/Library/Logs/host-cleaner/`; new ones go to
`~/.local/state/workstation-cleaner/`.

<!-- /rename:keep -->

The config file holds the targets, each a checkout or a
[folder of checkouts](#folders-of-checkouts), and each plugin's settings:

```json
{ "targets": ["~/dev"], "plugins": { "cargo": { "idleHours": 48 }, "node": { "enabled": false } } }
```

`plugins.<name>` holds that plugin's settings. A name that no plugin has, such
as a descriptor given only by `--descriptor`, stops `clean` (with `--plan` and `--dry-run` too) with exit 2 before anything is deleted, since a
misspelt name would leave that plugin on its defaults; `status`, `plan` and
`config` warn (the warning is kept in `status --format json`) and go on. A plan
records that no plugin had the name when it was made, and the receipt of a run
from it keeps that. Each plugin's settings are a strict schema, checked when the config
loads: a misspelt key or a wrong type is refused (exit 2), naming the plugin and
the key.

| Setting | Plugins | Default | Meaning |
| --- | --- | --- | --- |
| `enabled` | every plugin | `true` | `false` leaves the plugin out of every run. `--plugin <name>` runs it anyway, with only the plugins `--plugin` names. |
| `outsideHome` | `orca`, `docker`, `ollama`, `toolchains` | `false` | `true` runs the plugin although `HOME` is not your real home; `--plugin <name>` does too (see [Which plugins run here](#which-plugins-run-here)). `enabled` alone does not, so a config copied from `config --format json` keeps them out. |
| `package` | a plugin loaded from a package | none | The npm package it is loaded from. A package whose settings declare `package` themselves is refused. |
| `idleHours` | `cargo`, `node`, `ollama`, `jetbrains`, `toolchains`, every descriptor | the top-level `idleHours`, else `24` | Hours an artifact must have sat unused before it is a candidate; `0` or more, fractions included (`0.5` is half an hour), and `0` takes every artifact. |
| `vars.<NAME>` | descriptors that declare `vars` | none | A folder (`~/…` or absolute) for one of the descriptor's variables. It wins over every source and may sit outside home. A name the descriptor does not declare is an error. It wins over the sources of the variables built from it too: `GOPATH` (go) moves the module cache even with go on PATH. |
| `keepVolumes` | `docker` | `[]` | Volume names never proposed, even when no container uses them. |

Three settings sit at the top of the config and apply to every plugin:

```json
{ "targets": ["~/dev"], "ignore": ["~/dev/dashboard"], "agentFolders": ["~/dev/app/.claude/worktrees"], "idleHours": 0 }
```

- `ignore` lists paths nothing may be deleted in or below (`~` is home, and on
  Windows `~\` as well as `~/`; a path is matched by its real path too). `--ignore <dir>` adds to it and can repeat.
  A candidate there is left out, with a warning saying how many; `status` prints
  the active list, a plan records it, and `clean --plan` honours the plan's list
  and the current one, dropping a planned candidate as `ignored`.
- `agentFolders` lists folders where coding agents keep their own worktrees,
  by the same rules as `ignore` (`~` is home; a path is matched by its real path
  too). It adds to the built-in list (`~/.cursor/worktrees`,
  `~/.codex/worktrees`), which always applies and cannot be turned off. A
  candidate in or holding one is not left out but refused (`agent-worktree`),
  so `status` and `plan` show it skipped with the folder in the reason; see
  [containment](#paths-refs-and-containment). `config` prints the list and the
  built-in one (`agentFolders` and `defaultAgentFolders` in JSON).
- `idleHours` is the default for every plugin that has the setting and does not
  set its own. `0` is allowed and makes every idle-checked artifact a candidate,
  except where a descriptor entry's own `idleHours` is higher (below).

A descriptor entry may carry its own `idleHours`, such as the 168 of Gradle's
caches. A `plugins.<name>.idleHours` you set wins over it, higher or lower. A
top-level `idleHours` you set can only raise it: `"idleHours": 0` leaves Gradle's
caches at 168 hours, `"idleHours": 1000` takes them to 1000. With neither set,
the entry's own value applies.

`workstation-cleaner config` prints the config file it looked for (and says when it
is missing, so the defaults apply), then every plugin's effective settings:
the value, and whether the file set it or it is the default. Under a descriptor's `idleHours`
it prints each entry with its own value whose threshold differs from that
setting, with the threshold the run applies to it (to a prune entry only when
its program is not on PATH and the folder is removed whole). An entry the
setting overrides, such as every entry under a `plugins.<name>.idleHours`, is
not printed: it takes the setting.
`--format json` prints the values, with `file` and `fileExists`, and those
thresholds under `partIdleHours`.

#### Changing a setting

`config set` saves one setting, and `config unset` removes one, so its default
applies again:

```sh
workstation-cleaner config set plugins.cargo.idleHours 48
workstation-cleaner config set plugins.node.enabled false
workstation-cleaner config set targets '["~/dev", "~/src"]'
workstation-cleaner config set ignore '["~/dev/dashboard"]'
workstation-cleaner config unset plugins.cargo.idleHours
```

- The key is `targets`, `ignore`, `agentFolders`, `idleHours`, or
  `plugins.<name>.<setting>` for a setting `workstation-cleaner config` lists.
  A name that is none is refused with exit 2, naming the closest one.
- The value is read as JSON when it parses, else as text. Give a list, such as
  several folders, as JSON in single quotes. It replaces the whole list; to add
  or remove one target, use [`setup --all`](#setup). A value that starts with
  `-` goes after `--`: `config set -- <key> <value>`.
- A target must be an existing folder. Targets, `ignore` and `agentFolders`
  must be written in full or from `~/`. Unlike `setup`, `config set` takes a
  wide target such as `~`.
- `plugins.<name>.package` decides which code runs, so neither command changes
  it: edit the file. To change a setting such a plugin defines, they load its
  package, as `config` does, and to switch it on too, since a run then checks
  its whole entry. Switching it off does not, so one that breaks can always be
  switched off. An entry with a dot in its name is changed in the file, since
  the key is split at each dot.
- `config unset plugins.<name>` removes the whole entry, also one that names no
  plugin.
- `config unset` exits 1 when the file does not have the setting.

They write the file as [`setup`](#setup) does: the other settings stay, the old
text is kept as `config.json.bak`, and a config that is not valid is left for
you to fix by hand. They take `--config <file>` too.

### Which plugins run here

`workstation-cleaner plugins` lists every plugin: where it came from, each plugin by its
own origin (`built-in` when workstation-cleaner ships it, even when a program passes it
to `main` or a copy of it; `package` for one a config entry's `package` loads;
for a descriptor `shipped`, `user` for the config directory or `flag` for
`--descriptor`; and `given` for a plugin the program
wrote, or one of workstation-cleaner's whose hooks it replaced), whether it applies
here and, when it does not, why, and its roots, the folders it may delete in
besides the targets. When it does not apply, a reason follows if one is known:
disabled, or what `detect` threw. A `detect` that just answers no, as most
built-ins do, gives no reason: it shows `not detected`. A descriptor that
stands in for one of the same name ends its line with the file it replaces
(`replaces` in JSON). The ignored directories (`--ignore` and the config's
`ignore`), which may leave out a target, show after `ignoring:`, as in `status`;
the JSON has them as `ignore`. It runs `detect`, `scope` and `roots` and nothing
else, so it proposes and deletes nothing. It asks the plugins one after
another, so each hook that hangs adds its time limit (30 seconds unless the
plugin asks for another). A note its `detect` gives follows the plugin's state
(`; note: ...`), whether it is detected or not, so a degraded plugin
(`{ active: true, note }`) shows as detected with its note, as Orca installed
but not running does, and a descriptor that is `system: true` or superseded says
so there; the JSON row has it as `note`. A root the core refuses is left out
with a warning, as `status` does, and a self root is marked `(itself too)`. A
detected plugin with no roots shows `none, the targets alone`, followed in
parentheses by why when its `roots` threw, timed out or had every root refused
(`rootsFailed` in JSON): its candidates outside the targets are then refused.
Git is asked once per target only when a plugin gives a root to check.
`plugins` runs no `discover`, where a sweep asks `roots` after it, so a root a
plugin takes from what it found (git's gone worktrees) shows in `status` and
not here. A plugin the config disables is listed as `disabled`, and its
`detect` is not run; its JSON `reason` is `plugins.<name>.enabled is false`,
and the text adds that status, plan or clean with `--plugin <name>` runs it
anyway. A descriptor that can't be used has a row of its own, from where the
file was found, not detected, with why as the reason; for one the config
disables, why is a warning, and the text says that status, plan or clean with
`--plugin <name>` stops on that error, as it does for a disabled built-in
plugin whose name such a descriptor has. One named as a built-in plugin is a
warning alone, as a config entry that names no plugin is, as in `config`.
`plugins` loads the packages the config does not disable; a package that did
not load has a row too, not detected, with why as the reason, and a disabled
one is listed as `disabled`.

Some plugins read or change state outside the home folder, which a throwaway
`HOME` does not move: `orca` asks the running Orca app for its repositories and
worktrees, `docker` and `ollama` ask their daemon or server, and `toolchains`
runs the `rustup` and `node` on `PATH` and takes its folders from
`RUSTUP_HOME`, `NVM_DIR` and `VOLTA_HOME`. A run whose `HOME` is not your real
home, as in a test or a demo, would still see, and could delete, your real
data through them. So when the home the run uses is not your account's (the one
your password entry gives, compared by real path; on Windows the profile
folder, whatever `USERPROFILE` says), these plugins do not run and none of
their hooks are called, but for the refusals they can make without reading
outside: `orca` still refuses every `git` worktree under `/orca/workspaces/`.
`status`, `plan` and `clean` print a warning such as `orca: skipped: HOME is not
your real home, and this plugin reads state outside it; it still refuses what
it can tell without reading outside it; set plugins.orca.outsideHome: true in
the config to run it, or name it in --plugin with every other plugin to run
(--plugin runs only those)`, and `plugins` lists each as `not
detected` with the same note, ending `; set plugins.<name>.outsideHome: true in
the config to run it`, since it takes no `--plugin`. When the account's home
cannot be read, the note says `your real home could not be found` and the home
counts as not yours. To run one anyway, name it with `--plugin <name>` on
`status`, `plan` or `clean` (which runs only the plugins named), or set
`plugins.<name>.outsideHome: true` in the config, which `plugins` honours too.
`enabled: true` does not, so a config copied from `config --format json`
keeps them out. Their other objections go with them: in a target outside the
throwaway home, such as a real checkout you run from, a worktree Orca manages
outside its workspaces folder is swept without Orca's refusal of a worktree an
agent works in, so point such a run at folders inside it. A plan made where
they ran is safe to clean there: what they objected to is `blocked`, and what
they own is `gone`, each saying they were skipped. With your real home nothing
changes. The other built-in
plugins and the descriptors delete only in the home folder, the folders the
environment names (`XDG_*`, `VSCODE_APPDATA`, `CLAUDE_CONFIG_DIR`; outside the
home only when it is your real one) and the
targets and their repositories; `jetbrains` reads the application
folders and `vscode` and `cursor` the process table only to keep or refuse
what they find there.

Under a descriptor with variables, one line per variable its folders and locks
use on this OS, built in or declared: its value and the source that gave it,
then each source tried before it and why it gave none. A command that timed out
says so, and the source after it that gave the value is the one named. A
variable no source gave a value has no value; its folders are left out, and the
note says so. The variables come with `detect`'s answer, so a descriptor whose
`detect` threw, timed out, was skipped or was superseded shows none, as does
one whose `onPath` conditions alone leave it undetected. Each line
keeps to itself: a line break in a value is printed as a space. `--format json`
prints the same, one object per plugin: `{ name, source, replaces, enabled,
detected, reason, roots, rootsFailed, selfRoots, note, vars }`, under `plugins`
beside `targets`, `ignore` and `warnings`.

```text
targets: /Users/me/dev
  git    built-in  detected; roots: none, the targets alone
  cargo  built-in  detected; roots: none, the targets alone
  node   built-in  disabled: plugins.node.enabled is false; status, plan or clean with --plugin node runs it anyway (--plugin runs only the plugins it names)
  orca   built-in  detected; roots: none, the targets alone; note: Orca is installed but not running
  go     user      detected; roots: /Users/me/go/pkg/mod (itself too)
    ${GOPATH}      = /Users/me/go  from value (tried env GOPATH: not set)
    ${GOMODCACHE}  = /Users/me/go/pkg/mod  from value (tried env GOMODCACHE: not set; command go env GOMODCACHE: timed out after 5 s)
```

### Exit codes

0 done, declined or nothing to delete; 1 failed against the state found; 2
cannot run as typed; 10 nothing to sweep; 11 `clean` stopped at a failed step.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
