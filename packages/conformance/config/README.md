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
takes and gives. A case that fails carries the kind of its first problem and
holds one fault, so the order in which a reader finds faults does not matter.
Message text is not compared, because the spec does not fix it.

| Section             | Covers                                                           |
| ------------------- | ---------------------------------------------------------------- |
| `project`           | The text of a project file: the project in one shape, or a kind  |
| `workflow_plan`     | What a workflow runs, with `run` steps followed                  |
| `portfolio`         | The text of a portfolio file                                     |
| `portfolio_resolve` | The repositories of a portfolio and of the portfolios it lists   |
| `project_path`      | Whether a string is a path that stays inside the project         |
| `repository`        | Whether a string names a repository                              |
| `slug_from_folder`  | The slug of a project whose file sets none                       |

To add a case, write its `name` and `input` by hand in `suite.json`, then run

```sh
pnpm --filter @osdlc/config conformance:write
```

to write its `expect` or `error`. Never write those by hand.

Reading the files from disk is left out of the suite: finding the project
root, and merging the personal file `osdlc/.local/project.yaml` over the
project file. `@osdlc/config`'s own tests cover them, and SPEC.md states the
rules.
