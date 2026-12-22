# Ship as a Nuxt layer, as source

## Decision

The package ships as a Nuxt layer in the shape of the TypeScript package standard:

- `main` is `./nuxt.config.ts`, and there is no `exports` map.
- `nuxt`, `vue`, `@nuxt/ui` and `tailwindcss` are peer dependencies. They are also dev dependencies, for the tests.
- `files` is an allow-list. It names `nuxt.config.ts`, `app/`, `compat/`, `src/index.ts`, `src/testing/`, `docs/`, the scripts that consumers run, and the licence and policy files. Tests, stories and screenshots stay out.
- The `smoke` script is `package-checks layer-smoke`. It packs the layer and builds it in a fresh Nuxt app.
- The package is listed in `nuxtLayers` in `package-checks.json`.

## Why

Nuxt compiles a layer as source in the host app. A compiled copy would lose auto-import and the Nuxt config merge. An `exports` map would hide the layer's files from Nuxt. Published layers such as `docus` take the same shape.

## Consequences

- Code that is not Nuxt code imports by path: `@osdlc/ui/src/index.ts` is the headless entry. It ships as TypeScript.
- A moved file is a breaking change, since the source tree is the surface.
- A change to a peer range is a breaking change.
