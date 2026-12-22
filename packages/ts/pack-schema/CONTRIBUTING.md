# Contributing

Thank you for your interest in `@osdlc/pack-schema`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a
bug, include the package version, your Node version and the smallest pack that shows the problem.
Report security problems in private. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under `packages/ts/pack-schema`.
Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. The tests run on [Vitest](https://vitest.dev) under Node 22 or
later.

1. Install from the repository root: `pnpm install`.
2. Build the package and what it depends on: `pnpm --filter @osdlc/pack-schema... run build`.
3. Work in the package directory: `cd packages/ts/pack-schema`.
4. Run the tests: `pnpm test`.

`pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package under Node. Build first.
It is not published. `pnpm run coverage` reports test coverage. It sets no threshold.

Other checks:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

## The generated test packs

The packs in `tests/fixtures/` keep their `generated/` folders in git. If a change to the emitters
changes them, run the built command on each pack. Do not edit the generated files.

```sh
node bin/pack-schema.js build tests/fixtures/base
node bin/pack-schema.js build tests/fixtures/acme --pack base=tests/fixtures/base
node bin/pack-schema.js build tests/fixtures/intent
```

A test fails when a generated folder is out of date.

## Code style

- Use TypeScript, ES modules and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and `pnpm run lint` before
  you commit.
- Add a test for each behaviour change or bug fix.
- A new export gets TSDoc, the `@experimental` tag while the package is 0.x, a use in `examples/`
  (which imports the package by name) and a mention in the README. A test checks each of these.
- A helper that no consumer needs stays out of `src/index.ts` and the `./ir` entry.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root.
  Start the summary of a breaking change with `**Breaking:**`. Do not edit `version` by hand. See
  [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
