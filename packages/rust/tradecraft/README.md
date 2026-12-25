# tradecraft

**tradecraft is now [skillwright](https://crates.io/crates/skillwright).**

## Install

Install skillwright instead:

```sh
cargo install skillwright
brew install osdlc/tap/skillwright
npm i -g @osdlc/skillwright
```

`cargo install tradecraft` installs a binary that prints this pointer and
exits with status 1. `cargo add tradecraft` adds a library with only
`tradecraft::NOTICE`, the text of the pointer. `cargo binstall tradecraft` now
builds from source, because there is no prebuilt binary.

skillwright 0.3.7 is the same tool under a new name. The
[README of that version](https://crates.io/crates/skillwright/0.3.7) lists the
renamed files, folders, frontmatter keys and environment variables. skillwright
does not read the old names, so rename them by hand.

Versions up to 0.3.7 are the CLI and its library under the old name. Versions
from 0.4.0 on keep only the notice. The name may be reused for something else
later.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
