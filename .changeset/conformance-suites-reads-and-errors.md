---
'@osdlc/conformance-suites': patch
---

Fix wrong and unclear results of the check:

- A folder in a path is matched whole. A crate that reads its own `tests/<name>/fixtures/` was reported as reading a TypeScript library's fixtures, because `tests/` ends in `ts/`.
- A test may name a section file with a dash, a dot or a capital in its name, and tests in `.js`, `.cjs`, `.jsx`, `.tsx` and `.cts` files count. Before, the check said that no test named the suite. A fixture read from a library folder with an underscore or a capital in its name is now found.
- A JSON file or a manifest that does not parse is a problem that names the file. A manifest without a version is one clear problem.
- `referenceVersion` must be a whole version. `0.2.0 or so` passed.
- A symlink that leads nowhere, or back to a folder above it, no longer stops the check.
- The files that Changesets skips in `.changeset/` (`readme.md` in any case, dotfiles, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) are skipped here too.
- `versionProblems` accepts a `released` that holds only the versions that change, as its documentation says. A family named `constructor` no longer counts as listed in `catchingUp`.
- With `families.json` at the repository root, `./fixtures/x.json` in a test is no longer taken for a suite.

SECURITY.md described another package. It now says what this one runs and reads.
