---
"@osdlc/cli-tool": minor
---

**Breaking:** Security: `./devlink` runs the installed copy by default. The project layer, which hands an installed command off to the copy in the `node_modules` of the project you stand in, is on only when the spec sets `projectLayer: true`. It used to be on for every spec with a `packageName`, so a cloned repository could choose the code that ran.

- To keep the old behaviour, set `projectLayer: true` in the spec. Do that only for a tool that people run in projects they trust. `<NAME>_PROJECT=0` still turns the layer off for a shell.
- With the layer off, `dev status` leaves out its `project:` line and gives `project.install` as `null` in `--json`, `dev --help` does not list the layer, and a project that lists the package without installing it gets no hint.
- `dev link`, `<NAME>_HOME`, `npx`, `pnpm exec` and package scripts work as before.
