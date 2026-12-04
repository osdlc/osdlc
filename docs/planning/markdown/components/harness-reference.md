---
name: harness-reference
kind: app
language: ts
layer: "[apps](../layers/apps.md)"
states: [present, target]
status: unpublished
repo_present: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_present: packages/corpora/harness-reference
repo_target: "[osdlc/osdlc](../repos/osdlc-osdlc.md)"
path_target: packages/corpora/harness-reference
tasks:
  - "[8 Use npm](../tasks/8%20Use%20npm.md)"
  - "[22 Capture](../tasks/22%20Capture.md)"
  - "[23 Claims profile](../tasks/23%20Claims%20profile.md)"
  - "[26 Adopt claims](../tasks/26%20Adopt%20claims.md)"
  - "[88 Typed corpus access](../tasks/88%20Typed%20corpus%20access.md)"
links:
  - "[osdlc/skillwright#95](https://github.com/osdlc/skillwright/pull/95)"
  - "[osdlc/skillwright#97](https://github.com/osdlc/skillwright/pull/97)"
  - "[osdlc/osdlc#750](https://github.com/osdlc/osdlc/pull/750)"
depends:
  - "[corpus-schema-ts](corpus-schema-ts.md)"
reads:
  - "[harness-beta-corpus](harness-beta-corpus.md)"
edge_notes:
  - edge: depends
    to: "[corpus-schema-ts](corpus-schema-ts.md)"
    note: "The workspace copy of @osdlc/corpus-schema."
---

A cited record of how coding-agent harnesses differ, kept as Markdown corpora, with its validators,
an importer and a compiler for a knowledge file.

## Notes

- Private package. It moved from osdlc/skillwright into osdlc/osdlc
  ([osdlc/osdlc#794](https://github.com/osdlc/osdlc/pull/794)) and validates its corpus with the
  workspace copy of @osdlc/corpus-schema.
- osdlc/skillwright#95 deleted skillwright's own markdown-db copy. The plan still lists that copy,
  and task 8 as not started.
- Its compiled harness-knowledge.json feeds the draft @osdlc/harness-knowledge package
  (osdlc/osdlc#750).
- Target: it uses @osdlc/corpus-profile-claims instead of copies (task 23).
