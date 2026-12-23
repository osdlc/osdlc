# Contributing

Thanks for your interest in `@osdlc/markdown-corpus`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues).
For a bug, include these details:

- the library version
- your Node version and operating system
- the call and the inputs that fail

Report security problems in private. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/markdown-corpus`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. The tests run on Vitest, need Node 22 or later, and need no
network. Install from the repository root, build the packages this one depends on, then work in the
package directory:

```sh
pnpm install
pnpm --filter @osdlc/markdown-corpus... build
cd packages/ts/markdown-corpus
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

## Code style

- Write TypeScript as ES modules, with explicit `.ts` import paths.
- Prettier formats the code and oxlint checks it. Run `pnpm format` and `pnpm lint` before you
  commit.
- Add a test for each change in behavior and each bug fix.
- Give each new export a TSDoc comment and an `@experimental` tag. Add it to the list in the
  README. A test checks that the list and the tags agree.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root.
  Start the summary of a breaking change with `**Breaking:**`. Do not edit `CHANGELOG.md` or
  `version` by hand. The release writes them. See
  [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
