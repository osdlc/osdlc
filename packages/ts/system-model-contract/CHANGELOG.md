# @osdlc/system-model-contract

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.1]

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
