# Ship as a Nuxt layer, as source

## Decision

The package ships as a Nuxt layer in the shape of the TypeScript package standard, as `@osdlc/ui` and `@osdlc/markdown-ui` do:

- `main` is `./nuxt.config.ts`, and there is no `exports` map.
- `nuxt`, `vue`, `@nuxt/ui` and `tailwindcss` are peer dependencies. They are also dev dependencies, for the tests.
- `files` is an allow-list: `nuxt.config.ts`, `app/`, `app-config.d.ts`, `capabilities/`, `docs/`, `src/`, and the licence and policy files. Tests and examples stay out.
- The `smoke` script is `package-checks layer-smoke`. The package is listed in `nuxtLayers` in `package-checks.json`.
- The layer extends `@osdlc/ui` and depends on it. The old design-system contract file, which restated the ui names, is gone, because the typecheck now sees the real ones.
- The layer keeps `ssr: false`. The frame is a client app with client-only plugins and Tauri APIs.

## Why

Nuxt compiles a layer as source in the host app. A compiled copy would lose auto-import and the Nuxt config merge.

## Consequences

- Code that is not Nuxt code imports by path. `@osdlc/app-frame/src/registry.ts` and `src/index.ts` are the Nuxt-free entries.
- A moved file is a breaking change, since the source tree is the surface.
- The layer no longer sets a dev proxy for `/api`. A host that needs one sets it in its own config.
