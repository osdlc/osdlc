---
number: 104
title: Schema folder
detail: types move to _schema
status: todo
type: functional
milestone: "[m-spec](../milestones/m-spec.md)"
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

Types below the corpus root, by mirroring the path under `_schema/`, are decided in D20. They may
be done in this task or in one that follows it.
