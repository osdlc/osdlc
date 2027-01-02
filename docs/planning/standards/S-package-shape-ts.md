# S-package-shape-ts: Package shape, TypeScript

## Purpose

Every TypeScript library under `packages/ts/` has the same shape, so a change
that fixes one library fixes the rest, and a consumer meets the same layout in
each. This standard says what that shape is.

## Rule

- **Dist-only ESM with `.d.ts`.** The tarball ships `dist/` plus the README,
  CHANGELOG, licences, SECURITY and CONTRIBUTING (and a `bin/` or `docs/` a
  library already ships, or the `schemas/` below). No TypeScript source
  ships; a hand-written `.d.ts` is the one exception. Each `exports` entry is
  exactly `{ "types": "./dist/X.d.ts", "default": "./dist/X.js" }`, with no
  `bun` condition. Two other entries are plain paths, which the package check
  reads and does not import: a stylesheet, `"./X.css": "./dist/X.css"`, and a
  JSON Schema, `"./schemas/<name>.json": "./schemas/<name>.json"`. A schema
  sits in a `schemas/` folder that ships in the tarball, every file there has
  that export, and each is generated from the package's source and checked
  in, with a test that fails when it is stale. Bun still works, through the
  compiled `dist/`. The tarball ships no source maps, since they would point
  at the unshipped source.
- **Node 22 or later**, as each library's `engines.node` says. A library's
  range is never wider than a workspace dependency's, so the ones that depend on
  `@osdlc/typed-git` carry its `^22.22.2 || ^24.15.0 || >=26.0.0`.
- **Vitest under Node** for every test, with a `vitest.config.ts` in the
  library. No script invokes `bun`, and `@types/bun` is not a dependency.
- **pnpm** installs and runs the scripts.
- **Build first.** Libraries resolve each other, and their own name, through
  `exports` to `dist/`. `tsconfig.json` has no `customConditions`, and no
  `paths` entry maps to a file outside the package (a sibling's source
  included), so the build config adds no bun types. A library's `vitest.config.ts` may alias its
  own name to its source, so its examples run on the source without a build.
- **Metadata.** `author` is `sksizer`, and `license` is `MIT OR Apache-2.0`,
  the one licence every library declares.
- **Source in `src/`, tests in `tests/`, examples in `examples/`.** No
  TypeScript sits at the package root but `vitest.config.ts`, and no
  `*.test.ts` sits under `src/`. `tsconfig.build.json` emits `src` with
  `rootDir: "src"`, so `src/a/b.ts` becomes `dist/a/b.js`. `examples/` holds a
  `*.test.ts` that runs the README example through the package name. Docs live
  in `docs/planning/`, with a README index, and a user guide in `docs/guide/`,
  which the site publishes under the library's page. Each guide page has a
  `title` in its frontmatter; without one the whole site fails to build.
- **The same scripts and files.** `typecheck` checks the source and the build
  config: `tsc --noEmit && tsc -p tsconfig.build.json --noEmit`, with `vue-tsc`
  in place of `tsc` in a library that has a Vue single-file component under
  `src/`, since `tsc` cannot read a `.vue` file. `smoke` runs `tests/smoke.mjs`, the CHANGELOG starts
  `# @osdlc/<name>` and has a dated heading for the version in `package.json`, the README has `## Install` and `## Licence`, and
  `.gitignore` lists `node_modules/`, `dist/` and `coverage/`. There is no
  coverage threshold.
- **One lint config and one catalog.** `.oxlintrc.json` at the repository root
  is the only one; oxlint finds it from every package. A third-party version
  that more than one package uses, and the shared dev tooling, is pinned once
  in `pnpm-workspace.yaml`'s `catalog:` and written `"catalog:"` in the
  package. `pnpm pack` turns `catalog:` and `workspace:` into versions in the
  packed manifest.
- **The config packages** (`tsconfig`, `prettier-config`) ship JSON and no
  code. They are exempt from the build, test, `src/`, examples and smoke
  rules, and are ESM with an `exports` map, `sideEffects: false`, SECURITY.md
  and CONTRIBUTING.md.

## Nuxt layer shape

A Nuxt layer is a package that a Nuxt app uses with `extends` in its
`nuxt.config.ts`. It has components, composables and config, and Nuxt compiles
them in the host app. Nuxt reads them as source, so a layer has no build. It
keeps the rules of the library shape that still apply: ESM, Node 22 or later,
Vitest under Node, pnpm, the metadata, the catalog, the docs and the README
sections. The rules below replace the dist-only rules.

A package is a layer when its folder name is in `nuxtLayers` in the root
`package-checks.json`. The default is the empty list.

- **Source ships.** The tarball holds `nuxt.config.ts`, the layer folders (such
  as `app/` and `server/`), the README, the CHANGELOG and the licences. It has
  no `dist/`, no tests, no stories and no source maps.
- **A `files` allow-list.** `files` names each file and folder that ships. It
  lists `nuxt.config.ts`. It does not list `.` or `*`. A test or a story
  folder stays outside the list.
- **Entry.** `nuxt.config.ts` is at the package root, and `"main"` is
  `"./nuxt.config.ts"`. `extends` finds a layer by its path, so the package
  has no `exports` map. An `exports` map would hide the layer's files from
  Nuxt. Code that other apps import by name needs an `exports` map, so it
  belongs in a library, not in a layer.
- **Peers.** `nuxt`, `vue` and `@nuxt/ui` are `peerDependencies`, and none is
  a `dependency`. The host app owns them, so the app has one copy of each. A
  peer range states which versions work, as for a library, so it is literal
  and not `catalog:`. The layer may list them in `devDependencies` for its own
  tests. Other dependencies follow the library rules.
- **Version rules.** A peer range is as wide as the layer works with. The
  layer is `0.x` while its APIs are experimental. A change to a peer range, to
  a component name or prop, or to a config key is a breaking change. A moved
  library ships experimental, as for every library.
- **Smoke test.** The `smoke` script is `package-checks layer-smoke`. It
  packs the layer, makes a scratch Nuxt app outside the workspace that extends
  the tarball, installs the app with pnpm, and runs `nuxt build`. The layer's
  workspace dependencies install from local tarballs, since a release bumps
  them together and the new versions are not on npm yet. The build
  must write `.output/nitro.json`. If the layer has `tests/smoke/app.vue`, that
  file is the app's `app.vue`, so the build can use the layer's components.
- **Scripts.** `typecheck` is not fixed for a layer, because `tsc` cannot read
  a Nuxt app. A layer may use `nuxt typecheck`.
- **Catalog and CI.** `nuxt` and `@nuxt/ui` are in the pnpm catalog. The
  packages CI runs the smoke script of each picked package in its `smoke` step,
  and a package that is not a layer does not run it. Node 22 or later and the
  pnpm store cache that the job already sets are all that the smoke needs.

Prior art: Nuxt's layer guide (`nuxt.com/docs/guide/going-further/layers`) says
to name `nuxt.config.ts` in `main` and to publish source. The published layer
`docus` does this: `main` is `./nuxt.config.ts`, it has no `exports`, and
`nuxt` is a peer.

## Enforcement

[`@osdlc/package-checks`](../../../packages/ts/package-checks/README.md)
holds the checks, as functions over data that `package-checks ts` reads from
each package and from its packed tarball. The root `package-checks.json`
names the config packages (`tsconfig`, `prettier-config`).

```sh
pnpm run build
pnpm run check:packages
```

For a layer, `package-checks ts` checks the layer shape and runs publint on the
tarball. It does not run Are The Types Wrong or the clean consumer, since a
layer has no entry to import.

CI runs the same two steps in `.github/workflows/ts-packages-ci.yml`, which
`packages-ci.yml` calls, and again before a publish in
`ts-packages-release.yml`. The check
also packs each library, runs publint and Are The Types Wrong on the tarball,
and loads it in a clean consumer project. Review checks that a schema has the
test that fails when it is stale.

## Exemptions

The two config packages, `tsconfig` and `prettier-config`, ship JSON and no
code. They are exempt from the build, test, `src/`, examples and smoke rules,
and keep the config-package rules instead (see the last rule above). A Nuxt
layer keeps the layer rules instead of the dist-only, `src/`, examples and
`tests/smoke.mjs` rules. No other package is exempt.
