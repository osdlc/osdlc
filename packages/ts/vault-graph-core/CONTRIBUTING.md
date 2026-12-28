# Contributing

Thanks for your interest in `@osdlc/vault-graph-core`.

This package is private and temporary: its parts will move into other libraries, so open an
[issue](https://github.com/osdlc/osdlc/issues) before you work on a larger change. Report security
problems in private. See [SECURITY.md](./SECURITY.md).

## Running the tests

The repository is a pnpm workspace. Install from the repository root, build this package and the
ones it depends on, then work in the package directory:

```sh
pnpm install
pnpm --filter @osdlc/vault-graph-core... build
cd packages/ts/vault-graph-core
pnpm test
```

Other checks:

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm smoke
```

`pnpm smoke` runs the built package, so run `pnpm build` first.
