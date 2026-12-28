# glob-intersect

Path-pattern overlap engine: do two globs share a common matching path?
A pure core (segment automaton + synchronized product) that produces a
witness path for an overlap, plus an optional filesystem layer (the `fs`
feature, on by default).

This is the Rust peer of [`@osdlc/intersect`](../../ts/intersect). Both are
checked against one conformance suite,
`packages/conformance/intersect/suite.json` in the repository, whose expected
values the TypeScript package writes. A change to the suite runs against both.
`packages/conformance/intersect/README.md` describes it.

Every function that reads a pattern returns `Result<_, Error>`. A pattern with
unsupported syntax (number ranges, a `{...}` or `[...]` that holds a `/`,
extglobs) or with `{` groups nested more than 64 deep is refused, and
`Error::code()` gives the same code string as the TypeScript package. The path
given to `matches` and `which_match` is read as a literal name, not a glob.

## Install

From crates.io:

```sh
cargo add glob-intersect
```

## Quick start

```rust
use glob_intersect::{Options, intersects, witness};

let o = Options::default();
assert!(intersects(&["src/**/*.ts"], &["src/api/handler.ts"], o)?);
assert!(!intersects(&["src/api/**"], &["src/web/**"], o)?);
assert_eq!(
    witness(&["src/api/**"], &["src/**/handler.ts"], o)?.as_deref(),
    Some("src/api/handler.ts"),
);
# Ok::<(), glob_intersect::Error>(())
```

## Does one set hold another?

`contains(outer, inner, options)` says whether `outer` matches every path
`inner` matches. If it does not, `Containment::Not` names a path it misses.
`outer` is read as a union.

```rust
use glob_intersect::{Containment, Options, contains};

let o = Options::default();
assert!(contains(&["src/**"], &["src/api/*.ts"], o)?.holds());
assert!(contains(&["a/*.ts", "a/*.js"], &["a/*.{ts,js}"], o)?.holds());
assert_eq!(contains(&["src/api/**"], &["src/*.ts"], o)?, Containment::Not("src/a.ts".into()));
# Ok::<(), glob_intersect::Error>(())
```

The crate does not know a file from a folder. `src/**` also matches the path
`src`, so `src/**/*` does not hold it, and the witness is `src`. To ask only
about what is under the folder, write the inner pattern as `src/**/*`.

Some patterns take exponential time to compare this way. `contains` counts its
work for each inner pattern and returns `Error::PatternTooComplex` past a fixed
limit.

## License

Licensed under either of MIT ([LICENSE-MIT](LICENSE-MIT)) or Apache-2.0
([LICENSE-APACHE](LICENSE-APACHE)), at your option.
