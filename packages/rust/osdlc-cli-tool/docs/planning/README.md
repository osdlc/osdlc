---
last_updated: 2026-12-10
---

# osdlc-cli-tool planning

Why the `osdlc-cli-tool` crate has the shape it has, and the work still open
on it. The [README](../../README.md) says how to use the crate.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there.

## Layout

| Folder                     | Holds                                       | Ids    |
| -------------------------- | ------------------------------------------- | ------ |
| [`decisions/`](decisions/) | Choices that shape the crate, one per topic | `D-nn` |
| [`tasks/`](tasks/)         | Work, open or done                          | `T-nn` |

Ids are numbers in order of writing, zero-padded to two digits so they sort.
They are never reused. Entries link to each other with relative links.

Each entry has a `state`. A decision is `proposed`, `accepted` or
`superseded`. A superseded decision names the one that replaces it. A task is
`open` or `done`.

## Decisions

- [D-01](decisions/D-01-name.md): Name
- [D-02](decisions/D-02-version-line-and-stability.md): Version line and
  stability
- [D-03](decisions/D-03-api-shape.md): The 0.24 API shape

## Open tasks

- [T-05](tasks/T-05-report-test-coverage.md): Report test coverage
- [T-07](tasks/T-07-conformance-with-typescript-twin.md): Share a conformance
  fixture with the TypeScript twin

## Done tasks

- [T-01](tasks/T-01-declare-stability-and-growable-types.md): Declare
  stability tiers and make growable types non_exhaustive
- [T-02](tasks/T-02-schemars-one-point-x.md): Move schemars to 1.x or record
  why not
- [T-03](tasks/T-03-readme-audience-platforms-and-alternatives.md): README:
  audience, when not to use, platforms and alternatives
- [T-04](tasks/T-04-examples-for-help-schema-and-testing.md): Add examples for
  the help, schema and testing items
- [T-06](tasks/T-06-security-policy.md): Add SECURITY.md
- [T-08](tasks/T-08-decision-notes.md): Record the name and API decisions as
  notes
