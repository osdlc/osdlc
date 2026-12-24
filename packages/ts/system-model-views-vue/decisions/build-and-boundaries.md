# Build, treemap renderer, custom element and links

## Decision

- The library is built with Vite to `dist/`, with declarations from `vue-tsc`, as
  `@osdlc/graph-canvas-vue` does.
- The treemap SVG renderer is in this package, as the `./render/treemap-svg` entry. It imports Vue only
  through `@osdlc/graph-canvas-vue/palette`, so `vue` is a peer dependency of the package.
- The custom element is a documented entry, `./element`, built to `dist/element` with Vue and the
  graph renderer bundled in. Its stylesheet is `./element.css`.
- `ModelGraph` no longer imports the renderer's stylesheet. The host imports
  `@osdlc/graph-canvas-vue/style.css` and this package's `style.css` once, because built
  JavaScript that imports CSS fails under Node.
- `treemapSvg`, `ModelGraph` and the panels' `hrefOf` keep a link only when it is relative or uses
  `http` or `https`.

## Why

The renderer's palette import would pull three.js into the framework-free package, so the entry imports only the palette subpath. A link from a
host-supplied function would otherwise let a `javascript:` URL into the SVG.

## Consequences

- A link with another scheme is dropped. It is not escaped.
- `@osdlc/graph-canvas-vue` is a dependency, not a peer. A host that renders its own graph does
  not need this package's graph component.
