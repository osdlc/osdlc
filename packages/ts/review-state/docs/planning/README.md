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

## Open questions

- The compare-and-swap writes in `src/store.ts` could use
  [`@osdlc/ref-lease`](../../../ref-lease/README.md), which does the same
  through `git push --force-with-lease`.
