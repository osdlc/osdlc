---
title: Writing a plugin
description: Write a workstation-cleaner plugin with the plugin entry, test it with the contract suite, and publish it.
---

A plugin is one package that exports one `definePlugin` value. It proposes
candidates (things that could be deleted), may object to any candidate, and
deletes its own. The core decides what runs and checks everything again before
it runs. The [README](../../README.md) describes the phases and the rules; this
guide is how to write, test and publish a plugin of your own.
[`examples/podman-plugin`](../../examples/podman-plugin/README.md) is a whole
plugin package written this way: ref candidates, `costDescription: 'lost'`,
and tests on a fake runner.

A plugin's code uses two entries of `@osdlc/workstation-cleaner`, and no other:

| Entry | Holds |
| --- | --- |
| `@osdlc/workstation-cleaner/plugin` | `definePlugin`, `PLUGIN_API`, the contract's types, the kit (`pluginKit`, `idleHoursSetting`, `idleHoursOr`, `commandHasName`, `coveredBy`, `present` and their types), the defaults and limits (`DEFAULT_IDLE_HOURS`, `MEASURE_BUDGET_MS`, `RUN_LIMIT_MS`), the contract's lists (`COST_DESCRIPTIONS`, `DELETE_OUTCOMES`, `HOOKS`, `LEVELS`), `CommandFailed` (what `kit.run` throws with `check: true`), `containedIn`, `FatalRun`, the explanation helpers (`CORE_LEGEND`, the core's own legend; `fromLegend` and `withTodo`, which build an `Explanation` from a `Legend`; `legendEntry`, which also fills each `<name>` in a todo's flag, shell-quoted; `shellQuote`, for any id or path put into a flag; `ExplainedError`, an error that carries one; and the types `Explanation`, `Legend` and `TodoItem`), and `z`. |
| `@osdlc/workstation-cleaner/testing` | `fakeContext`, `fakeRunner`, `tempHome` and `contractSuite`, for the plugin's own tests. |

Its tests may also import `survey`, `plan` and `clean`, with their types
`RunCtx` and `Survey`, from the main entry, `@osdlc/workstation-cleaner`, to run it
through the core, and `HOOK_LIMIT_MS`, to hold a time limit under the hook's,
as the example's do. The plugin's own code never does.

## The package

```json
{
  "name": "workstation-cleaner-scratch",
  "type": "module",
  "exports": "./dist/index.js",
  "peerDependencies": { "@osdlc/workstation-cleaner": "^0.12.0" },
  "devDependencies": { "@osdlc/workstation-cleaner": "^0.12.0" }
}
```

- The plugin entry first ships in 0.5.0; an earlier workstation-cleaner has no
  `@osdlc/workstation-cleaner/plugin`. The first release on npm is 0.10.0.
- ESM only, like workstation-cleaner.
- `@osdlc/workstation-cleaner` is a peer dependency, so the plugin runs on the copy
  the command line has, with the same kit and the same checks.
- Do not depend on zod yourself. Use the `z` the plugin entry re-exports, so
  your settings schema is built with the zod the core validates it with.

## Writing it

This plugin cleans the folders under `~/.scratch` that have sat idle:

```ts
import { readdirSync, statSync, type Dirent } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import {
  PLUGIN_API,
  coveredBy,
  definePlugin,
  idleHoursOr,
  idleHoursSetting,
  z,
  type Candidate,
  type Idle,
} from '@osdlc/workstation-cleaner/plugin'

export default definePlugin({
  name: 'scratch',
  api: PLUGIN_API,
  settings: z.object({ dir: z.string().optional(), idleHours: idleHoursSetting }),
  create({ settings, env, kit }) {
    const root = settings.dir ?? join(env.HOME ?? '', '.scratch')
    const idleHours = idleHoursOr(settings.idleHours)
    return {
      name: 'scratch',
      detect() {
        // The core refuses a relative root, so say why the plugin does not run.
        if (!isAbsolute(root)) return { active: false, note: `${root} is not absolute` }
        try {
          return statSync(root, { throwIfNoEntry: false })?.isDirectory() === true
        } catch (err) {
          return { active: false, note: `${root} cannot be read: ${(err as Error).message}` }
        }
      },
      roots: () => [root],
      discover(ctx) {
        let entries: Dirent[]
        try {
          entries = readdirSync(root, { withFileTypes: true })
        } catch (err) {
          // Removed since detect: nothing left to propose.
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
          throw err
        }
        return entries
          .filter((e) => e.isDirectory())
          .flatMap((e): Candidate[] => {
            const path = join(root, e.name)
            // The core leaves out an ignored folder, so do not measure it.
            if (coveredBy(path, ctx.ignore ?? []) !== undefined) return []
            let idle: Idle
            try {
              idle = kit.idle(path)
            } catch {
              // A folder it cannot read: leave it out, and keep the others.
              return []
            }
            if (idle.unmeasured) {
              return [
                kit.candidate({
                  kind: 'scratch',
                  path,
                  why: 'too big to measure',
                  costDescription: 'rebuild',
                  unmeasured: true,
                }),
              ]
            }
            // No files yet: just made, or still being written, so not idle.
            if (idle.hours === null || idle.hours < idleHours) return []
            return [
              kit.candidate({
                kind: 'scratch',
                path,
                why: `idle ${Math.floor(idle.hours)} hours`,
                costDescription: 'rebuild',
              }),
            ]
          })
      },
      delete(c, ctx) {
        if (c.path === undefined) throw new Error(`scratch: ${c.id} is not a folder`)
        return kit.remove(c.path, ctx)
      },
    }
  },
})
```

What it relies on:

- **`definePlugin`** ties the plugin `create` returns to the kit it was given.
  The core binds that kit, each run, to the plugin's `roots`, the run's targets
  and their linked worktrees. So `kit.remove(path)` needs no roots, and a kit
  no run has bound removes nothing.
- **`api`** is `PLUGIN_API`, the plugin API this workstation-cleaner supports. It
  changes only with a major release.
- **`settings`** is the schema of the plugin's settings. `create` gets them
  validated, with their defaults filled in, from the plugin's entry in the
  config's `plugins`, which also names its package (see
  [Publishing it](#publishing-it)). There the core adds its own `enabled` key,
  refuses a key the schema does not have, and applies the inheritance below. A
  program that builds the plugin itself gets none of that, and validates them
  as `scratch.settings.parse(raw)`, as the test below does.
- **`idleHoursSetting`**, declared under the key `idleHours`, takes the
  config's top-level `idleHours` when the plugin's entry sets none.
  Parsed by your own program it stays unset when not given, so read it with
  `idleHoursOr`, which falls back to `DEFAULT_IDLE_HOURS`, as this plugin does.
- **`env`** is the environment the plugin is given: the command line's, or
  whatever the program that builds it passes.
- **`kit.candidate`** fills in the id (`<kind>:<path>` or `<kind>:<ref>`) and
  the owner.
- **`detect`** answers `true`, `false`, or `{ active, note }` (`Detection`).
  A survey keeps the note in `notes` under the plugin's name, whether it runs
  or not, and `status`, `plan` and `clean` print it as a warning, so write it
  for the person reading every run. The
  core refuses a root that is not an absolute path, so this plugin does not
  run, and says why, when `dir` is relative (`~` is not expanded) or `HOME` is
  unset, or the root cannot be read; nor when the root is not a folder.
  `ctx.targetsGiven` says whether the person gave targets or the run fell
  back to the current folder.
- **`ctx.warn?.(text)`**, in `discover`, adds a warning to the run for what the
  list of candidates cannot say, such as a search that stopped early.
- **`readsOutsideHome: true`** marks a plugin that reads or changes state
  outside the home folder that a throwaway `HOME` does not move, such as a
  daemon's or a running app's; set it on the definition too, which adds the
  `outsideHome` setting. When the run's home is not the account's own, the
  core leaves it out with a note and calls none of its hooks but
  `objectOffline`, unless the person names it with `--plugin <name>` or sets
  `plugins.<name>.outsideHome: true`. `objectOffline(all, ctx)` makes the
  objections it can without reading outside the home folder, such as refusing
  another plugin's candidates it would guard; one that objects only to its own
  candidates needs none.
  A test of such a plugin, `contractSuite` included, names it in the context's
  `outsideHome` (`{ outsideHome: ['<name>'] }`), since a test's `HOME` is not
  the account's. This plugin reads only its own folder, so it leaves the field
  out.
- **`discover`** skips the folders `ctx.ignore` covers. `kit.idle` throws on
  a folder it cannot read, since what it hides may be recent, so the plugin
  leaves that folder out and still proposes the others. A root removed since
  `detect` holds nothing to propose; another error reading it is thrown, and
  the core prints it as a warning.

The rules every plugin keeps:

- **Paths and refs.** A candidate is a path, a folder its owner deletes, or a
  ref, a thing deleted by name with no folder of its own. A path must sit
  strictly inside the plugin's `roots`, a target or a linked worktree of one,
  or be one of its roots declared `{ path, self: true }` (`Root`); the core
  refuses it otherwise (`outside-roots`) and checks again right before
  `delete`. The core leaves out a root that is `/`, is or holds home, is a
  personal folder such as `~/Documents`, is or holds a target or a checkout,
  and a self root that is a symlink. It leaves out a `scope` answer that is
  `/`, is or holds home, or is a personal folder.
- **Delete with `kit.remove`.** Never remove a folder yourself. `kit.remove`
  checks the path is still inside the bounds by its real path, makes
  read-only files writable, removes the folder and returns the receipt
  sentence. `kit.removeFolder` does the same and returns
  `{ text, outcome, freed }`, which `delete` may return in place of the
  sentence so the results can say what was freed (see the README's "What a
  delete came to"). `delete` acts on `c.path` alone, or on `c.ref` alone for a ref.
- **Plain JSON.** Candidates and objections go into a plan file, so they hold
  only what JSON keeps.
- **Evidence.** Put in `evidence` what your objections and your judgement
  rest on. The core surveys again before it deletes, and a candidate whose
  evidence moved is dropped as `changed`. Leave out what `kit.idle` or
  `kit.size` measured: it can be unmeasured in one survey and measured in the
  next. The re-check discovers again, so a folder of the example that is no
  longer idle is dropped as `gone`.
- **Ignored paths.** The core leaves out a candidate in an ignored path. A plugin
  that walks folders itself skips those `coveredBy(path, ctx.ignore ?? [])`
  finds, so it does not measure what is left out.
- **What deleting costs.** `costDescription` is `none` (nothing anyone
  would miss: unused, or belonging to something already gone), `re-download`,
  `rebuild` or `lost`. Of the cost labels, only `lost` holds: a `lost` candidate is held for review and needs
  `--allow discard-user-data`.
- **Time.** Each hook has a time limit. Pass `ctx.signal` to whatever it waits
  on, and to `kit.run`. Throw `FatalRun` to stop the whole run, not only one
  candidate.

The [README](../../README.md#the-plugin-kit) lists every kit helper and the hooks
in the order the core calls them.

## Testing it

Build the plugin as the core does, with a kit of its own, and run the contract
suite on a fixture where it finds something:

```ts
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { pluginKit } from '@osdlc/workstation-cleaner/plugin'
import { contractSuite, tempHome } from '@osdlc/workstation-cleaner/testing'
import { expect, test } from 'vitest'

import scratch from '../src/index.js'

test('scratch keeps the contract', async () => {
  const home = tempHome()
  try {
    mkdirSync(join(home.home, '.scratch', 'build-1'), { recursive: true })
    writeFileSync(join(home.home, '.scratch', 'build-1', 'out.bin'), 'x')
    const plugin = scratch.create({
      settings: scratch.settings.parse({ idleHours: 0 }),
      env: home.env,
      kit: pluginKit(scratch.name, { env: home.env }),
    })
    expect(await contractSuite(plugin, { cwd: home.home })).toEqual([])
  } finally {
    home.cleanup()
  }
})
```

- `contractSuite` surveys the plugin twice. It checks that the survey warns of
  nothing, that every path is inside the bounds, that ids and evidence are the
  same both times, that everything survives JSON, and that `delete` refuses a
  folder moved outside the bounds. It returns one line per broken rule.
- A plugin's `delete` that calls `kit.remove`, called on its own before any
  survey, throws: the kit is not bound to a run. Test deleting through
  `contractSuite`.
- If your `delete` checks things of its own before `kit.remove`, the suite's
  outside folder may be refused there and never reach `kit.remove`. Test that
  refusal too.
- For a plugin that runs programs, `fakeRunner({ program: answers })` gives
  the kit fake programs: spread it into `pluginKit`'s options, and read
  `calls` to see what ran.
- `fakeContext(over)` is a hook's context, for calling one hook directly.

## Publishing it

- Give it a `name` no built-in plugin has (`git`, `cargo`, `node`, `vscode`,
  `cursor`, `orca`, `docker`, `ollama`, `agent-history`, `jetbrains` and
  `toolchains` are taken). One that a shipped descriptor has, such as `npm`,
  replaces that descriptor.
- Build it to JavaScript with its type declarations, and publish it as an
  ESM package with `@osdlc/workstation-cleaner` as a peer dependency.
- Install it where workstation-cleaner looks: a `node_modules` folder workstation-cleaner
  itself resolves from, or the global npm prefix's. Then name it in the config
  under its plugin `name`:
  `"plugins": { "scratch": { "package": "workstation-cleaner-scratch" } }`. The
  loader checks that the default export is a `definePlugin` value with that
  `name` and `api: PLUGIN_API`, and that `create` returns a plugin of the same
  name, with a `detect` hook and functions for its other hooks, built on the
  kit it was given. A plugin built with a second copy of
  `@osdlc/workstation-cleaner` fails that last check, so the package must use the copy
  the command line runs.
