---
"@osdlc/system-model-views-vue": patch
---

Fixed: the components, the treemap and `<system-model-graph>`, with corrections to the README, SECURITY.md and TSDoc.

- `EntityDetails` and `EntityOverview` load again when `client` changes, not only when `id` does. Make the client once, not in the template, where each render would make a new one.
- `EntityDetails` lists a package in another repo once, with its ranges, when it declares the dependency in two scopes. That list, the lists of libraries and unused dependencies, and the tables of calls and largest packages could keep a row of the element shown before when they held one package, library or directory twice.
- A click in a `ModuleTreemap` no longer emits `select` with the `data-id` of an element around it, such as a vue-flow node.
- The treemap legend, `treemapLegend` included, lists the languages that nested packages are coloured by. A repo drawn as a block is called a repo, not a package.
- The legend of `ModelGraph` is written in the theme's ink, so it can be read on a page whose own text has the other theme's colour. The graph is framed when the renderer takes longer than 2.5 seconds to load.
- `<system-model-graph>` follows a switch of `data-theme` on the page, takes a `height` of `480px` as well as `480`, falls back to 480 for one that is not a positive number, and says so when `data` is missing.
- Counts from 999,950 to 999,999 are shown as 1.0M, not 1000.0k.
