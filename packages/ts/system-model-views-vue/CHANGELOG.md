# @osdlc/system-model-views-vue

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.1.0]

First public release. Vue components that draw the view models of `@osdlc/system-model-views`, a
treemap SVG renderer, and a custom element. Every public item is experimental.

### Added

- Vue components `ModelGraph`, `EntityDetails`, `EntityOverview` and `ModuleTreemap`.
- `treemapSvg`, `treemapLegend`, `treemapVars` and `standaloneTreemapStyle`, which render a
  treemap as a standalone SVG string. `treemapSvg` keeps a link only when it is relative or uses
  `http` or `https`.
- A `<system-model-graph>` custom element for pages that do not use Vue, as the `./element` entry.
