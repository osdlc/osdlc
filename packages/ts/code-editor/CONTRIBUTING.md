# Contributing

Thanks for your interest in `@osdlc/code-editor`.

## Issues

Report bugs and ask for features in the
[issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the
library version, your browser and Vue versions, your operating system, and a
short file and the steps that show the problem. Report security problems
privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/code-editor`. Open pull requests there. They are reviewed and
merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then
work in the package directory. The tests run on Vitest in jsdom under Node 22
or later and need no network. They run on the source, so they need no build.
The typecheck reads the package's own `dist/`, so build before you run it.

```sh
pnpm install
cd packages/ts/code-editor
pnpm test
```

`pnpm run build` compiles `dist/`. `pnpm run smoke` runs `tests/smoke.mjs`, a
short check of the built package under Node. It is not published.
`pnpm run coverage` reports test coverage.

Other checks:

```sh
pnpm run lint
pnpm run format:check
```

`typecheck` and `build` run `vue-tsc`, which is heavy. Run one at a time.

## Code style

- TypeScript, ES modules, and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and
  `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix.
- A new export gets TSDoc and a use in `examples/`, which imports the package
  by name. A test fails if an export has no example. A component's TSDoc sits
  on its `export` line in `src/vue/index.ts`.
- An experimental export carries `@experimental` and is listed in the README's
  Stability section. A test checks that the two agree.
- A colour is a `--ds-*` variable with a fallback, never a literal. A new
  variable goes in `docs/guide/theming.md`. A test checks both.
- For a change users can see, add a changeset: run `pnpm changeset` at the
  repository root. Start a breaking change's summary with `**Breaking:**`.
  Do not edit `CHANGELOG.md` or `version` by hand. The release writes them.
  See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
