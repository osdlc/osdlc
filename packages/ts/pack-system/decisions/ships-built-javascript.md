# The package ships built JavaScript, JSON Schema and the YAML source

## Decision

`./types`, `./packs` and `./validate` point at compiled JavaScript with `.d.ts` files under
`dist/`. `./pack.json` and `./schema/*` point at JSON in `dist/generated/`. The tarball also holds
the YAML source of the pack (`dist/pack.yaml`, `dist/kinds/`, `dist/relations.yaml`). It has no
export entry. Tests, fixtures and `src/` do not ship.

## Why

Node does not load TypeScript from `node_modules`, so `.ts` exports cannot ship. The shared
package shape asks for dist-only ESM with `.d.ts`. The pack's source lives in `src/`, because
`pack-schema build` writes `generated/` beside `pack.yaml` and the build config emits `src/` only.
The YAML is small and readable, and it is the source of the generated files.

`ir` is exported from `./validate` and tagged experimental. It leaks the compiled form, so the
README says most code does not need it.

## Consequences

- `pnpm run build` runs `tsc` and then `scripts/copy-assets.mjs`.
- `tests/fixtures/instance.json` is a real instance with names made generic. It stays out of the
  tarball and is not an example for users.
