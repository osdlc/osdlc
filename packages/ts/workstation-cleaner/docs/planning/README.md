# workstation-cleaner planning

Why `@osdlc/workstation-cleaner` has the shape it has. The [README](../../README.md)
says how to use the package. This folder says why.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there.

## Layout

| Folder                     | Holds                                          | Ids            |
| -------------------------- | ---------------------------------------------- | -------------- |
| [`decisions/`](decisions/) | Choices that shape the package, for any reader | none, by topic |
| [`backlog/`](backlog/)     | Ideas not yet scheduled                        | `B-nnnn`       |

Backlog ids are numbers in order of writing, zero-padded to four digits so
they sort. They are never reused. A decision note is named by its topic and
written for a reader outside the project, with no internal ids. Each has a
`state`: `accepted` or `superseded`.

How the package is built today is in [how-it-works.md](../guide/how-it-works.md).

## Decisions

- [plugin-model](decisions/plugin-model.md): cleanup is a flat set of
  plugins under one core
- [attended-only](decisions/attended-only.md): it runs only when a person
  runs it
- [name](decisions/name.md): the package is `@osdlc/workstation-cleaner`

## Backlog

- [B-0001](backlog/B-0001-unattended-cleaning.md): Bring back unattended
  cleaning, profiles and the claude-code plugin
- [B-0002](backlog/B-0002-root-only-stores.md): Clean stores that only root
  can clean
- [B-0003](backlog/B-0003-version-aware-cache-pruning.md): Prune package
  caches by version, keeping what lockfiles use
