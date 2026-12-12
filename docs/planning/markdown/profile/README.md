---
last_updated: 2026-12-06
---

# The planning profile

The planning profile is a set of record types for a plan: tasks, milestones and decisions. A corpus
that keeps its plan as records can build on these types instead of writing its own.

It is a [corpus-schema](../../../../packages/conformance/corpus-schema/SPEC.md) profile: a level-2
corpus that holds types and no records. Its package name is `@osdlc/corpus-profile-planning`. It
is private for now and not on npm, so a corpus extends it by a path to this folder.

## The types

| Type         | Holds                                        | Id                                  |
| ------------ | -------------------------------------------- | ----------------------------------- |
| `tasks`      | One piece of work.                           | The number, a space, a short name.  |
| `milestones` | A goal that a group of tasks reaches.        | Any id.                             |
| `decisions`  | A choice the plan made, or one still open.   | `D`, the number, a space, the name. |

Each type's schema lists its fields and says what each one means:

- [tasks](_schema/tasks/tasks.schema.md): `number`, `title` and `status` are required. `milestone` links to
  a milestone, and `after` lists the tasks that come first.
- [milestones](_schema/milestones/milestones.schema.md): `title`, `order` and `tasks`, the tasks in the
  order the work goes. A milestone's status follows from its tasks.
- [decisions](_schema/decisions/decisions.schema.md): `title`, `status` (`decided` or `open`) and an
  optional `decided` date.

The types are open. A record may hold fields the schema does not list, so a corpus can add its own.

## Use it

Name the profile under `extends` in the corpus's root file, with a prefix. The prefix `plan` is
used below. The path starts from the corpus root. This plan's root file, one folder up, names it
this way:

```yaml
corpus-schema: 0
level: 2
extends:
  plan: ./profile
```

Then give each type you want a local folder. The records go in the local folder.

To use a type as it is, list it in `uses` in the root file. The corpus then defines no type of
that name in `_schema/`:

```yaml
uses: [plan/decisions] # or plan/* for every type
```

To add fields, leave the type out of `uses` and write a local schema that names the profile's type
with `x-extends`, then lists the fields. A record must pass both schemas. To keep the type
closed, also list the profile's fields as `true` and set `additionalProperties: false`:

```yaml
x-extends: plan/milestones
type: object
additionalProperties: false
properties:
  title: true
  order: true
  tasks: true
  focus: { type: boolean }
```

A local type can add rules and tighten them. It cannot loosen the profile's rules. The links in
`milestone`, `after` and `tasks` accept records of the local types that extend the profile's
types.

The corpus needs no `_references/` copy. A profile sits under `extends`, which gives types only,
and `sync` copies only the corpora under `references`.

## Where it is used

The [Markdown Ecosystem Plan](../README.md) extends it. Its tasks and
milestones add fields. Its decisions use the type as it is, through `uses`.
