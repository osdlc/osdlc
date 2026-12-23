# Contributing

Thank you for your interest in `@osdlc/pack-system`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a
bug, include the package version, your Node version and the smallest pack that shows the problem.
Report security problems in private. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under `packages/ts/pack-system`.
Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. The tests run on [Vitest](https://vitest.dev) under Node 22 or
later.

1. Install from the repository root: `pnpm install`.
2. Build the package and what it depends on: `pnpm --filter @osdlc/pack-system... run build`.
3. Work in the package directory: `cd packages/ts/pack-system`.
4. Run the tests: `pnpm test`.

`pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package under Node. Build first.
It is not published. `pnpm run coverage` reports test coverage. It sets no threshold.

Other checks:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

## The generated files

`src/generated/` is built from `src/pack.yaml`, `src/kinds/` and `src/relations.yaml`. Do not edit
it. After a change to the pack, build `pack-schema`, regenerate, then build the package:

```sh
pnpm --filter @osdlc/pack-schema run build
pnpm --filter @osdlc/pack-system run generate
pnpm --filter @osdlc/pack-system run build
```

A test fails when `src/generated/` is out of date. A release changes the version in `package.json`, `src/pack.yaml` and `src/generated/pack.json`
together. A test checks that the three agree. The README says what counts as a breaking change.

## Code style

- Use TypeScript, ES modules and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and `pnpm run lint` before
  you commit.
- Add a test for each behaviour change or bug fix.
- A new export gets TSDoc, the `@experimental` tag while the package is 0.x, a use in `examples/`
  (which imports the package by name) and a mention in the README. A test checks each of these.
- A helper that no consumer needs stays out of `src/packs.ts` and `src/validate.ts`.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root.
  Start the summary of a breaking change with `**Breaking:**`. Do not edit `version` by hand. See
  [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
