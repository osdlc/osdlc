# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.7.0] - 2026-12-28

### Changed

- **Breaking:** a store that is the repository it is asked about, or is inside
  it, no longer grants that repository trust, since the repository could write
  its own grant. `trust` fails with the new `TrustError::StoreInRepository`, and
  `is_trusted` and the gate read a grant there as none. A per-run flag,
  `untrust` and `list` work as before. A home folder that is itself a repository
  can no longer be trusted while the store is under it.

### Added

- `TrustStore::share_with_worktrees`: a linked worktree shares the grant of its
  main checkout, when that checkout has it registered. Off unless it is called.

## [0.6.4](https://github.com/osdlc/osdlc/compare/trust-repo/v0.6.3...trust-repo/v0.6.4) - 2026-12-28

### Other

- Take turns between processes, name a stranded file on Windows, and pass the kept file on

### Fixed

- A root whose real path is too long for the system to name is refused with
  `TrustError::Resolve`. Such an untrusted folder could count as trusted when a
  folder beside it was.

## [0.6.3](https://github.com/osdlc/osdlc/compare/trust-repo/v0.6.2...trust-repo/v0.6.3) - 2026-12-24

### Other

- updated the following local packages: etag-write

## [0.6.2](https://github.com/osdlc/osdlc/compare/trust-repo/v0.6.1...trust-repo/v0.6.2) - 2026-12-13

### Other

- update Cargo.toml dependencies

## [0.6.1](https://github.com/osdlc/osdlc/compare/trust-repo/v0.6.0...trust-repo/v0.6.1) - 2026-12-06

### Other

- updated the following local packages: etag-write

## [0.6.0](https://github.com/osdlc/osdlc/compare/trust-repo/v0.5.0...trust-repo/v0.6.0) - 2026-11-30

### Other

- No code change. The version moves to 0.6.0 so it keeps the major.minor of its TypeScript twin, `@osdlc/trust-repo`, which went to 0.6.0 in the release of [#1016](https://github.com/osdlc/osdlc/pull/1016).

## [0.5.0] - 2026-11-27

First release on crates.io. The Rust port of the whole-repository part of
`@osdlc/trust-repo`, numbered with it: 0.5.0 matches the TypeScript package's
0.5 line, and the two share one store on disk.

### Added

- `TrustStore`, a folder of marker files with one per trusted repository, kept
  under the XDG state home outside every checkout, and `trust_store_dir`, which
  finds it from the variables and home folder the caller passes in.
- `resolve_exec_gate`, the rule that combines the store with a per-run flag into
  whether a repository's own scripts may run, and `withheld_hint`, the message
  that says how to grant trust.
- The crate reads no environment and starts no program, so a test never touches
  the real store.

Not ported: per-scope grants, the standing policy, and `tighten`.
