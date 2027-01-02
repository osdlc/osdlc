# Reading a project

How a tool uses `@osdlc/config` to follow a project's own rules. The
[README](../../README.md) lists every feature. This page walks through the
three things a tool does most.

## Find the project and load it

A tool is started somewhere inside a repository. The project it belongs to is
the nearest folder, from there upward, that holds `osdlc/project.yaml`.

```ts
import { ConfigProblemsError, findProjectRoot, loadProject } from '@osdlc/config'

const root = findProjectRoot(process.cwd())
if (root === null) {
  // No project file. Work from your own defaults, or say so and stop.
}

try {
  const { project, corpusPath } = loadProject(root)
} catch (e) {
  if (e instanceof ConfigProblemsError) {
    console.error(e.message) // every problem, one per line
    process.exitCode = e.exitCode // 14
  } else throw e
}
```

A project inside another project is its own project, so a package folder with
its own `osdlc/project.yaml` is found before the repository's.

`loadProject` also works on a folder with no project file. Every key has a
default, so the result is a project with no workflows, no tools, the corpus at
`osdlc/corpus`, and a slug from the folder's name.

## Run a workflow by its role

`setup`, `check`, `test`, `build` and `deploy` are roles: a tool runs one
without knowing the project. This package returns what to run and runs
nothing itself.

```ts
import { workflowPlan } from '@osdlc/config'

const plan = workflowPlan(project, 'check')
if (plan === null) {
  // The project declares no `check`.
} else {
  for (const step of plan) {
    if ('command' in step) {
      // Run step.command in a shell, with the project root as the working folder.
    } else {
      // Run the task step.task with the project's task runner.
    }
  }
}
```

A workflow that lists its steps may hold `run: <name>`, which runs another
workflow at that point. The plan has those already followed, so it holds only
commands and tasks. A workflow written `task: root:check` gives one task step.
Which runner that means is `toolFor(project, 'task-runner')`, or the one found
in the repository when the project declares none.

A command comes from a file in the repository. Run it only in a repository
you trust, as you would its `package.json` scripts.

## Reach for the project's tool

A skill written for a job works in any project when it asks which tool does
the job, and does not name one.

```ts
import { toolFor } from '@osdlc/config'

const search = toolFor(project, 'code-search')
if (search === null) {
  // Not declared. Use what you find on the machine.
} else {
  search.use // ['dossier', 'ripgrep']: try each in order
  search.skill // the skill that teaches an agent to use it, or null
  search.docs // its documentation, or null
  search.command // how to start it when that is not its name, or null
}
```

An entry is guidance unless your tool has an adapter for the tool it names.
`STANDARD_JOBS` lists the job names the spec publishes. A project may add its
own.

A person may prefer another tool on their machine. They write it in
`osdlc/.local/project.yaml`, which is not committed, and `loadProject` has
already merged it, so your tool does nothing more.
