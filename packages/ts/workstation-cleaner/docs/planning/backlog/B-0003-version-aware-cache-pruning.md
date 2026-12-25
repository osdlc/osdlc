---
type: backlog
schema_version: '3'
id: B-0003
tags:
  - workstation-cleaner
  - descriptors
  - bun
  - npm
last_reviewed: '2026-12-24'
---
# Prune package caches by version, keeping what lockfiles use

Package caches keep every version they download. On one machine bun's
cache held 6.3 GB in 2,555 package versions, 1,045 of them older versions of a
package that also has a newer one. The shipped `bun` descriptor prunes it with
`bun pm cache prune --max-age 30`, which goes by download time alone: bun
never marks an entry when an install reuses it, so a version a project still
uses goes too, and the next install downloads it again.

The design page
[discuss-cache-version-prune](../../../../../../docs/parley/discuss-cache-version-prune.json)
proposes a version-aware rule instead, as a built-in code plugin modelled on
`toolchains`:

- keep every version that a lockfile under the targets names (`bun.lock`,
  `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, and bun's global
  `~/.bun/install/global/bun.lock`);
- keep the newest N versions of each package, by version order;
- remove the rest that are older than D days;
- refuse every candidate when a lockfile cannot be read, and when a `bun` or
  `bunx` process runs.

The page also records the prior art (bun's own prune, Yarn Classic's
offline-mirror pruning, `cargo-cache --keep-duplicate-crates`, cacache's
`verify({ filter })` for npm later) and the layout of bun's cache.

## Why it waits

Deferred until re-downloads become a real cost. The age-based prune frees most
of the space, and what it removes in error costs one download at the next
install. Take this up when that cost shows: offline or slow-network installs,
CI that reuses the cache, or a cache that refills to the same size soon after
each prune.
