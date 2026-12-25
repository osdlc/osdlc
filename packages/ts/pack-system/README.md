# @osdlc/pack-system

The system pack for [`@osdlc/pack-schema`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-schema#readme).
It names the kinds of things in a software system, and the relations between them. It gives you
TypeScript types, a JSON Schema file per kind, and a validator for nodes of those kinds.

Use it when you build tools that read or write a graph of a system: its goals, its components, its
code, its services and how they run. Build your own pack on top of it, or check nodes against it.
Do not use it if you only need a pack format. That is `@osdlc/pack-schema`. Do not use it as a
document format. It describes graph nodes, not notes.

## Install

```sh
npm install @osdlc/pack-system @osdlc/pack-schema
```

`pnpm add @osdlc/pack-system @osdlc/pack-schema` and `yarn add @osdlc/pack-system @osdlc/pack-schema`
work too. `@osdlc/pack-schema` is a peer dependency. Every pack in one program must share one copy
of it.

ESM only. Node.js 22 or later. The tests run on Linux and macOS. The data has no platform code.

## Use

Check a node. Give `validate` the kind name and the node's envelope and props together, without
`kind`.

```ts
import { validate } from '@osdlc/pack-system/validate'

const node = { id: 'pkg:npm/vue', label: 'vue', manifestKind: 'nope' }
const result = validate('package', node)
if (!result.ok) console.log(result.issues) // [{ path: '/manifestKind', message: '…', rule: 'enum' }]
```

`validate` checks that an id in a reference has the shape of its target kinds. When a target kind
declares no `id` pattern, any id without white space, `[`, `]` or `|` passes. `validate` does not
check that the node it names exists. That is a question for the graph.

Build your own pack on this one. Require it, point references at its kinds, or add properties to
its kinds with `augment`:

```yaml
pack: acme
version: 0.1.0
requires: { system: ^0.1.0 }
augment:
  package: { props: { owner: { type: string } } } # acme.owner on every package node
kinds:
  team:
    props:
      id: { type: string, pattern: '^team:[a-z-]+$', required: true }
      services: { list: { ref: service }, default: [] }
```

`pack-schema build` finds this pack through `@osdlc/pack-system/pack.json`.

## Exports

The package has five entries.

| Entry                                | What it holds                                                             |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `@osdlc/pack-system/types`           | `Kinds`, one interface per kind, and the record, enum and relation types. |
| `@osdlc/pack-system/packs`           | `pack`, the pack's declarations, and `packs`, this pack and what it needs. |
| `@osdlc/pack-system/validate`        | `validate`, `ir`, `pack` and `packs`.                                     |
| `@osdlc/pack-system/pack.json`       | The pack as JSON.                                                         |
| `@osdlc/pack-system/schema/<kind>`   | One JSON Schema 2020-12 file per kind, such as `schema/repo`.             |

`validate(kind, value)` checks a value of one kind and fills its defaults. `ir` is the compiled
pack, the `Ir` type of `@osdlc/pack-schema/ir`. Most code does not need it. `pack` and `packs` are
the declarations, for tools that load several packs into one compiler.

The YAML source of the pack is in the package too: `dist/pack.yaml`, `dist/kinds/` and
`dist/relations.yaml`. It has no export entry. Read it from `node_modules` if you want it.

## Stability

The package is 0.x, so a minor release may break the API. Every export is experimental for 0.1:
a release may change or remove it. The CHANGELOG lists each break.

The experimental exports of `@osdlc/pack-system/types`:

`Kinds`, the interface of each kind, and the record, enum and relation types. They are generated, so
the tag is on the module.

The experimental exports of `@osdlc/pack-system/packs`:

`pack`, `packs`

The experimental exports of `@osdlc/pack-system/validate`:

`ir`, `validate`, `pack`, `packs`

A test compares the `packs` and `validate` lists with the `@experimental` tags in the source.

## Versions

The version is the version of the schema. Three files carry it and a test checks they agree:
`package.json`, `src/pack.yaml` and `src/generated/pack.json`. A pack that `requires` this one
checks the version in `pack.json`.

While the version is 0.x:

- A minor release may remove or rename a kind, a relation, an enum value or a property. It may make
  a pattern or an enum stricter, make a property required, or remove a `parent` target.
- A minor release also adds a kind, a relation, an enum value or an optional property. Kinds are
  strict, and the generated unions grow.
- A patch release changes docs, `meta` and `aligns` only.

Before a release, CI compares `pack.json` with the published one through
[`pack-schema diff`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-schema#comparing-two-versions),
and fails when the version is too small for what changed.

## Kinds

Every kind extends `Node`, the envelope every node carries: `id`, `label`, `dir` and `aspects`,
plus `parent` on a kind that can be contained. Kinds are strict: a node may not carry a key the
kind does not declare. The exception is a key `<pack>.<prop>` of a pack that is not loaded, such as
`acme.owner` above: this package's `validate` lets it through unchecked.

There are 48 kinds, in four concerns (business, architecture, built, operational) and twelve
layers. Seven of them declare the properties that tools emit today:

| Kind         | `id`                 | Contained by        | Props                                                                                                                               |
| ------------ | -------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `repo`       | `repo:<host>/<path>` |                     | `revision`, `url`, `root`, `loc`, `builtinImports`, `codeIndex`                                                                     |
| `package`    | `pkg:<type>/<name>`  | `repo`, `package`   | `ecosystem`, `manifestKind`, `description`, `private`, `hasBin`, `nuxtLayer`, `error`, `manifests`, `loc`, `builtinImports`, `repo` |
| `library`    | `pkg:<type>/<name>`  |                     | `ecosystem`                                                                                                                         |
| `module`     | `module:<path>`      | `package`, `module` | `path`, `language`, `role`, `lines`, `logic`, `boilerplate`, `comment`, `imports`, `packages`, `repo`                               |
| `tool`       | `tool:<name>`        |                     | `roles`, `ecosystem`                                                                                                                |
| `task`       | `task:<runner id>`   |                     | `runner`, `path`, `display`, `detail`, `argv`, `source`, `doc`, `persistent`, `executes`, `parameters`, `repo`                      |
| `capability` | `cap:<capability id>` |                     | `capabilityKind`, `state`, `locations`, `page`, `repo`                                                                              |

The other kinds declare the envelope only, until a tool emits them.

A combined instance qualifies the ids of repo-scoped kinds (package, module, task, capability) with
`?repo=<host>/<path>` and sets their `repo`. The patterns admit both forms.

Each kind's `meta` holds its `label`, `layer`, `origin` (`authored`, `observed` or `either`),
`materialize` where it is not the origin's default, and `aligns`, its alignments to the standards
it borrows from: ArchiMate, SCIP, purl, OpenTelemetry, CycloneDX and others. The `Concern`,
`Layer`, `AspectCategory` and `EvidenceKind` enums list the vocabulary around the kinds.

## Relations

Containment is the `contained_by` relation, with the inverse `contains`. Each kind that can be
contained stores it in its `parent` property, which lists what may hold it. A module's parent is a
package or a module. A kind with no `parent` is a root: `repo`, `library`, `tool`, `task`,
`service`, `workload`, `capability`, every business and operational kind, and others.

The other 29 relations are declared under `relations`, with the edge props that tools write:

| Relation     | Props                             |
| ------------ | --------------------------------- |
| `depends_on` | `scope`, `specifierKind`, `range` |
| `imports`    | `modules`, `sites`, `typeOnly`    |
| `calls`      | `calls`, `modules`, `version`     |
| `uses_tool`  | `roles`                           |
| `alias_of`   | `basis`                           |

`repo` on the repo-scoped kinds stores the declared `in_repo` relation, with the inverse `repo_of`.

## Prior art

Backstage catalog-model covers components, systems, APIs and resources. It has no split between
what is intended, what is built and how it runs, and no props for observed code. CycloneDX covers
dependencies only. ArchiMate is a standard, not a library. SCIP and purl are identity schemes. This
pack lines up with them in each kind's `aligns` and does not replace them.

Seven kinds share a name with a kind of the sibling intent pack: `driver`, `principle`, `product`,
`term`, `capability`, `decision` and `standard`. Those are Markdown documents. These are graph
nodes that a tool projects from them. This pack does not require the intent pack.

## Known gaps

`tests/pack.test.ts` checks a real instance, produced by a tool that walks repositories, against the
pack. It pins two places where that tool and the pack disagree. They are in the `GAPS` table in that
file. The pack does not hide them. The tool changes later.

## Development

```sh
pnpm install            # at the repository root
pnpm --filter @osdlc/pack-system... run build
pnpm --filter @osdlc/pack-system run generate   # rewrite src/generated/ from src/pack.yaml
pnpm --filter @osdlc/pack-system run build      # copy it to dist/, which other packages read
pnpm --filter @osdlc/pack-system test           # fails when src/generated/ is out of date
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
