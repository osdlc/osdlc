# Name, licence and supported platforms

## Decision

- The package is `@osdlc/ui`.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- It supports the Nuxt 4 and Nuxt UI 4 versions named in `peerDependencies`. The tests run under Node 22 or later.

## Why

On 2026-12-20 the npm name `@osdlc/ui` held only placeholder versions. The unscoped `ui` on npm is an unrelated package. The scope `@osdlc` is the home of the other libraries in this repository, such as `@osdlc/panes-vue`.

The package is a Nuxt layer, not a Vue library. The name has no `-vue` or `-nuxt` suffix, because the components, the tokens and the config are one unit and the layer is the only way to use it.

## Consequences

- The first published version is 0.11.3. In 0.x, a minor release may break a stable export. Each such break is listed in the CHANGELOG.
