# @osdlc/pack-intent

The intent pack for [`@osdlc/pack-schema`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-schema#readme):
the kinds that say why a project builds what it builds and the rules it holds itself to. Each kind
is a markdown document whose YAML frontmatter the pack describes. It gives you TypeScript types, a
JSON Schema file per kind, and a validator for the frontmatter of those documents.

Use it when you build tools that read or write principles, standards, decisions, drivers, products,
capabilities, terms or references, or when you build a pack of your own on top of them. Do not use
it if you only need a pack format. That is `@osdlc/pack-schema`.

| Kind         | `id`      | States                                                                       | Holds                                                                     |
| ------------ | --------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `principle`  | `P-NNNN`  | open/draft, open/published, closed/retired                                   | a belief that drives design judgment; one `principle/<category>` tag      |
| `standard`   | `S-NNNN`  | open/draft, open/proposed, open/active, closed/superseded, closed/deprecated | a prescriptive rule; `applies_to.paths`, enforcement, supersession        |
| `decision`   | `D-NNNN`  | open/proposed, open/accepted, closed/superseded, closed/deprecated           | a recorded choice and what it replaces                                    |
| `driver`     | `DR-NNNN` | open/proposed, open/validated, closed/resolved, closed/retired               | why a product exists: `kind` and the `product` it motivates               |
| `product`    | `PR-NNNN` | open/draft, open/active, closed/sunset                                       | a thing the project builds and ships                                      |
| `capability` | `C-NNNN`  | open/planned, open/building, open/verified, closed/retired                   | a node of the capability tree: `parent_key`, `locations`, grain, audience |
| `term`       | `TM-NNNN` | open/draft, open/active, closed/retired                                      | a word of the project vocabulary and its `aliases`                        |
| `reference`  | `RF-NNNN` | open/draft, open/active, closed/retired                                      | an external source and its `url`                                          |

Every kind extends `Document`, the shared base from
[`@osdlc/pack-document`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-document#readme),
which this pack requires: `type`, `schema_version`, `id`, `state`, `title`, `created`,
`last_reviewed`, `related`, `tags`, `need_human_review`, `created_at`, `provenance`, and the OKF
v0.2 concept-document keys (`status`, `description`, `resource`, `stale_after`, `generated`,
`verified`, `sources`, `usage_window`). Kinds are strict: a key the kind does not declare is an
error, except a key another pack adds (`acme.owner`) when that pack is not loaded. Links are
wikilinks, `[[<id>(-slug)?]]`; a ref to a kind admits only that kind's ids. Most `related` lists
are the `EntityWikilink` or `DocWikilink` alias: they link any entity, and some planning docs by
slug, which no ref to known kinds covers and `ref: '*'` would loosen. A principle's `related` is a
ref to principles and standards, and a product's admits any wikilink. Each kind's `document.type`
is the `type` its documents carry, `document.body` lists the H2 sections its body carries, and
`version` is the version of its frontmatter shape, which documents record as `schema_version`.

## Install

```sh
npm install @osdlc/pack-intent @osdlc/pack-schema
```

`pnpm add @osdlc/pack-intent @osdlc/pack-schema` and `yarn add @osdlc/pack-intent @osdlc/pack-schema`
work too. `@osdlc/pack-schema` is a peer dependency. Every pack in one program must share one copy
of it. `@osdlc/pack-document` comes with this package.

ESM only. Node.js 22 or later. The data has no platform code.

## Use

```ts
import { validate } from '@osdlc/pack-intent/validate'

const frontmatter = { type: 'principle', id: 'P-0001', title: 'Prefer small steps', created: '2026-05-01' }
const r = validate('principle', frontmatter) // frontmatter: the parsed YAML, an object
if (r.ok) console.log(r.value.tags) // defaults filled: state, related, tags, need_human_review
else console.log(r.issues) // [{ path: '/tags', message: '…', rule: 'contains' }]
```

`./types` loads no code. `./packs` is the pack's data, for an engine that compiles several packs
together:

```ts
import { compile } from '@osdlc/pack-schema'
import { packs as intentPacks } from '@osdlc/pack-intent/packs'

const { ir } = compile([...intentPacks, ...yours])
```

Your own pack requires intent with `requires: { intent: ^0.1.0 }` in its `pack.yaml`;
`pack-schema build` finds it through `@osdlc/pack-intent/pack.json`.

## Exports

The package has five entries.

| Entry                             | What it holds                                                              |
| --------------------------------- | -------------------------------------------------------------------------- |
| `@osdlc/pack-intent/types`        | `Kinds` and one TypeScript type per declaration, plus the enum types.      |
| `@osdlc/pack-intent/packs`        | `pack`, the pack's declarations, and `packs`, this pack and what it needs. |
| `@osdlc/pack-intent/validate`     | `validate`, `ir`, `pack` and `packs`.                                      |
| `@osdlc/pack-intent/pack.json`    | The pack as JSON.                                                          |
| `@osdlc/pack-intent/schema/<kind>` | One JSON Schema 2020-12 file per kind, such as `schema/principle`.        |

`validate(kind, value)` checks a value of one kind and fills its defaults. `ir` is the compiled
pack, the `Ir` type of `@osdlc/pack-schema/ir`. Most code does not need it.

Each kind has a JSON Schema file for readers that do not use TypeScript. It accepts what `validate`
accepts. They could differ only on a rule whose `where` a default meets, since the schema sees the
document as written and `validate` fills defaults first; no rule here is one.

The YAML source of the pack is in the package too: `dist/pack.yaml`. It has no export entry.

## Stability

The package is 0.x, so a minor release may break the API. Every export is experimental for 0.1:
a release may change or remove it. The CHANGELOG lists each break.

The experimental exports of `@osdlc/pack-intent/types`:

`Kinds`, and the type of each declaration. They are generated, so the tag is on the module.

The experimental exports of `@osdlc/pack-intent/packs`:

`pack`, `packs`

The experimental exports of `@osdlc/pack-intent/validate`:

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

The pack describes the frontmatter of a document. It does not check how a tool parses it. A tool
that reads documents keeps these in code over the pack's validator:

- A capability `locations` entry has its own grammar, which a string pattern does not express.
- `verified` written as one mapping, not a list, is read by the tool as a one-item list before it
  validates.
- `url` is checked as RFC 3986, as JSON Schema does, not as a WHATWG URL.
- An unknown key inside `generated`, `sources` and the other OKF records is kept, as OKF asks.

## Development

```sh
pnpm install            # at the repository root
pnpm --filter @osdlc/pack-intent... run build
pnpm --filter @osdlc/pack-intent run generate   # rewrite src/generated/ from src/pack.yaml
pnpm --filter @osdlc/pack-intent test           # fails when src/generated/ is out of date
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
