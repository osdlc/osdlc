# Contributing

Thanks for your interest in `@osdlc/yaml-splice`.

## Issues

Report bugs and ask for features in the
[issue tracker](https://github.com/osdlc/osdlc/issues). For a bug, include the
library version, your runtime and its version, the YAML input (escape a BOM or
`\r` so it survives copying), and the edits you passed. Report security
problems privately. See [SECURITY.md](./SECURITY.md).

## Pull requests

This package lives in [osdlc/osdlc](https://github.com/osdlc/osdlc) under
`packages/ts/yaml-splice`. Open pull requests there. They are reviewed and
merged there.

## Where a change goes

This package is one of two implementations of the `yaml-splice` conformance
family. The other, the reference, is the Rust crate in
`packages/rust/yaml-splice`. The family's spec and cases are in
`packages/conformance/yaml-splice/`: `SPEC.md` says how a document is read,
and `edit.json` and `edit_path.json` hold the edit cases. Both
implementations run every case.

A change to how YAML is read or edited goes into both implementations, with a
case in the family:

1. Add the case's `name` and `input` to `edit.json` or `edit_path.json`.
2. Make the change in the crate, and write the expected values with its
   generator:

   ```sh
   cd packages/rust
   cargo run -p yaml-splice --example yaml-splice-conformance-write
   ```

3. Make the same change here, so `tests/conformance.test.ts` passes.

Never write an `expect` or an `error` by hand. If this package cannot match a
case yet, give the case a `skip` with a `ts` reason; the test fails once the
case passes, so the skip goes with the fix.

The source follows the crate's layout, one file per crate module: `edit.ts`
(`edit.rs`), `path.ts` and `flow.ts` (`path.rs`, `path/flow.rs`),
`splice.ts` (`splice.rs`), `spans.ts` (the span half of `parse.rs`),
`render.ts` (`render.rs`) and `value.ts` (`value.rs`). `read.ts` is the
reader: the npm `yaml` package's parser and composer, the checks the spec
adds, and the event stream with source offsets that `spans.ts` walks. Keep a
port faithful to the crate, and port its comments with it.

## Running the tests

The repository is a pnpm workspace. Install from the repository root, then
work in the package directory. The tests run on Vitest under Node 22 or
later. No Rust toolchain is needed.

```sh
pnpm install
cd packages/ts/yaml-splice
pnpm run build
pnpm test
```

`pnpm test` runs the Vitest suite. Most tests run the source;
`tests/corpus-dist.test.ts` runs the family's cases on the built package, so
build first.

`pnpm run smoke` runs `tests/smoke.mjs`, a short check of the built package
under Node. It is not published.
`pnpm run coverage` reports test coverage.

Other checks:

```sh
pnpm run typecheck
pnpm run lint
pnpm run format:check
```

From the repository root, `pnpm run check:conformance` checks the family's
files and that both implementations run them.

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
  Do not edit `CHANGELOG.md` or `version` by hand; the release writes them.
  See [packages/README.md](https://github.com/osdlc/osdlc/blob/main/packages/README.md).
- The package shares its major and minor version with the crate; see
  "Library families" in packages/README.md.
