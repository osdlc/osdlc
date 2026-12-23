# Contributing

Thanks for your interest in `@osdlc/frontmatter-edit`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the library version, your Node.js version, the note or YAML text (escape a byte-order mark or `\r` so it survives copying), and the changes you passed. Report security problems privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under `packages/ts/frontmatter-edit`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then work in the package directory. The tests run on Vitest under Node 22 or later.

```sh
pnpm install
pnpm --filter @osdlc/frontmatter-lossless run build
cd packages/ts/frontmatter-edit
pnpm test
```

The package depends on `@osdlc/frontmatter-lossless`. Build that package first: the tests, the typecheck and the build read its `dist/`.

- `pnpm run build` compiles `dist/`.
- `pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package under Node. It is not published.
- `pnpm run coverage` reports test coverage.

Other checks. Run the build first, because the examples import the package by name and the typecheck reads its `dist/`:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

## Code style

- Use TypeScript, ES modules and explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix.
- Give a new export a TSDoc block and a use in `examples/`. The examples import the package by name. A test fails if a value export has no example.
- Mark an experimental export with `@experimental`, and list it in the Stability section of the README. A test checks that the two agree.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root. Start the summary of a breaking change with `**Breaking:**`. See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
