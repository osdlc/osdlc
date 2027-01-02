# `@osdlc/config`

Reads the osdlc config: the files that say what a project is, how work is
done in it, and which repositories are managed together.

A tool, a skill or an agent that works in a project needs a few facts about
it: where its written records are, how to set it up and check it, and which
tool it uses for a job such as code search. `osdlc/project.yaml` holds them,
in a format that no one tool owns. This package finds the file, checks it
against the [osdlc config spec](https://github.com/osdlc/osdlc/blob/main/packages/conformance/config/SPEC.md)
and gives it back in one shape. It also reads `osdlc/portfolio.yaml`, which
lists the repositories of a portfolio.

It is for a tool that runs inside a project and wants the project's own
answers, not its own guesses.

When not to use it:

- You want your own tool's config file, with your own keys. Build it on
  [`@osdlc/config-layers`](https://www.npmjs.com/package/@osdlc/config-layers),
  which this package is built on.
- You want the folders that hold a person's checkouts. That is
  `repositories.yaml`, which
  [`@osdlc/ecosystem`](https://www.npmjs.com/package/@osdlc/ecosystem) reads.
- You want gates, merge rules or review rules. Each belongs to the tool that
  enforces it, and the project file holds none.

## Install

```sh
npm install @osdlc/config
```

`pnpm add @osdlc/config` and `yarn add @osdlc/config` work too.

ESM only. Node.js 22 or later.

## Quick start

`osdlc/project.yaml`, at the root of a repository:

```yaml
version: 1
slug: dev
data:
  corpus:
    path: osdlc/corpus
    elsewhere:
      work_item: github
workflows:
  setup:
    - bun install --frozen-lockfile
    - run: build-cli
  build-cli:
    - bash scripts/build.sh
tools:
  code-search: [dossier, ripgrep]
  code-graph:
    use: dossier
    skill: dossier
```

<!-- snippet: quick-start -->

```ts
import { findProjectRoot, loadProject, toolFor, workflowPlan } from '@osdlc/config'

const root = findProjectRoot(process.cwd())
if (root === null) throw new Error('not inside an osdlc project')

const { project, corpusPath } = loadProject(root)

project.slug // 'dev'
corpusPath // '<root>/osdlc/corpus'
project.data.corpus.elsewhere // { work_item: 'github' }

toolFor(project, 'code-search')?.use // ['dossier', 'ripgrep']
toolFor(project, 'code-graph')?.skill // 'dossier'
toolFor(project, 'tracker') // null: the project declares none

workflowPlan(project, 'setup')
// [{ command: 'bun install --frozen-lockfile' }, { command: 'bash scripts/build.sh' }]
```

The snippet runs as `examples/readme.test.ts`.

## The project file

Every key is optional, so an empty file is a valid project. The file has five
areas:

| Area      | Keys                                     | Holds                                                                 |
| --------- | ---------------------------------------- | --------------------------------------------------------------------- |
| Identity  | `version`, `slug`, `description`, `links` | The project's name and where its pages are                            |
| Data      | `data.corpus`                            | Where the written records live, and which kinds are kept elsewhere    |
| Workflows | `workflows`                              | Named lists of commands; `setup`, `check`, `test`, `build`, `deploy` are roles |
| Profiles  | `profiles`                               | Named agent set-ups                                                   |
| Tools     | `tools`                                  | Which tool does each job                                              |

`loadProject(root)` gives a `Project` with every default filled and every
entry in one shape:

- A workflow is `{ steps }`, each step `{ command }` or `{ run }`, or it is
  `{ task }` when it points to a task in the task runner.
  `workflowPlan(project, name)` gives what it runs in order, with each `run`
  step replaced by that workflow's own plan.
- A tool entry may be written as a name, a list or a mapping, and always
  reads back as `{ use: string[], docs, skill, command }`.
  `toolFor(project, job)` gives it, or `null`. `STANDARD_JOBS` lists the
  twelve job names the spec publishes, and `WORKFLOW_ROLES` the five roles.
- `slug` is the file's, or comes from the root folder's name.

Paths in the file start at the project root, and `resolveProjectPath(root,
path)` turns one into a path on disk.

## One person's settings

`osdlc/.local/project.yaml` is not committed. `loadProject` merges it over the
project file before checking: mappings merge key by key, and a list is
replaced whole. It may set `workflows`, `profiles`, `tools` and `x-` keys, so a
person can prefer another search tool. It cannot change what the project is:
`slug`, `description`, `links` or `data` in it is refused, and so is a mounted
section that does not list the `local` layer.
`checkProjectWithPersonal(project, personal)` is the same merge and check for
two parsed files.

`OSDLC_PROJECT_FILE` names another project file to read in place of the pair.
Pass `env: {}` to ignore it, as a test does.

## Problems

A file that does not follow the spec, or cannot be read, makes `loadProject`
and `loadPortfolio` throw `ConfigProblemsError`. It carries every problem found, each with a
`kind`, the dotted `path` of the key and a `message`, and `exitCode` 14.

<!-- snippet: problems -->

```ts
import { parseProject } from '@osdlc/config'

const checked = parseProject('slug: My_Repo\ndata:\n  corpus:\n    path: ../records\n')
if (!checked.ok) {
  checked.problems.map((p) => `${p.kind} at ${p.path}`)
  // ['invalid_name at slug', 'invalid_path at data.corpus.path']
}
```

`parseProject(text)` and `parsePortfolio(text)` check text and touch no disk.
The kinds are the spec's (`PROBLEM_KINDS`), so a reader in another language
reports the same kind for the same fault.

## A tool's own section

The project file says which tool does a job. The tool's settings belong to the
tool, which may keep them as a top-level key of the file. Define the section
with `defineConfigSection` from `@osdlc/config-layers` and pass it in: the
reader checks it beside the spec's sections and returns its value.

<!-- snippet: sections -->

```ts
import { defineConfigSection } from '@osdlc/config-layers'
import { loadProject } from '@osdlc/config'
import { z } from 'zod'

const reviewSection = defineConfigSection({
  key: 'review',
  schema: z.strictObject({ passes: z.number().int().min(1).default(3) }).default({ passes: 3 }),
  meta: {
    category: 'work',
    consumers: ['src/review.ts#run'],
    enforcement: 'read',
    layers: ['project', 'local'],
    applies_via: 'read',
    runs_in: ['cli'],
  },
})

const loaded = loadProject(root, { sections: [reviewSection] })
loaded.sections['review'] // { passes: 3 }, or what the file's `review:` key sets
loaded.unknownKeys // top-level keys no section here owns
```

A top-level key that no section owns is listed in `unknownKeys`, since a tool
this caller does not know may own it. A host that mounts every section passes
`unknownTopLevel: 'reject'` to refuse it. A key that starts with `x-` is
never read and never reported.

## The portfolio file

`osdlc/portfolio.yaml` lists the repositories managed together. A member is a
repository, written `host/owner/name`, or another portfolio.

<!-- snippet: portfolio -->

```ts
import { loadPortfolio, resolvePortfolio } from '@osdlc/config'

const portfolio = loadPortfolio(root) // null when the repository has none
if (portfolio !== null) {
  const resolved = resolvePortfolio(portfolio, (repo) => portfolioOf(repo))
  // { ok: true, value: [{ repo: 'github.com/osdlc/osdlc', exclude: [], via: [] }, ...] }
}
```

`resolvePortfolio` follows nested portfolios and refuses a loop. It takes a
function that gives the portfolio a repository holds, because finding a
checkout is not this package's job: `@osdlc/ecosystem` does that.

## JSON Schemas

`@osdlc/config/schemas/project.json` and `@osdlc/config/schemas/portfolio.json`
are the two files' JSON Schemas, generated from the schemas the reader checks
with. Point an editor at one for completion:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/osdlc/osdlc/main/packages/ts/config/schemas/project.json
```

A JSON Schema cannot state the checks between entries, such as a `run` step
that names a missing workflow, or that an address parses as a URL. The reader
checks both. The patterns are ECMAScript regular expressions in Unicode mode.

## The command

```sh
osdlc-config check [dir]              # check osdlc/project.yaml and osdlc/portfolio.yaml
osdlc-config convert [dir] [--write]  # turn sdlc/sdlc.yaml into osdlc/project.yaml
osdlc-config schema project|portfolio # print a file's JSON Schema
```

`check` exits 14 when a file has problems.

## Converting an older `sdlc.yaml`

Nothing reads the older `sdlc/sdlc.yaml` or its keys, so a repository is
converted once. `osdlc-config convert` prints what it would do, and with
`--write` does it:

- writes `osdlc/project.yaml` from `slug`, `workflows`, `profiles`,
  `tracker.kind` and `code_host.override`;
- moves the records folder (`entities`, by default `sdlc/entities`) to
  `osdlc/corpus`;
- adds `osdlc/.local/` and `osdlc/.cache/` to `.gitignore`;
- lists every other setting with the tool or place that owns it now.

It refuses, and writes nothing, when the records folder is outside the
repository or holds the old file, and when a target exists already. It leaves
the old file where it is, since those other settings still have to
move to their owners by hand. `convertLegacy`, `planConversion` and
`applyConversion` are the same steps as functions. The
[guide](docs/guide/converting.md) walks through one.

## Stability

0.x. Every export is experimental and may change in a minor release while the
first tools adopt it. The file format is versioned apart from the package: it
is the `version` in a file, and `SPEC_VERSION` is the one this package reads.

## Runtimes and platforms

Node.js 22 or later, on Linux and macOS. `node:` APIs only. Dependencies:
`@osdlc/config-layers` and `zod`.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
