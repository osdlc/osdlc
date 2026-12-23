# Ship as a Nuxt layer, as source

## Decision

The package ships as a Nuxt layer in the shape of the TypeScript package standard, as `@osdlc/ui` does:

- `main` is `./nuxt.config.ts`, and there is no `exports` map.
- `nuxt`, `vue`, `@nuxt/ui` and `tailwindcss` are peer dependencies, with `@codemirror/language` and `@lezer/common`. They are also dev dependencies, for the tests.
- `files` is an allow-list: `nuxt.config.ts`, `app/`, `src/index.ts`, and the licence and policy files. Tests, examples and the old Storybook and playground stay out.
- The `smoke` script is `package-checks layer-smoke`. The package is listed in `nuxtLayers` in `package-checks.json`.

## Why

Nuxt compiles a layer as source in the host app. A compiled copy would lose auto-import and the Nuxt config merge. An `exports` map would hide the layer's files from Nuxt.

## Consequences

- Code that is not Nuxt code imports by path. `@osdlc/markdown-ui/src/index.ts` is the Nuxt-free entry.
- A moved file is a breaking change, since the source tree is the surface.
- A change to a peer range is a breaking change.
