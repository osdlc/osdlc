---
"@osdlc/system-model": patch
---

Fixed in `walkManifests`, `buildDependencyGraph` and `buildSystemGraph`, to match the Rust crate:

- A `Cargo.toml`'s `[target.….dependencies]` tables are read.
- `publish = []` is private.
- `foo = { workspace = true }` takes the `package = "…"` rename from the workspace root. `CargoFact` has a new optional field for it, `workspaceRenames`.
- An `npm:real@…` alias goes by the package it installs, and `owner/repo` is no longer a registry specifier.
- A specifier that is not a string is shown as its JSON instead of `[object Object]`.
- A manifest with an empty name raises no collision or duplicate warning.
- The evidence for a virtual workspace root is `[workspace]`, not `[package]`.

Fixed in detection:

- `excludePaths` also holds for a marker at the root that detection checks on disk, such as `mise.toml`.
- `CargoFact.workspace` comes from the parsed file, when it parses: `[workspace.dependencies]` alone counts, and `[workspace]` inside a string does not.
- A `composer.json`, `CMakePresets.json` or `lefthook.json` that starts with a BOM is read.

Fixed in the runners:

- go-task: a task with a `:` in its name (`docs:serve`) is a task of its own. An apostrophe in a description no longer keeps the comment after it, and one in `deps` no longer joins two names.
- GitHub Actions: `on:` with its list at the same indent is read, so a workflow that cannot be dispatched is no longer listed.
- turbo: `turbo.json` may hold comments and trailing commas. dotnet: `global.json` too.
- nx: in `targetDefaults` the executor's key wins over the target's name, a list of entries is read, and an entry for another executor is not used. A `dependsOn` that names an own target with a `:` resolves.
- VS Code tasks, CMake presets, poe and turbo: a dependency on a task that is not listed is in `dependsOnUnresolved`, not `dependsOn`.
- poe: an argument with `positional = "NAME"` is positional.
- rake: a block that opens and closes on one line no longer puts later tasks in the wrong namespace, nor does a comment that ends in `do`.
- cargo aliases: a crate in `exclude` that a `members` glob matches gets its own aliases, since cargo leaves it out of the workspace.
- just: a `+` parameter with a default is not required.
- mise: a `run` entry that names other tasks is shown as `mise run …` instead of `[object Object]`.
