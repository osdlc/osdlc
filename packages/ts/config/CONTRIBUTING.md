# Contributing

Thanks for your interest in `@osdlc/config`.

## Issues

Report bugs and ask for features in the
[issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the
library version, your Node version, your operating system, and a minimal
example. Report security problems privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/config`. Open pull requests there. They are reviewed and merged
there.

The file format is stated in
[`packages/conformance/config/SPEC.md`](https://github.com/osdlc/osdlc/blob/main/packages/conformance/config/SPEC.md).
A change to what a file may hold changes the spec, the suite and this package
in one pull request. A key goes into the project file only when a person
decides its value, nothing can find it in the repository, and something reads
it. A setting of one tool belongs to that tool, not here.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then
work in the package directory. The tests run on Vitest under Node, against the
TypeScript source. `@osdlc/config-layers` resolves through its built `dist/`,
so build it first.

```sh
pnpm install
pnpm --filter '@osdlc/config...' run build
cd packages/ts/config
pnpm test
```

`pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package
under Node. It is not published. `pnpm run coverage` reports test coverage.

Two files are generated and checked in, and a test fails when either is stale:

```sh
pnpm run conformance:write   # the expected values in packages/conformance/config/suite.json
pnpm run schemas:write       # schemas/project.json and schemas/portfolio.json
```

Write a new conformance case's `name` and `input` by hand, then run the
generator. Never write an `expect` or an `error` by hand.

Other checks:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

## Code style

- TypeScript, ES modules, and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and
  `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix. A test never reads the real
  project it runs in: it makes a temporary folder and passes `env: {}`.
- A fault a reader reports has a kind from `PROBLEM_KINDS`. A new kind goes
  into the spec's table and the suite in the same change.
- File finding, reading and merging go through `@osdlc/config-layers`.
- For a change users can see, add a changeset: run `pnpm changeset` at the
  repository root. Start a breaking change's summary with `**Breaking:**`.
  Do not edit `CHANGELOG.md` or `version` by hand. The release writes them.
  See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
