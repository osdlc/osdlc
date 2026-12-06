---
title: Type definitions live in a _schema folder
status: decided
decided: "2026-12-05"
---

Type definitions live in a `_schema/` folder at the corpus root, one folder per type. A type's
records stay where they are. This replaces the rule that a type's schema file sits inside the folder
that holds its records.

```text
team-rules/
├── team-rules.corpus-schema.md
├── _schema/
│   ├── tasks/
│   │   └── tasks.schema.md         the type "tasks"
│   └── event/
│       └── event.schema.yaml       a type with no records of its own: x-abstract: true
└── tasks/                          records of "tasks": the folder has the type's name
    └── T-0001.md
```

## The rules

- `_schema/` at the corpus root is reserved, as `_references/` is. A validator finds no records in
  it.
- A folder directly in `_schema/` that holds a schema file named after it, `<name>.schema.md`,
  `.yaml` or `.json`, defines the type `<name>`. The schema file keeps today's name and content, so
  moving a corpus to this layout moves files and edits none.
- The type's folder may hold other files that describe the type. Later decisions say which: a body
  contract ([D21](D21%20markdown-contract%20splits%20into%20a%20body%20contract%20and%20a%20document%20contract.md)),
  and file rules ([task 103](../tasks/103%20File%20contracts.md)).
- **A folder gets its type by name.** The folder `tasks/` at the corpus root holds the records of
  the type `tasks`. There are no match rules and no patterns. A record's type still follows from
  its path alone.
- A type with no folder of its name has no records: it is a base type that others extend, or a
  shared schema. It says so with `x-abstract: true` at the root of its schema. Any other type
  with no folder of its name is an error, and so is a folder whose type says `x-abstract: true`.
  See "A rename that goes unnoticed" below.
- A folder at the corpus root with no type of its name is narrative, as now.
- Type names, `x-ref`, `x-extends`, `uses`, prefixes and identity (`...#tasks`) do not change.
  `uses` still gives a local folder a parent's type, with nothing in `_schema/`.

## Why

- **The folder was never the unit that moves.** The spec said the schema sits in its folder "so
  that the folder carries its own rules when it moves". A schema that holds `x-ref: decisions` or
  `x-extends: plan/tasks` names things outside its folder, and a folder that `uses` a parent type
  holds no schema at all. The corpus is the unit that moves.
- **A type is becoming more than one file.** A schema, a body contract, and later file rules. In
  a folder of records each extra file collides with the records: a `.yaml` contract there would be
  read as a record.
- **A type with no records needs no empty folder.** A profile is today a set of folders that each
  hold one file.
- **One place is easier to explain than two.** The
  [comparison with mdbase](../mdbase-comparison.md) recommended keeping the schema in the folder
  and adding a second place for types with no folder. This decision replaces that.

## Why the name `_schema`

The folder holds the corpus's schema: its types, and also things that are not types of record,
such as shared schemas and body contracts. `_types` would name only part of it. It also matches
the spec's name, corpus-schema, and the root file's suffix. mdbase uses `_types/`. Its files have
another format, so sharing the name would gain nothing.

## What it costs

- Every corpus moves its schema files. In this repository that is 50 files in about 14 corpora,
  and 138 in the conformance suite, whose expected results name those paths.
- The published packages change layout: `@osdlc/corpus-schema` and the sdlc and claims profiles.
  Corpora outside this repository move too. A `corpus-schema migrate` command does the move.
- A person who opens a folder of records no longer finds its rules there. A type folder's README
  can link to its type.
- A type and its records are joined only by a name in two places. Renaming or moving a records
  folder means doing the same under `_schema/`. See the open point below on a rename that goes
  unnoticed.
- A records folder copied on its own no longer carries its schema.
- The spec's Types, Records and Uses sections are rewritten. Several rules go: that a schema file
  is not a record, that a schema below the root is an error, and that a used type's folder holds
  no schema.

The Rust validator is not started, so no second implementation has to change.

## Types below the root

`_schema/` mirrors the corpus. A type's records may sit below the corpus root, and the type's
folder sits at the same path under `_schema/`:

```text
_schema/research/claims/claims.schema.md    types the folder research/claims/
```

- `_schema/research/` holds no schema file, so it is a grouping folder and not a type.
- The type's name is the last part, `claims`, and it stays unique in the corpus. A name holds no
  `/`, because `<prefix>/<type>` already uses it for the namespace.
- Binding is still by name: the path under `_schema/` is the path of the records.

The rule is decided. It may land after the move to `_schema/` itself
([task 104](../tasks/104%20Schema%20folder.md)). Until it does, a folder in `_schema/` that holds no
schema file is an error, so the layout stays free for it.

Left open: whether a type's folder may sit inside another type's folder, such as `events/meals/`
for a type `meals` that extends `events`. Today every record below `events/` is an `events`
record.

## A rename that goes unnoticed

Before this decision, renaming `tasks/` to `task/` was an error, because the schema file inside
was named after the folder. After it, `task/` matches no type, so it is narrative and its records
are not checked. Without a further rule nothing would fail.

Decided: a type with no records says so, with `x-abstract: true` at the root of its schema. Any
other type with no folder of its name is an error. This costs one line in each base type and
shared schema, and every type of a profile takes it.

- `x-abstract` is about one corpus. A corpus that extends or uses an abstract type holds records
  of its own type as usual.
- Git keeps no empty folder. A type that has no records yet takes `x-abstract: true` until its
  first record, or its folder holds a file that is not a record, such as `.gitkeep`.

The weaker choice was for strict mode alone to report a type that has no folder and that nothing
extends or uses. It was not taken, because the failure it guards against is silent.

## Words

The spec keeps "type folder" for the folder that holds a type's records, `tasks/`. The folder
that defines the type is its folder in `_schema/`, `_schema/tasks/`.

## `_schema/` and `_references/` stay apart

`_schema/` and `_references/` are two folders at the corpus root. They are not nested under one
reserved folder.

- Records link into `_references/` by path, and people write those links by hand. A deeper folder
  makes every such link longer, and moving it breaks every link that exists.
- The two have different owners. People write `_schema/`. The `sync` command writes
  `_references/` and deletes what it did not write there.

## Not decided here

- One type for several folders, and any match rule. Not needed yet.
- How a type names its body contract. See D21 and [task 57](../tasks/57%20x-body.md).
- The spec version this lands in. [Task 104](../tasks/104%20Schema%20folder.md) lands it in
  version 0, with no second layout: a schema file left in the folder of its records is an error,
  and `corpus-schema migrate` moves it.
