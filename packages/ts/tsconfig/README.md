# @osdlc/tsconfig

Strict TypeScript compiler presets: one shared strictness bar, plus presets for
the common package kinds built on it. You use them through `extends`. The
package ships no code.

## Install

```sh
npm install --save-dev @osdlc/tsconfig typescript
```

`pnpm add -D @osdlc/tsconfig typescript` and `yarn add -D @osdlc/tsconfig typescript` work too.

`node-lib` also needs `@types/node`, and `bun-lib` needs `@types/node` and
`@types/bun`. Install them in your package. Without them tsc reports TS2688.

Requires TypeScript 5.7 or later (`build` uses `rewriteRelativeImportExtensions`
and the `${configDir}` template).

## Presets

| Preset | What it is |
|---|---|
| `base` | The shared bar, carrying nothing specific to how a package ships. |
| `source-shipped` | `base` + `allowImportingTsExtensions` and `noEmit`, for source whose imports name the `.ts` file, as in `./x.ts`. |
| `node-lib` | `source-shipped` + the ES2022 runtime and node globals. |
| `bun-lib` | `node-lib` + bun's globals, for a package whose tests or runtime are Bun. |
| `vue` | `source-shipped` + the modern browser, the DOM, `jsx: preserve`, and no ambient types. |
| `build` | The emit options, as a mixin. Not a standalone config. See below. |

## Use

`base` and `source-shipped` differ by two options, and the first needs the
second. TypeScript rejects `allowImportingTsExtensions` unless `noEmit`,
`emitDeclarationOnly` or `rewriteRelativeImportExtensions` is set (TS5096). A
package that imports `./x.ts` uses `source-shipped` (directly or through
`node-lib`, `bun-lib` or `vue`), whether it ships that source or builds it with
the `build` mixin, which rewrites `./x.ts` to `./x.js`. A package that imports
`./x.js` needs neither option, so `base` is enough. The other presets accept
`./x.js` too.

Every preset but `build` resolves modules as a bundler does. tsc then accepts
`./x` with no extension and emits it as written, and Node.js cannot load that,
so write the extension in a package that Node.js runs.

```jsonc
// tsconfig.json — the family preset, then your own per-package facts
{
  "extends": "@osdlc/tsconfig/node-lib",
  "include": ["index.ts", "sync.ts"]
}
```

`lib`, `types`, `jsx` and `include` differ between packages, so a package
still sets the ones where it differs from its preset. It should not repeat
anything the preset already sets.

The emit mixin goes last in an array, after the package's own config:

```jsonc
// tsconfig.build.json
{
  "extends": ["./tsconfig.json", "@osdlc/tsconfig/build"],
  "compilerOptions": { "rootDir": "." }
}
```

TypeScript applies array entries left to right, and the extending file's own
`compilerOptions` last. So `build`'s `noEmit: false` overrides the dev config's
`noEmit: true`, while `rootDir` and `include` come from the package. `build`
declares no `extends` and no `include` on purpose. `presets/build.json` explains
how each would break the build. Set `rootDir` to the folder that holds your
source, `"."` here or `"src"`.

## Adding a preset

Add the file under `presets/`, and add both its `exports` keys (with and
without `.json`) to `package.json`. Then add both names to `tests/resolve.json`.
Without the `exports` entries the preset still resolves by its path inside this
package, but every consumer breaks. `npm run typecheck` (tsc over
`tests/resolve.json`) catches that, for the names listed there.

## Not for framework-generated configs

A config that extends `./.nuxt/tsconfig.json` or `astro/tsconfigs/*` should
keep extending only that. Adding these presets on top would overwrite options
the generator computed, such as `target`, `module` and `moduleResolution` (any
preset but `build`), `lib`, `types` or `jsx` (the ones that set them), and
`noEmit` (`build`).

## Source and releases

Developed and released in
[osdlc/osdlc](https://github.com/osdlc/osdlc/tree/main/packages/ts/tsconfig),
under `packages/ts/tsconfig`. Report issues at
[osdlc/osdlc/issues](https://github.com/osdlc/osdlc/issues).

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
