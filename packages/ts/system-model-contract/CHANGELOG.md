# @osdlc/system-model-contract

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.6] - 2026-12-28

### Changed

- a764dbc: The README's example package node has the `manifestKind` that the system pack requires.
- Updated dependencies:
  - @osdlc/pack-schema@0.4.0
  - @osdlc/pack-system@0.1.3

## [0.1.5] - 2026-12-26

### Changed

- 1ce69a2: `Evidence` is now checked against `Evidence` in `@osdlc/system-model`: a type test fails when the two shapes differ. The type is unchanged, and installing this package still does not install `@osdlc/system-model`.

## [0.1.4] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/pack-schema@0.3.0
  - @osdlc/pack-system@0.1.2

## [0.1.3] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/pack-schema@0.2.0
  - @osdlc/pack-system@0.1.1

## [0.1.2] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/pack-schema@0.1.3

### Fixed

- 75e7d5f: the package and code examples in `IDS` write an npm scope with a plain `@`, not `%40`, as the system pack says and `@osdlc/system-model-views` expects, and so do the README's examples. An id with `%40` names a different node. The code example names the file that defines its symbol, and the authored one is an id the pack accepts, `cap:C-0002`. `STANDARDS` gives the FinOps FOCUS licence as CC BY 4.0. The docs now say that a level's file is keyed by the level's id, that a static build needs kind and view names that percent-encoding leaves alone, that a relation's `from` or `to` is `['*']` for any kind, that a node's parent can be of any kind the registry allows, and which registry lists do not come from the system pack.

## [0.1.1] - 2026-12-22

First public release. The contract for a system model: a registry of element kinds and relations,
the format of one walked instance, and the ports that engines, providers and views share. Every
public item is experimental.

### Added

- Instance format: `Instance`, `Node`, `Edge`, `Aspect`, `Evidence` and `ProducerRun`.
- Ports: `SystemModelQuery` (async read access with node and edge filters), `Producer` and
  `ProducerContext`, `OnDemandResolver`, and `InstanceStore`.
- `LocStats` and `NodeLoc` for line counts carried on a node.
- A static read-API layout: `SHARD_PATHS`, `shardKey` and `NodeShard`.
- A `./registry` entry with the concern, layer, kind, relation, aspect-category, evidence-kind,
  identity-scheme and standards registries, read from the system pack, and `materializationOf`.
- Each kind lists the props the pack declares for it.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.1.0] - 2026-12-12 (unpublished)

#### Added

- Initial contract: instance format, query, producer, on-demand resolver and store ports, line-count
  stats, the shard path layout, and the kind and relation registry.
