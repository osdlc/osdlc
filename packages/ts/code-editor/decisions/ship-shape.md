# A compiled library, not a Nuxt layer

## Decision

The package ships compiled JavaScript, declarations and one stylesheet in `dist/`, with two entries:

- `@osdlc/code-editor` has the CodeMirror extensions and needs no framework.
- `@osdlc/code-editor/vue` has the `CodeSurface` component. `vue` is an optional peer.

`@codemirror/state`, `@codemirror/view` and `@codemirror/language` are peers. The other CodeMirror
packages are dependencies. Nothing is bundled.

## Why

The code was a Nuxt layer before it came here, but it uses nothing from Nuxt or Nuxt UI, and hosts
import the diff functions and types by name.
[S-package-shape-ts](https://github.com/osdlc/osdlc/blob/main/docs/planning/standards/S-package-shape-ts.md)
puts code that is imported by name in a library.

A host's extensions must come from the same `@codemirror/state` as the editor's, or CodeMirror
rejects them. A peer dependency lets the host own that copy.

## Consequences

- A Nuxt host imports `CodeSurface` where it uses it, or registers it once. There is no auto-import.
- A Nuxt layer cannot set Vite options for its host through this package. The
  [Vite and Nuxt guide](../docs/guide/vite-and-nuxt.md) gives the ones a host may need.
