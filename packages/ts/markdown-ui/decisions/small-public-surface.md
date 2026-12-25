# Every export is experimental in the first release

## Decision

The package ships with every public export `@experimental`. That covers each component, composable, utility and type, and the Nuxt-free entry. Each exported name in a `.ts` file carries the tag in its doc comment, and each `.vue` file carries it in its first comment.

## Why

The API was shaped by one set of apps. Outside use will show which names, props and slots hold up. Of the 40 names the layer takes from `@osdlc/markdown-editor`, 17 are experimental there, so a stable promise here would rest on unstable ground. The names `MdSurface`, `MdViewer`, `MdModeToggle`, the host contract types and the plugin environment are the likeliest to be promoted first.

## Consequences

- A test fails when a public file or export lacks the tag, when an exported name in a `.ts` file has no description, and when the README stops saying that everything is experimental.
- Promoting an export to stable needs a CHANGELOG entry.
- Helpers that only the layer's own chrome uses are public too, because the layer is loaded by path. They are experimental, and a later release may hide them.
