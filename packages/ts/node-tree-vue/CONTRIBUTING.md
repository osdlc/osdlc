# Contributing

Thanks for your interest in `@osdlc/node-tree-vue`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the library version, your browser and Vue versions, your operating system, and the source and scope that show the problem. Report security problems privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under `packages/ts/node-tree-vue`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then work in the package directory. The tests run on Vitest in jsdom under Node 22 or later. They need no network and no build. `pnpm run typecheck` needs a build first, because the examples import the package by name.

```sh
pnpm install
cd packages/ts/node-tree-vue
pnpm test
```

- `pnpm run build` compiles `dist/`.
- `pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package under Node. It is not published.
- `pnpm run coverage` reports test coverage.

Other checks:

```sh
pnpm run lint
pnpm run format:check
```

`typecheck` and `build` run `vue-tsc`, which is heavy. Run one at a time.

## Code style

- Use TypeScript, ES modules and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix.
- Give a new export a TSDoc block and a use in `examples/`. The examples import the package by name. A test fails if an export has no example. The TSDoc of a component sits on its `export` line in `src/index.ts`.
- Mark an experimental export with `@experimental`, and list it in the Stability section of the README. A test checks that the two agree.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root. Start the summary of a breaking change with `**Breaking:**`. Do not edit `CHANGELOG.md` or `version` by hand. The release writes them. See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
