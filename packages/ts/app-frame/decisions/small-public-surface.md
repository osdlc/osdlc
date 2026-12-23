# Every export is experimental in the first release

## Decision

The package ships with every public export `@experimental`: each component, composable, utility and type, and the two Nuxt-free entries. Each exported name in a `.ts` file carries the tag in its doc comment, and each `.vue` file carries it in its first comment. `src/registry.ts` is a new entry that names the registry core.

## Why

The API was shaped by one set of apps. Outside use will show which names, props and slots hold up. The registry core is the likeliest to be promoted first.

## Consequences

- A test fails when a public file or export lacks the tag, and when the README stops saying that everything is experimental.
- Promoting an export to stable needs a CHANGELOG entry.
- Helpers that only the layer's own chrome uses are public too, because the layer is loaded by path.
