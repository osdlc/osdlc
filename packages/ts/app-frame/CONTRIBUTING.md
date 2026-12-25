# Contributing

Thanks for your interest in `@osdlc/app-frame`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the version, your Nuxt, Nuxt UI and Vue versions, your browser, and the smallest app that shows the problem. Report security problems privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under `packages/ts/app-frame`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, build the packages this one depends on, then work in the package directory. The tests run on Vitest in happy-dom under Node 22 or later. They need no network and no browser.

```sh
pnpm install
pnpm --filter '@osdlc/app-frame^...' --if-present run build
cd packages/ts/app-frame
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
- A new call to Tauri's window, webview or event API needs its permission in `capabilities/shell-windows.json`. `tests/windowPermissions.test.ts` fails until the capability grants the call and the test lists it.
- A component reads `--ds-*` tokens and never a raw colour.
- Every public file carries `@experimental`, and every exported name carries it in its doc comment, after a description of what the export is for. A test fails when the tag or the description is missing.
- The package ships source, so `files` in `package.json` lists each folder that ships. Do not add tests or examples to it.
- For a change that users can see, add a changeset: run `pnpm changeset` at the repository root. Start the summary of a breaking change with `**Breaking:**`. Do not edit `CHANGELOG.md` or `version` by hand after the first release. The release writes them. See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
