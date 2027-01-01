# vfs-walk

Walk a folder tree through a [`vfs-seam`](https://crates.io/crates/vfs-seam)
`Vfs`, so the same walk runs on a disk, in an in-memory tree in tests, and in
a `wasm32-unknown-unknown` host.

It knows nothing about Markdown or vaults. The caller passes its rules in:

- `skip_names`: names dropped wherever they appear, such as `.DS_Store`.
- `prune_dirs`: folders never entered, such as `.git` or `node_modules`.
- `filter`: the caller's test on each file and folder by its relative path,
  asked before any stat. A folder it refuses is not entered. Rules such as a
  vault's excluded files (Obsidian's `userIgnoreFilters`, for example) get in
  here.
- `symlinks`: list a symlink as a file (the default), list it only when it
  leads to a file inside the root, skip it, or refuse it with an error. A
  symlinked folder is never entered, unless it is the one the walk starts in.
- `errors`: when a folder cannot be listed or a file cannot be statted, carry
  on (the default), carry on and report it (`walk_subtree` returns the
  reports), or fail the walk. When the walk carries on, the folder yields
  nothing, and the file is listed with size 0 and no time.

Entries come back depth first, sorted by name within each folder (`String`
byte order), with the size and modification time from one stat each. The
time is whole nanoseconds; `Entry::mtime_ms_f64` gives the fractional
milliseconds Node's `statSync()` reports, to the last bit. The `stat` module
has the same floats for native callers that hold a `std::fs::Metadata`.

## Install

```sh
cargo add vfs-walk
```

For a native host, also turn on `vfs-seam`'s `native` feature to get
`NativeVfs`:

```sh
cargo add vfs-seam --features native
```

## Quick start

```rust
use std::path::Path;
use vfs_walk::vfs_seam::MemVfs;
use vfs_walk::{Candidate, WalkOptions, walk};

let vfs = MemVfs::new();
vfs.insert("/tree/a.md", "# A")?;
vfs.insert("/tree/b.tmp", "")?;
vfs.insert("/tree/node_modules/x.js", "")?;

let no_tmp = |c: &Candidate<'_>| c.is_dir || !c.name.ends_with(".tmp");
let opts = WalkOptions {
    prune_dirs: vec!["node_modules".into()],
    filter: Some(&no_tmp),
    ..Default::default()
};
let entries = walk(&vfs, Path::new("/tree"), &opts)?;
assert_eq!(entries.len(), 1);
assert_eq!(entries[0].rel, "a.md");
# Ok::<(), Box<dyn std::error::Error>>(())
```

On a native host, pass `&vfs_seam::NativeVfs` instead.

## Symlinks

By default a link is listed whatever it points at, so reading a listed file can
read one outside the root. A caller that reads what it lists, in a folder that
someone else may have written to, asks for `Symlinks::Inside`:

```rust
use vfs_walk::{Symlinks, WalkOptions};

let opts = WalkOptions {
    symlinks: Symlinks::Inside,
    ..Default::default()
};
```

It leaves out a link that leads out of the root or to a folder, or that dangles,
and `Entry::target` says where each listed link leads. `link_target` answers the
same for one path. The answer holds for the moment of the walk: a link changed
before the read is not seen.

## Empty folders

A walk lists files, so a folder with nothing in it does not show. `empty_dirs`
lists those, by the same options and in the same order. A folder that holds only
names the options leave out is not empty, and the root itself is not listed.

```rust
use std::path::Path;
use vfs_walk::vfs_seam::{MemVfs, Vfs};
use vfs_walk::{WalkOptions, empty_dirs};

let vfs = MemVfs::new();
vfs.insert("/out/a/note.md", "")?;
vfs.create_dir_all(Path::new("/out/b/c"))?;
let found = empty_dirs(&vfs, Path::new("/out"), "", &WalkOptions::default())?;
assert_eq!(found, ["b/c"]);
# Ok::<(), Box<dyn std::error::Error>>(())
```

## Stability

This is a 0.x crate. Breaking changes are possible between minor versions and
are listed in the [changelog](CHANGELOG.md).

## Platforms

Linux, macOS and Windows, and `wasm32-unknown-unknown`. Two dependencies:
`vfs-seam` and `thiserror`. The minimum supported Rust version is 1.89.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT License](LICENSE-MIT), at your option.
