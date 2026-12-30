# @osdlc/system-model-views-vue

All notable changes to this package are recorded here. The format follows Keep a Changelog.

## [Unreleased]

## [0.3.0] - 2026-12-30

### Changed

- 9f33fba: `ModelGraph` draws a host's own kinds, told apart by shape as well as colour, and works without a mouse.

  - `kindSlots` gives a kind a colour and a shape. The built-in kinds keep their looks, some of which differ by colour alone, unless they get a slot too.
  - `@open` hands the host the id of an opened node in place of following its link, `canOpen` says which nodes that works for, `captions` gives the canvas a short text for a node with a long label, and `crossLabel` names an edge that crosses.
  - **List**, in the corner, opens a list of the nodes, with a button or a link for each that can be opened. The drawing has a name for a screen reader.
  - The legend draws each kind's shape, `library` and `tool` included, and the border takes `--ds-border` where the page sets it.
  - The 12 most linked nodes are labelled at any zoom, and the nodes of a crowded graph grow with their links. A neighbourhood whose links go round in a circle is drawn around its focus, not in layers it does not have.
  - The graph is framed once more when it has settled, which took longer than the last framing, and no more once a person has moved or zoomed it, unless it gets other nodes or another focus.

## [0.2.0] - 2026-12-28

### Added

- 87fc65b: `EntityDetails` and `EntityOverview` take a `theme` prop, `'light'` (the default) or `'dark'`, that sets the colours of their treemap. Without the `--d-viz-*` tokens, the treemap was always light, on a dark page too.

## [0.1.2] - 2026-12-25

### Fixed

- 464e42d: `ModuleTreemap` and `treemapSvg` hatch a nested package or repo in the treemap's own colour when a page holds several treemaps. Every SVG defined its hatch pattern under one id, so a dark treemap after a light one got the light hatch. The SVG now draws the hatch lines and has no element ids.

## [0.1.1] - 2026-12-23

### Changed

- 510484c: `ModelGraph`, `<system-model-graph>`, `EntityDetails` and `EntityOverview` follow a link from `links` or `hrefOf` only when it is relative or uses `http` or `https`, as `treemapSvg` does.

### Fixed

- 7b2f84c: the components, the treemap and `<system-model-graph>`, with corrections to the README, SECURITY.md and TSDoc.

  - `EntityDetails` and `EntityOverview` load again when `client` changes, not only when `id` does. Make the client once, not in the template, where each render would make a new one.
  - `EntityDetails` lists a package in another repo once, with its ranges, when it declares the dependency in two scopes. That list, the lists of libraries and unused dependencies, and the tables of calls and largest packages could keep a row of the element shown before when they held one package, library or directory twice.
  - A click in a `ModuleTreemap` no longer emits `select` with the `data-id` of an element around it, such as a vue-flow node.
  - The treemap legend, `treemapLegend` included, lists the languages that nested packages are coloured by. A repo drawn as a block is called a repo, not a package.
  - The legend of `ModelGraph` is written in the theme's ink, so it can be read on a page whose own text has the other theme's colour. The graph is framed when the renderer takes longer than 2.5 seconds to load.
  - `<system-model-graph>` follows a switch of `data-theme` on the page, takes a `height` of `480px` as well as `480`, falls back to 480 for one that is not a positive number, and says so when `data` is missing.
  - Counts from 999,950 to 999,999 are shown as 1.0M, not 1000.0k.

## [0.1.0] - 2026-12-22

First public release. Vue components that draw the view models of `@osdlc/system-model-views`, a
treemap SVG renderer, and a custom element. Every public item is experimental.

### Added

- Vue components `ModelGraph`, `EntityDetails`, `EntityOverview` and `ModuleTreemap`.
- `treemapSvg`, `treemapLegend`, `treemapVars` and `standaloneTreemapStyle`, which render a
  treemap as a standalone SVG string. `treemapSvg` keeps a link only when it is relative or uses
  `http` or `https`.
- A `<system-model-graph>` custom element for pages that do not use Vue, as the `./element` entry.
