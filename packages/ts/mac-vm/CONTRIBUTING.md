# Contributing

Thanks for your interest in `@osdlc/mac-vm`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues).
For a bug, include these details:

- the library version
- your Node version and operating system
- your Tart version and the image, for a VM that misbehaves
- the call and the inputs that fail

Report security problems in private. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/mac-vm`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. The tests run on Vitest, need Node 22 or later, and need no
network. The unit tests run against a fake `tart` and start no VM. Install from the repository root, build
the packages this one depends on, then work in the package directory:

```sh
pnpm install
pnpm --filter @osdlc/mac-vm... build
cd packages/ts/mac-vm
pnpm test
```

Other checks:

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm coverage
pnpm smoke
```

`pnpm smoke` runs the built package, so run `pnpm build` first.

`tests/integration.test.ts` boots a real VM and runs only with `MAC_VM_INTEGRATION=1` (see the
README). It clones, starts and deletes one VM named `macvm-it-<date>-<time>` and touches no other.

## Code style

- Write TypeScript as ES modules, with explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm format` and `pnpm lint` before you
  commit.
- Add a test for each change in behavior and each bug fix.
- Give each new export a TSDoc comment and an `@experimental` tag. A test checks that every
  export has one.
- Add a line to `CHANGELOG.md` under `[Unreleased]` for a change that users can see.
- Do not use a changeset for the first release. A later change that users can see needs one.
