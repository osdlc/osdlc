# Contributing

Thanks for your interest in `@osdlc/agent-install`.

## Issues

Report bugs and ask for features in the
[issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the
library version, your runtime and its version, the harness and version you
asked for, and the runner (OS and architecture). Report security problems privately. See
[SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/agent-install`. Open pull requests there. They are reviewed and
merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then
work in the package directory. The tests run on [Vitest](https://vitest.dev)
under Node 22.12 or later.

```sh
pnpm install
pnpm --filter @osdlc/agent-install... run build
cd packages/ts/agent-install
pnpm test
```

`pnpm run coverage` reports test coverage. It sets no threshold.

`pnpm run build` compiles the package to `dist/`. `pnpm run smoke` runs
`tests/smoke.mjs`, a short check of the built package under Node. Build first.
It is not published.

Other checks:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

## The installs

The tests never download anything: a fake runner stands in for curl, npm,
tar and the installed CLI (`tests/fake.ts`). To try a real install, run the
built CLI in a throwaway home: `HOME=$(mktemp -d) node bin/agent-install.js
codex`. To change a default version or add a cursor checksum, see
[the guide](./docs/guide/agent-install.md#moving-to-a-new-version).

## The Rust twin

The `agent-install` crate in `packages/rust/agent-install` does the same job
in Rust. Both run one conformance suite,
`packages/conformance/agent-install/suite.json`, and this package is its
reference: `tests/conformance.test.ts` checks this package against it. After
a change to what a plan, a step's line or the command prints, run
`pnpm run conformance:write` to rewrite the suite's expected values, and
commit them with the change. Add a case's input by hand first.

## Code style

- TypeScript, ES modules, and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and
  `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix.
- A new export gets TSDoc, a use in `examples/`, which imports the package by
  name, and a mention in the README.
- For a change users can see, add a changeset: run `pnpm changeset` at the
  repository root. Start a breaking change's summary with `**Breaking:**`.
  Do not edit `CHANGELOG.md` or `version` by hand. The release writes them.
  See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
