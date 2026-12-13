# review-state planning

Why `@osdlc/review-state` has the shape it has. The [README](../../README.md)
says how to use the package, and the [guide](../guide/getting-started.md)
covers the state and each subcommand.

These files are maintained here, in
[osdlc/osdlc](https://github.com/osdlc/osdlc). Open an issue or a pull request
there.

## Origin

The package began as the review state of the `pr-review` and `pr-respond`
skills in sksizer/dev, which shipped it as a bundled `review-state.mjs`. It is
a package so the skills in osdlc/skills can bundle it from npm at build time.

## Built on ref-lease

The state ref is a lease of [`@osdlc/ref-lease`](../../../ref-lease/README.md):
it fetches the ref, writes each state commit (`state.json` as canonical JSON,
chained to the one before) and runs every write as a
`git push --force-with-lease`. `src/store.ts` keeps what is review state's own:
the shape of `state.json`, one retry after a lost race, the claims, and the
bare cache repository for `--remote <url>` outside a clone. It does not use
ref-lease's `refStore`, whose ref names would differ from `refs/pr-review/<pr>`.
