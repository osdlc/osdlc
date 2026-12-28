# @osdlc/system-model-contract

The contract for a model of a software system. It defines three things. The registry lists the
kinds of element and the relations between them. The instance format holds what one walk of a repo
produces. The ports are the interfaces that engines, providers and views share.

Use it when you build a tool that produces or reads a system model. Do not use it for the wire graph
that `@osdlc/system-model` builds from manifests. That is a different, smaller model. This package
is a prototype. Every export is experimental.

## Install

```sh
npm install @osdlc/system-model-contract
```

`pnpm add @osdlc/system-model-contract` and `yarn add @osdlc/system-model-contract` work too. It
depends on `@osdlc/pack-system` and `@osdlc/pack-schema`, and npm installs both.

ESM only. Node.js 22 or later. It has no platform code, so it runs on any platform that runs Node.

## Use

Write a producer. It adds nodes and edges to the instance.

```ts
import type { Producer } from '@osdlc/system-model-contract'

const producer: Producer = {
  id: 'example',
  kinds: ['package'],
  rels: ['contains'],
  async produce(ctx) {
    const pkg = ctx.upsert({
      id: 'pkg:npm/@acme/lib',
      kind: 'package',
      label: '@acme/lib',
      parent: ctx.repo.id,
      props: { manifestKind: 'package' },
    })
    ctx.edge({ from: ctx.repo.id, to: pkg.id, rel: 'contains', evidence: [] })
    return { ran: true }
  },
}
```

Name the files of a static read API. `shardKey` turns a node id into a short key.

```ts
import { SHARD_PATHS } from '@osdlc/system-model-contract'

SHARD_PATHS.meta // 'meta.json'
SHARD_PATHS.node('pkg:npm/@acme/lib') // 'node/<16 hex digits>.json'
```

Read the registry from the `./registry` entry.

```ts
import { KINDS, materializationOf } from '@osdlc/system-model-contract/registry'

const repo = KINDS.find((k) => k.id === 'repo')
materializationOf(repo!) // 'snapshot'
```

The code in `examples/` runs as part of the tests.

## Exports

### `@osdlc/system-model-contract`

Instance format:

- `Instance`: what one walk produces and a store keeps.
- `Node`: one model element.
- `Edge`: a typed relation between two nodes.
- `Aspect`: a technology a node uses, with evidence.
- `Evidence`: one reason a claim holds. It has the same shape as `Evidence` in
  `@osdlc/system-model`, so evidence from one model fits the other.
- `ProducerRun`: one producer's run report.

Ports:

- `SystemModelQuery`: async read access to one model.
- `NodeFilter`, `EdgeFilter`: the filters of a query.
- `InstanceMeta`: the instance header a query returns.
- `OnDemandRun`: how one on-demand kind was resolved.
- `Producer`: a source of model elements.
- `ProducerContext`: what a producer sees and writes.
- `ProducerResult`: what a producer reports about its run.
- `RepoIdentity`: the repo being walked.
- `OnDemandResolver`: makes an on-demand kind when a query asks.
- `InstanceStore`: loads and saves an instance.

Lines of code:

- `LocStats`: a line-count summary.
- `NodeLoc`: the `own` and `total` `LocStats` of a node.

Read-API layout:

- `SHARD_PATHS`: the path of each resource. Kind and view names are percent-encoded for a URL. A
  static build must use names that encoding leaves alone. Every registry kind id is one.
- `shardKey`: a 16-digit hex key for a node id. It is a 64-bit hash. It is not cryptographic and it
  does not detect collisions.
- `NodeShard`: a node with its edges.

### `@osdlc/system-model-contract/registry`

The registry is read from `@osdlc/pack-system`, except `IDS`, `STANDARDS` and two example kinds,
`aws.rds_instance` and `k8s.service`. This package declares those.

- `CONCERNS`, `LAYERS`, `KINDS`, `RELATIONS`, `ASPECT_CATEGORIES`, `EVIDENCE`: the lists.
- `IDS`, `STANDARDS`: the identity schemes and the standards the registry aligns to.
- `materializationOf`: how instances of a kind exist.
- `Concern`, `Layer`, `Kind`, `KindProp`, `Relation`, `AspectCategory`, `EvidenceKindDef`,
  `IdScheme`, `Standard`: the shapes of the list items.
- `Alignment`, `Fit`: how a kind, relation or aspect category corresponds to a standard's element.
- `Materialization`: `persisted`, `snapshot` or `on_demand`.

`Node` and `Edge` are short names. They are the names of the model, not the DOM. Import them with
`import type`, or rename them on import.

## Stability

Every export is experimental while the version is 0.x. A minor release may break any of them. The
CHANGELOG lists each break.

The experimental exports of `@osdlc/system-model-contract`:

`Aspect`, `Edge`, `EdgeFilter`, `Evidence`, `Instance`, `InstanceMeta`, `InstanceStore`, `LocStats`, `Node`, `NodeFilter`, `NodeLoc`, `NodeShard`, `OnDemandResolver`, `OnDemandRun`, `Producer`, `ProducerContext`, `ProducerResult`, `ProducerRun`, `RepoIdentity`, `SHARD_PATHS`, `SystemModelQuery`, `shardKey`

The experimental exports of `@osdlc/system-model-contract/registry`:

`ASPECT_CATEGORIES`, `Alignment`, `AspectCategory`, `CONCERNS`, `Concern`, `EVIDENCE`, `EvidenceKindDef`, `Fit`, `IDS`, `IdScheme`, `KINDS`, `Kind`, `KindProp`, `LAYERS`, `Layer`, `Materialization`, `RELATIONS`, `Relation`, `STANDARDS`, `Standard`, `materializationOf`

## Prior art

- [`@osdlc/system-model`](https://github.com/osdlc/osdlc/tree/main/packages/ts/system-model) is the
  wire graph: five node kinds and evidence tiers. It has a Rust twin. This package sits beside it
  and does not replace it. `Aspect` here has no `tier`. `Evidence` has the same shape in both: each
  package declares its own, and a type test in this one fails when they differ. Installing
  this package does not install `@osdlc/system-model`.
  [decisions/evidence-type.md](https://github.com/osdlc/osdlc/blob/main/packages/ts/system-model-contract/decisions/evidence-type.md)
  gives the reason.
- [`@backstage/catalog-model`](https://www.npmjs.com/package/@backstage/catalog-model) models
  entities of a Backstage catalog. It has no kind registry with standards alignments, no instance
  format and no query or producer ports.
- [`graphology`](https://www.npmjs.com/package/graphology) is a graph data structure. It has no
  registry or ports.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
