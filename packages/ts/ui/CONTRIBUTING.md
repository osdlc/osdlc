# Contributing

Thanks for your interest in `@osdlc/ui`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the version, your Nuxt, Nuxt UI and Vue versions, your browser, and the smallest page that shows the problem. Report security problems privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under `packages/ts/ui`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then work in the package directory. The tests run on Vitest in happy-dom under Node 22 or later. They need no network and no browser.

```sh
pnpm install
cd packages/ts/ui
pnpm test
```

- `pnpm run typecheck` runs `nuxt prepare` and then `vue-tsc`.
- `pnpm run smoke` packs the layer, installs it in a scratch Nuxt app, and builds that app. It needs the network.
- `pnpm run coverage` reports test coverage.
- `pnpm run lint` and `pnpm run format:check` check style.

`typecheck` and `smoke` are heavy. Run one at a time.

## Code style

- Use TypeScript and ES modules.
- Prettier formats the code and oxlint checks it. Run `pnpm run format` and `pnpm run lint` before you commit.
- Add a test for each behaviour change or bug fix.
- A component reads tokens and never a raw colour. A new token needs an entry in [docs/guide/design-system.md](./docs/guide/design-system.md) in the same change.
- Every public file carries `@experimental` in a comment while the package ships all of its exports as experimental. A test checks that no file is missing the tag.
- A new public name uses the `Ds` prefix (`--ds-` for a token). Do not add a name to the deprecated `D` aliases. `node scripts/generate-compat.mjs` regenerates them, and a test fails when they are stale.
- The package ships source, so `files` in `package.json` lists each folder that ships. Do not add tests, stories or screenshots to it.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root. Start the summary of a breaking change with `**Breaking:**`. Do not edit `CHANGELOG.md` or `version` by hand after the first release. The release writes them. See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
