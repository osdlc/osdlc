# Contributing

Thanks for your interest in `@osdlc/app-frame-terminal`.

## Issues

Report bugs and ask for features in the [issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the version, your Nuxt, Vue and `@osdlc/app-frame` versions, your browser or Tauri version, and the smallest app that shows the problem. Report security problems privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under `packages/ts/app-frame-terminal`. Open pull requests there. They are reviewed and merged there.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, build the packages this one depends on, then work in the package directory. The tests run on Vitest in jsdom under Node 22 or later. They need no network and no browser.

```sh
pnpm install
pnpm --filter '@osdlc/app-frame-terminal^...' --if-present run build
cd packages/ts/app-frame-terminal
pnpm test
```

- `pnpm run typecheck` runs `vue-tsc`.
- `pnpm run lint` and `pnpm run format:check` check style.
- `pnpm run storybook:build` and `pnpm run storybook:e2e` build the stories and run the browser specs. They need Chromium and a Rust toolchain. See the README.
