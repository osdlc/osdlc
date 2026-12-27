# Contributing

Thank you for your interest in `@osdlc/system-model-contract`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a
bug, include the package version, your Node version and the smallest code that shows the problem.
Report security problems in private. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/system-model-contract`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. The tests run on [Vitest](https://vitest.dev) under Node 22 or
later.

1. Install from the repository root: `pnpm install`.
2. Build the package and what it depends on: `pnpm --filter @osdlc/system-model-contract... run build`.
3. Work in the package directory: `cd packages/ts/system-model-contract`.
4. Run the tests: `pnpm test`.

`pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package under Node. Build first.
It is not published. `pnpm run coverage` reports test coverage. It sets no threshold.

Other checks:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

## The registry snapshot

The registry is read from `@osdlc/pack-system`. `tests/registry.snapshot.json` pins what it reads.
When the pack changes on purpose, update the snapshot in the same pull request.

## The `Evidence` type

`Evidence` has the same shape here and in `@osdlc/system-model`. `tests/evidence.test.ts` compares
the two. It is a type test, so a difference fails `pnpm run typecheck`, not `pnpm test`. It reads the
built types of `@osdlc/system-model`, so build first. When it fails, change both types in the same
pull request. [decisions/evidence-type.md](https://github.com/osdlc/osdlc/blob/main/packages/ts/system-model-contract/decisions/evidence-type.md)
says why there are two.

## Code style

- Use TypeScript, ES modules and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and `pnpm run lint` before
  you commit.
- Add a test for each behaviour change or bug fix.
- A new export gets TSDoc, the `@experimental` tag while the package is 0.x, a use in `examples/`
  (which imports the package by name) and a mention in the README. A test checks each of these.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root.
  Start the summary of a breaking change with `**Breaking:**`. Do not edit `version` by hand. See
  [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
