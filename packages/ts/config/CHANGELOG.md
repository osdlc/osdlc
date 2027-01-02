# @osdlc/config

## [0.1.0] - 2027-01-02

First release. The reader of the osdlc config, version 1 of
[its spec](https://github.com/osdlc/osdlc/blob/main/packages/conformance/config/SPEC.md).

- `loadProject` finds and checks `osdlc/project.yaml`, merges one person's
  `osdlc/.local/project.yaml` over it, and gives the project in one shape:
  identity, `data.corpus`, workflows, profiles and tools.
  `checkProjectWithPersonal` does the merge and the check for two parsed files. `findProjectRoot`
  finds the project a folder belongs to.
- `workflowPlan` gives what a workflow runs, with `run` steps followed, and
  `toolFor` gives the tool a project uses for a job. `STANDARD_JOBS` and
  `WORKFLOW_ROLES` list the names the spec publishes.
- `loadPortfolio` and `resolvePortfolio` read `osdlc/portfolio.yaml` and follow
  nested portfolios.
- Every fault is a `ConfigProblem` with one of the spec's kinds.
  `parseProject` and `parsePortfolio` check text without touching the disk.
- A tool mounts its own top-level section with `sections`.
- `@osdlc/config/schemas/project.json` and `portfolio.json` are the files'
  JSON Schemas.
- The `osdlc-config` command checks a project's files, prints a schema, and
  converts an older `sdlc/sdlc.yaml` (`convertLegacy`, `planConversion`,
  `applyConversion`).
