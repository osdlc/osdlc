# @osdlc/pack-sdlc

The sdlc pack for [`@osdlc/pack-schema`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-schema#readme):
the work a project plans and tracks. Each kind is a markdown document whose YAML frontmatter the
pack describes. It gives you TypeScript types, a JSON Schema file per kind, and a validator for
the frontmatter of those documents.

It requires [`@osdlc/pack-document`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-document#readme),
whose `Document` base every kind here extends, and
[`@osdlc/pack-intent`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-intent#readme),
whose kinds work links to (a backlog item promoted to a decision, a milestone's capabilities).

Use it when you build tools that read or write work items, milestones, a backlog, roadmaps,
friction records or notes, or when you build a pack of your own on top of them. Do not use it if
you only need a pack format. That is `@osdlc/pack-schema`.

| Kind        | `type:`     | `id`         | Holds                                                                                                           |
| ----------- | ----------- | ------------ | --------------------------------------------------------------------------------------------------------------- |
| `work_item` | `task`      | `T-NNNN`     | a unit of work: triage (impact, complexity, autonomy), links, scope claim, scheduling hints, PRs, closing notes |
| `milestone` | `milestone` | `M-NNNN(.N)` | a product release: its `version`, member `tasks`, `capabilities`                                                |
| `backlog`   | `backlog`   | `B-NNNN`     | a captured idea; when promoted, `result` links what it became                                                   |
| `roadmap`   | `roadmap`   | `RM-NNNN`    | which milestones ship in which version, against a `plan_doc` note                                               |
| `friction`  | `friction`  | `FR-NNNN`    | a deduplicated observation that the process cost time or failed                                                 |
| `note`      | `note`      | `N-NNNN`     | a freeform document: plan, research, analysis, strategy, retro, …                                               |

The work kind is `work_item`, not `task`, because `task` names a runner task (a script) in the
system pack. Its documents keep `type: task` (`document.type: task`).

Links whose targets are known are refs, so each implies a relation: a work item's `parent_key` (a
work item) and `depends_on` (work items, decisions and milestones), a friction's `subjects` (work
items, standards, principles and capabilities), and the refs intent's kinds already had. The
`related` lists of milestone, roadmap, friction and note, and a milestone's `tasks`, which may name
any entity, stay the `EntityWikilink` and `DocWikilink` aliases: `ref: '*'` would admit more than
they do. A work item's `related` is free text: task ids or filenames.

State rules the pack holds:

| Kind        | Rule                                                                                                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `work_item` | any `closed/*` state needs `completion_note`                                                                                                                                                                                               |
| `milestone` | any `closed/*` state needs `completion_note`; `closed/done` needs `version`                                                                                                                                                                |
| `backlog`   | `promoted/*`, `closed/duplicate` and `closed/delivered` need `result`; a promoted item's `result` links a work item, milestone or decision, a duplicate's a backlog item; `closed/abandoned` has none                                      |
| `roadmap`   | any `closed/*` state needs `completion_note`                                                                                                                                                                                               |
| `friction`  | `source: detected` needs `signal`, `fingerprint`, `first_seen`, `last_seen`, and only it has `signal`; `closed/promoted` links a work item or backlog item in `result`, `closed/resolved` says how in `result`, every other state has none |
| `note`      | `closed/superseded` needs `superseded_by`                                                                                                                                                                                                  |

## Install

```sh
npm install @osdlc/pack-sdlc @osdlc/pack-schema
```

`pnpm add @osdlc/pack-sdlc @osdlc/pack-schema` and `yarn add @osdlc/pack-sdlc @osdlc/pack-schema`
work too. `@osdlc/pack-schema` is a peer dependency. Every pack in one program must share one copy
of it. `@osdlc/pack-document` and `@osdlc/pack-intent` come with this package.

ESM only. Node.js 22 or later. The data has no platform code.

## Use

```ts
import { validate } from '@osdlc/pack-sdlc/validate'

const frontmatter = { type: 'task', id: 'T-0001', title: 'Ship it', created: '2026-05-01' }
const r = validate('work_item', frontmatter) // frontmatter: the parsed YAML, an object
if (r.ok) console.log(r.value.state) // defaults filled: state, impact, complexity, related, tags
else console.log(r.issues) // [{ path: '/completion_note', message: '…', rule: 'requiredWhen' }]
```

`validate` here also checks intent's kinds: the compiled packs are intent's and this one.
`./types` loads no code. `./packs` is the pack's data, for an engine that compiles several packs
together. Your own pack requires this one with `requires: { sdlc: ^0.1.0 }`; `pack-schema build`
finds it through `@osdlc/pack-sdlc/pack.json`.

## Exports

The package has five entries.

| Entry                             | What it holds                                                              |
| --------------------------------- | -------------------------------------------------------------------------- |
| `@osdlc/pack-sdlc/types`          | `Kinds` and one TypeScript type per declaration, plus the enum types.      |
| `@osdlc/pack-sdlc/packs`          | `pack`, the pack's declarations, and `packs`, this pack and what it needs. |
| `@osdlc/pack-sdlc/validate`       | `validate`, `ir`, `pack` and `packs`.                                      |
| `@osdlc/pack-sdlc/pack.json`      | The pack as JSON.                                                          |
| `@osdlc/pack-sdlc/schema/<kind>`  | One JSON Schema 2020-12 file per kind, such as `schema/work_item`.         |

`validate(kind, value)` checks a value of one kind and fills its defaults. `ir` is the compiled
pack, the `Ir` type of `@osdlc/pack-schema/ir`. Most code does not need it.

Each kind has a JSON Schema file for readers that do not use TypeScript. It accepts what `validate`
accepts. They could differ only on a rule whose `where` a default meets, since the schema sees the
document as written and `validate` fills defaults first; no rule here is one. A friction's `result`
is allowed only in `closed/promoted` and `closed/resolved`, so one with a `result` and no `state`
fails both: the schema requires `state` to be present, and `validate` reads it as `open/detected`.

The YAML source of the pack is in the package too: `dist/pack.yaml`. It has no export entry.

## Stability

The package is 0.x, so a minor release may break the API. Every export is experimental for 0.1:
a release may change or remove it. The CHANGELOG lists each break.

The experimental exports of `@osdlc/pack-sdlc/types`:

`Kinds`, and the type of each declaration. They are generated, so the tag is on the module.

The experimental exports of `@osdlc/pack-sdlc/packs`:

`pack`, `packs`

The experimental exports of `@osdlc/pack-sdlc/validate`:

`ir`, `validate`, `pack`, `packs`

A test compares these lists with the `@experimental` tags in the source.

## Versions

The version is the version of the schema. Three files carry it and a test checks they agree:
`package.json`, `src/pack.yaml` and `src/generated/pack.json`. A pack that `requires` this one
checks the version in `pack.json`.

While the version is 0.x, a minor release may remove or rename a kind, a state, an enum value or a
property, make a pattern or an enum stricter, or make a property required. A minor release also
adds kinds, enum values and optional properties. A patch release changes docs only.

## What the pack does not hold

Every kind here extends `Document`, as intent's kinds do, so the gaps in
[`@osdlc/pack-intent`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-intent#readme)'s
README apply here too. These are this pack's own:

- `issue` is trimmed before it is checked. A tool that reads documents does that first.
- Each `prs` entry is checked as RFC 3986, as JSON Schema does, not as a WHATWG URL.
- A work item's body sections carry more than names: a machine key, readiness, whether they hold
  specification, typed content. A tool that reads them keeps that, keyed by section name.

## Corpus profile

`pnpm run corpus-profile` writes the pack's corpus-schema profile to `corpus-profile/`, which git
ignores. A test checks that each type of the profile accepts what the validator accepts.

## Development

```sh
pnpm install            # at the repository root
pnpm --filter @osdlc/pack-sdlc... run build
pnpm --filter @osdlc/pack-sdlc run generate   # rewrite src/generated/ from src/pack.yaml
pnpm --filter @osdlc/pack-sdlc test           # fails when src/generated/ is out of date
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
