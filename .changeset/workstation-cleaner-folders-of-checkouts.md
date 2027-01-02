---
"@osdlc/workstation-cleaner": minor
---

Changed: a target may be a folder of checkouts for every plugin, and `cargo` finds more `target/` folders.

- `cargo`, `node` and a descriptor's `project` entries now search a target that is not itself a checkout, so `"targets": ["~/dev/repos"]` sweeps every repository below it, up to three levels down, with each repository's worktrees and the clones nested in it. Before, such a target gave those plugins nothing and no warning. If you already have one, `cargo` and `node` list rows they did not list before, under the same checks; look at `status` before your next `clean`. `plugins.node.enabled: false` leaves `node`'s out.
- A target that leads to no checkout, a folder that cannot be read, a search that stopped at its depth or time limit, and a repository git does not answer for are now warnings. Each question to git has a 10 second limit, so one stuck repository does not hold up the rest.
- `cargo` finds the `target/` beside any `Cargo.toml` in a checkout, such as `packages/rust/target`, not only the one at its top.
- `cargo` reads the fingerprints of cargo 1.100 and later, which are in a new place. Before, a `target/` built only with such a cargo was never listed, and one first built with an older cargo counted as idle although it was in use.
- `cargo` no longer passes over a `target/` with no `CACHEDIR.TAG` in silence. One beside a `Cargo.toml` that cargo filled, that git ignores and that holds nothing else is a candidate; one with weaker proof is held for review and costed `lost`, so it needs a pick and `--allow discard-user-data`.
- `cargo` and `node` refuse a folder with files git tracks in it, such as a committed `node_modules` (`tracked-files`), or that git cannot be asked about (`git-unknown`).
- `cargo config get`, asked to see whether incremental builds are off, no longer lets rustup install the toolchain a checkout pins.
- Added: `ctx.warn(text)` in a plugin's `discover`, which adds a line to the run's warnings.
