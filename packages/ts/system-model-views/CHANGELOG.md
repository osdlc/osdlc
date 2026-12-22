# @osdlc/system-model-views

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.0]

First public release. View models over the system-model query port, a client for the read API's
resource layout, and a framework-free request handler. Every public item is experimental. The
Vue components are in `@osdlc/system-model-views-vue`.

### Added

- View-model builders over a `SystemModelQuery`: `packageView`, `packagesIndex`, `librariesView`,
  `toolsView`, `crossRepoView`, `summaryView`, `levelView`, and the `refOf` helper, with their data
  types (`PackageView`, `PackagesIndex`, `LibrariesView`, `ToolsView`, `CrossRepoView`,
  `SummaryView`, `LevelView`, `Ref` and the row types).
- Graph models: `neighbourhoodGraph`, `repoGraph` and `structureGraph`, returning a `GraphView`.
- Code treemap models: `moduleTree`, `codeTree` and `layoutTreemap`.
- A shard client for the read API's resource layout: `createShardQuery`, `loadLinks`, `loadView`,
  `createDetailsClient` and the `FetchJson` and `DetailsClient` types.
- `createModelHandler`, a framework-free handler that answers the read API's paths from a query,
  with `HandlerOptions` and `ModelHandler`.
