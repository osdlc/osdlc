# config planning

Why `@osdlc/config` has the shape it has. The [README](../../README.md) says
how to use the package and the [guide](../guide/reading-a-project.md) shows it
in use. This folder says why.

The file format is not decided here. It is stated in the
[osdlc config spec](../../../../conformance/config/SPEC.md), which has its own
version and its own [conformance cases](../../../../conformance/config/README.md),
so a reader in another language follows the same rules. Its last section says
why the format has the shape it has.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there.

## Choices the package makes

- **A reader, not a host.** The package returns what a project says and runs
  nothing: no commands, no git, no network. A tool that runs a workflow does
  the running, and decides whether it trusts the repository.
- **Built on `@osdlc/config-layers`.** Finding the file, the YAML rules, the
  merge of the personal file and the section type are that package's. A tool
  that keeps its settings in the project file defines a section the same way
  the spec's own five are defined.
- **One schema for checking and for the JSON Schema files.** The zod schemas
  in `src/sections.ts` have no transforms, so `schemas/*.json` are generated
  from them and a test fails when they are stale.
- **Fixed problem kinds.** zod's own error for a value with several forms
  depends on zod. `src/issues.ts` turns every fault into one of the spec's
  kinds, so the suite can compare them across languages.
- **Unknown top-level keys are reported, not refused, by default.** One reader
  cannot know every tool that keeps a section in the file. A host that mounts
  every section passes `unknownTopLevel: 'reject'`.
- **The converter ships in the package for now.** Every repository is
  converted once. When none has an `sdlc.yaml` left, `src/convert.ts` and the
  `convert` command are removed.
- **A hand-written command.** `osdlc-config` has three subcommands and no
  options beyond `--write`, so it parses its own arguments.

## Not yet

- A Rust reader, `osdlc-config`. The suite is written so one can be added.
- The contents of `osdlc/project.scan.yaml`.
- Sections that are emitted to, or reflected from, another tool's file.
