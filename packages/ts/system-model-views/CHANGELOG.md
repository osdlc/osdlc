# @osdlc/system-model-views

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.1] - 2026-12-23

### Changed

- @osdlc/system-model-contract@0.1.3

### Fixed

- 07d9185: the view models, the treemap and the read API, with corrections to the README, SECURITY.md and TSDoc.

  - `codeTree`, `moduleTree` and `levelView().modules` draw the members of a workspace whose root is itself a package. At the repo, `codeTree` and `levelView` used to draw only the root package's own modules, and `moduleTree` left those out; a directory such as `packages` had no tree. A level of a single-repo model that names no `repo` gets its code too, and a repo nested in the repo that owns the level is drawn as a block when its parent, or the model being of one walk, says that it is nested there. In a combined model, a level of a repo that was walked and is also nested in another shows the modules and packages of its own walk. An empty `dir` in a level is the directory of the repo that the level names.
  - `levelView` and `structureGraph` tell the packages of several root repos apart by their parents when the nodes have no `repo` prop. `levelView` used to find no packages there when the level named the repo. It also does not add a nested repo's lines to the repo around it a second time, and counts a task or a capability that two packages share once.
  - `packageView` returns `undefined` for an id that is not a package, as documented. `usedByElsewhere` lists packages of other repos only: it used to list users in the same repo when the nodes carry no `repo` prop, and libraries. What a package imports from and calls in itself is left out, so its own name is no longer reported as undeclared, and an import declared in two scopes shows the one that is not `dev`. A task that the query does not hold is a row with an `unknown` task instead of an error.
  - `librariesView`, `packagesIndex` and `neighbourhoodGraph` count a dependency declared in two scopes, such as peer and dev, once.
  - `crossRepoView` counts the dependencies of packages only, and in a link counts one declared in two scopes once. A library that depends on a published identity used to add a link from a repo called `undefined`. Its sources and mirrors, and the sources in `librariesView`, are packages only, as are `packageView().mirrors`. It finds the repo of a package with no `repo` prop through its parents, and `repoGraph` has a node for each repo that a link names.
  - `neighbourhoodGraph` no longer returns edges to a library identity that it left out, which happened when `out` had no `alias_of` or the limit folded it. It follows the identity's users only when `in` has `depends_on`, and has each edge once.
  - `sumLoc` keeps `byRole` in the order of the file groups.
  - `layoutTreemap` leaves out cells with no logic lines, which could get a `NaN` size, folds the smallest cells whatever order they come in, and marks a directory as folded when `pad` leaves its children no room.
  - `createModelHandler` and `createShardQuery` no longer keep `meta.json`, so `toolsView` and `levelView` over the read API report the runners that were skipped after the first read. `createDetailsClient().level` and `loadView` return `undefined`, not `null`, for an empty answer.

## [0.1.0] - 2026-12-22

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
