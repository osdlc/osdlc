# @osdlc/pack-document

The document pack for [`@osdlc/pack-schema`](https://github.com/osdlc/osdlc/tree/main/packages/ts/pack-schema#readme):
what a markdown document of a model carries, whatever it is about. It declares no kinds, only the
base that other packs' kinds extend. It gives you the frontmatter record, the OKF provenance
records, TypeScript types and the pack as data.

Use it when you build a pack of documents (decisions, work items, notes) and want every kind to
share one frontmatter base. Do not use it to check a document by itself: it has no kinds, so
`validate` has nothing of its own to check. A pack that extends `Document` does that. Do not use it
as a pack format. That is `@osdlc/pack-schema`.

## Install

```sh
npm install @osdlc/pack-document @osdlc/pack-schema
```

`pnpm add @osdlc/pack-document @osdlc/pack-schema` and
`yarn add @osdlc/pack-document @osdlc/pack-schema` work too. `@osdlc/pack-schema` is a peer
dependency. Every pack in one program must share one copy of it.

ESM only. Node.js 22 or later. The data has no platform code.

## Use

Require it from your own pack and extend its `Document`:

```yaml
pack: memos
version: 0.1.0
requires: { document: ^0.1.0 }
kinds:
  memo:
    extends: Document
    strict: true
    props:
      id: { type: string, pattern: '^N-[0-9]{4}$', required: true }
      reviewed_at: { type: DateTime }
    document: { type: memo, links: wikilink }
```

`pack-schema build` finds this pack through `@osdlc/pack-document/pack.json`. Your pack's
`validate` then checks the base keys with your own. `Document` is not strict and holds no
wikilinks: its `related` is a list of strings, which a kind narrows to refs or to a wikilink
alias, and how a document writes a link is its kind's `document` binding.

`./types` gives the TypeScript types, with no runtime code:

```ts
import type { Document, Source } from '@osdlc/pack-document/types'
```

`./packs` is the pack's data, for compiling it with others:
`compile([...documentPacks, ...yours])`.

## Declarations

| Declaration     | Kind of declaration | Holds                                                                                                                              |
| --------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Document`      | record              | the frontmatter base: identity and lifecycle (`type`, `id`, `state`, `title`, `created`, …) and the OKF v0.2 concept-document keys |
| `Generated`     | record              | OKF provenance: how the current content was produced                                                                               |
| `VerifiedEvent` | record              | OKF provenance: one verification                                                                                                   |
| `Source`        | record              | OKF provenance: a material the content derives from                                                                                |
| `UsageWindow`   | record              | OKF provenance: the range `usage_count` is counted over                                                                            |
| `IsoDate`       | alias               | `YYYY-MM-DD`                                                                                                                       |
| `DateTime`      | alias               | an RFC 3339 instant with seconds and an offset                                                                                     |
| `Actor`         | alias               | who produced a document: `<producer>/<version>`, `human:<id>` or `process:<id>`                                                    |
| `OkfStatus`     | enum                | OKF's document maturity: draft, stable, deprecated                                                                                 |

## Exports

The package has four entries.

| Entry                            | What it holds                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------- |
| `@osdlc/pack-document/types`     | One TypeScript type per declaration, plus `Kinds`, which is empty here.       |
| `@osdlc/pack-document/packs`     | `pack`, the pack's declarations, and `packs`, this pack and what it needs.    |
| `@osdlc/pack-document/validate`  | `validate`, `ir`, `pack` and `packs`.                                         |
| `@osdlc/pack-document/pack.json` | The pack as JSON.                                                             |

`ir` is the compiled pack, the `Ir` type of `@osdlc/pack-schema/ir`. Most code does not need it.
`pack` and `packs` are the declarations, for tools that load several packs into one compiler.

The YAML source of the pack is in the package too: `dist/pack.yaml`. It has no export entry.

## Stability

The package is 0.x, so a minor release may break the API. Every export is experimental for 0.1:
a release may change or remove it. The CHANGELOG lists each break.

The experimental exports of `@osdlc/pack-document/types`:

`Kinds`, and the type of each declaration. They are generated, so the tag is on the module.

The experimental exports of `@osdlc/pack-document/packs`:

`pack`, `packs`

The experimental exports of `@osdlc/pack-document/validate`:

`ir`, `validate`, `pack`, `packs`

A test compares these lists with the `@experimental` tags in the source.

## Versions

The version is the version of the schema. Three files carry it and a test checks they agree:
`package.json`, `src/pack.yaml` and `src/generated/pack.json`. A pack that `requires` this one
checks the version in `pack.json`.

While the version is 0.x, a minor release may remove or rename a declaration or a property, make
a pattern or an enum stricter, or make a property required. A minor release also adds
declarations and optional properties. A patch release changes docs only.

## Development

```sh
pnpm install            # at the repository root
pnpm --filter @osdlc/pack-document... run build
pnpm --filter @osdlc/pack-document run generate   # rewrite src/generated/ from src/pack.yaml
pnpm --filter @osdlc/pack-document test           # fails when src/generated/ is out of date
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
