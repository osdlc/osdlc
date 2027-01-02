# Contributing

Thanks for your interest in `@osdlc/markdown-blocks`.

## Issues

Report bugs and ask for features in the
[issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the
library version, your runtime (Node or Bun) and version, and the markdown
that shows the problem. Report security problems privately. See
[SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/markdown-blocks`. Open pull requests there. They are reviewed and
merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then
work in the package directory. The tests run on Vitest under Node 22 or
later, on the sources, so they need no build. Build before `pnpm run typecheck`
and `pnpm run smoke`, which resolve the package's own name through `dist/`.

```sh
pnpm install
cd packages/ts/markdown-blocks
pnpm run build
pnpm test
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

## The conformance suite

`packages/conformance/markdown-blocks/` holds the family's conformance
suite, run by this package's `tests/conformance.test.ts` and by the Rust
crate's `tests/conformance.rs`. This package is the family's reference. A new
case goes into the suite first: write its `input` by hand, then run
`pnpm run conformance:write` to write its expected value, and both packages'
tests cover it. Neither package may add a case the other lacks.
[S-conformance-suites](../../../docs/planning/standards/S-conformance-suites.md)
is the standard.

## Code style

- TypeScript, ES modules, and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and
  `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix.
- A new export gets TSDoc and a use in `examples/`, which imports the package
  by name. A test fails if an export has no example.
- An experimental export carries `@experimental` and is listed in the
  README's Stability section. A test checks that the two agree.
- For a change users can see, add a changeset: run `pnpm changeset` at the
  repository root. Start a breaking change's summary with `**Breaking:**`.
  Do not edit `CHANGELOG.md` or `version` by hand. The release writes them.
  See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
