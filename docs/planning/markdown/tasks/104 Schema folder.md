---
number: 104
title: Schema folder
detail: types move to _schema
status: doing
type: functional
milestone: "[m-spec](../milestones/m-spec.md)"
prs:
  - "[osdlc/osdlc#1228](https://github.com/osdlc/osdlc/pull/1228)"
---

Move type definitions to `_schema/`, one folder per type, as
[D20](../decisions/D20%20Type%20definitions%20live%20in%20a%20_schema%20folder.md) decides.

- Rewrite the spec's Types, Records and Uses sections, and reserve `_schema/`.
- Change type discovery in `@osdlc/corpus-schema`, then `corpus-query`, `corpus-site` and the
  explorer's build script.
- Add a `corpus-schema migrate` command that moves each `<type>/<type>.schema.*` to
  `_schema/<type>/`.
- Move the corpora in this repository and the conformance suite, and rebuild the suite's expected
  results.
- Republish the validator and the profiles. The profile generator in the dev repository writes the
  new layout.

Types below the corpus root, by mirroring the path under `_schema/`, are decided in D20. They are
not part of this task. Until a task adds them, a folder in `_schema/` with no schema file named
after it is an error.

## Done here

- The spec, the validator, `corpus-schema migrate`, the conformance suite and every corpus in this
  repository use `_schema/`.
- `x-abstract: true` for a type with no folder of records, as D20 decides.
- The explorer's build script reads `_schema/`. `corpus-query` and `corpus-site` read types through
  the validator's `loadCorpus`, so only their fixtures moved.

## Left

- The profile generator in the dev repository still writes the old layout. The sdlc profile here
  was moved by `migrate`, so the next regeneration must write `_schema/` and `x-abstract: true`.
- `migrate` does not rewrite a link from one corpus into a nested corpus that also moved. The links
  from this plan's README and `ecosystem-plan.md` into its profile were fixed by hand.
- Types below the corpus root.
