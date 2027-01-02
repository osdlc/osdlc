# config

The osdlc config: the files that say what a project is, how work is done in
it, and which repositories are managed together. `osdlc/project.yaml` has five
areas (identity, data, workflows, profiles and tools), and
`osdlc/portfolio.yaml` lists a portfolio's members. [SPEC.md](SPEC.md) states
both files, version 1.

| Implementation              | Language   | Directory            |
| --------------------------- | ---------- | -------------------- |
| `@osdlc/config` (reference) | TypeScript | `packages/ts/config` |

## The suite

`suite.json` holds the cases. Each section's `description` says what a case
takes and gives. In `project`, `portfolio` and `portfolio_resolve`, a case that fails carries
the kind of its first problem and holds one fault. The `problems` section, and
a failing `personal` case, give every problem with its path, in order. Message text is not compared, because the
spec does not fix it.

| Section             | Covers                                                           |
| ------------------- | ---------------------------------------------------------------- |
| `project`           | The text of a project file: the project in one shape, or a kind  |
| `workflow_plan`     | What a workflow runs, with `run` steps followed                  |
| `portfolio`         | The text of a portfolio file                                     |
| `portfolio_resolve` | The repositories of a portfolio and of the portfolios it lists   |
| `problems`          | Every problem of a file, with its path, in the spec's order      |
| `personal`          | A project file with one person's file merged over it             |
| `project_path`      | Whether a string is a path that stays inside the project         |
| `repository`        | Whether a string names a repository                              |
| `slug_from_folder`  | The slug of a project whose file sets none                       |

To add a case, write its `name` and `input` by hand in `suite.json`, then run

```sh
pnpm --filter @osdlc/config conformance:write
```

to write its `expect` or `error`. Never write those by hand.

Reading the files from disk is left out of the suite: finding the project
root and the two files. `@osdlc/config`'s own tests cover it, and SPEC.md
states the rules. The `personal` section takes the two files as text.
