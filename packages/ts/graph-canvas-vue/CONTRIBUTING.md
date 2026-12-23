# Contributing

Thanks for your interest in `@osdlc/graph-canvas-vue`.

## Issues

Report bugs and ask for features in the
[issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include:

- The library version.
- Your browser and your Vue version.
- Whether it is 2D or 3D.
- Your operating system.
- The graph and the steps that show the problem.

Report security problems privately. See
[SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/graph-canvas-vue`. Open pull requests there. They are reviewed and
merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then
work in the package directory. The tests run on Vitest in jsdom under Node 22
or later and need no network. They run on the source, so they need no build.
The two renderers are replaced by recorders, because jsdom has no canvas or
WebGL.

```sh
pnpm install
cd packages/ts/graph-canvas-vue
pnpm test
```

Build before you run the smoke check:

```sh
pnpm run build
pnpm run smoke
```

`pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package
under Node. It is not published.
`pnpm run coverage` reports test coverage.

Other checks:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

`typecheck` and `build` run `vue-tsc`, which is heavy. Run them one at a time.

## Code style

- TypeScript, ES modules, and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and
  `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix.
- A new export gets TSDoc and a use in `examples/`, which imports the package
  by name. A test fails if an export has no example. The component's TSDoc sits
  on its `export` line in `src/index.ts`.
- An experimental export or member carries `@experimental` and is listed in the
  README's Stability section. A test checks that the two agree.
- For a change users can see, add a changeset: run `pnpm changeset` at the
  repository root. Start a breaking change's summary with `**Breaking:**`.
  Do not edit `CHANGELOG.md` or `version` by hand. The release writes them.
  See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
