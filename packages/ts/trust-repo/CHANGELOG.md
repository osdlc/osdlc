# @osdlc/trust-repo

## [Unreleased]

## [0.7.0] - 2026-12-30

### Changed

- 1e5fdb7: **Breaking:** a store that is the repository it is asked about, or is inside it, no longer grants that repository trust, since the repository could write its own grant. `trust` rejects with the new `TrustStoreInRepositoryError`, and `isTrusted` and the gates read a grant there as none. A per-run flag, `untrust`, `untrustAll` and the lists work as before. A home folder that is itself a repository can no longer be trusted while the store is under it; keep the store elsewhere or use the per-run flag.

  Added `shareWorktrees` for `trustStore`: a linked git worktree shares the grant of its main checkout, when that checkout has it registered. It is off by default.

## [0.6.5] - 2026-12-28

### Fixed

- 563b353: `list` and `listGrants` leave out a grant an older release made for a repository key or a scope that is now refused, such as one with a control character from U+0080 to U+009F. It has not counted since 0.6.3, and `untrust` refused the key that `list` gave.

## [0.6.4] - 2026-12-25

### Changed

- f56ceb8: Fixed:

  - `list`, `listGrants` and `untrustAll` find every grant `isTrusted` accepts. They left out a repository whose path holds a newline or ends in a carriage return.
  - A marker is a grant only when it holds the root, and for a scope the scope, it is named after. `isTrusted` took any marker whose first line was not blank, so a damaged one was trusted but not listed. If a tool now asks about such a repository, run its `trust` again.
  - A repository whose folder name is longer than 220 characters can be trusted. `trust` failed with `ENAMETOOLONG`, for one scope from 232 characters on. The marker's name now takes the first 220 characters of the folder's name, and the `.scopes` folder's name the first 231. Grants made before keep their place.
- Updated dependencies:
  - @osdlc/command-seam@0.16.3
  - @osdlc/path-guard@0.3.3
  - @osdlc/typed-git@0.25.3

### Security

- fa0027e: a path no longer passes for another one through a link whose target holds a `..`, or through folders deeper than the operating system's path limit.

  - `nodeGuard` and `nodeResolver` in `@osdlc/path-guard` read a `..` in a link's target as the OS does, on Linux and macOS. They folded it as text, so a file outside the root could count as inside. On macOS a real path now has the case each name has on disk.
  - On Linux and macOS, a path that is, or whose links lead to one that is, too long for the operating system is `unresolvable`: `PathGuard.resolve` and `PathGuard.realPath` throw a `PathError` of that kind, `tryResolve` returns null and `contains` answers false. The part beyond the limit was read as missing. A `Resolver` of your own reports such a path with an error whose `code` is `ENAMETOOLONG`.
  - `@osdlc/trust-repo` refuses a root that is or leads to such a path: every store method and the gate reject it with that `PathError`, and so does a policy with `paths` rules. A `paths` pattern like that matches nothing. In both cases above a folder could count as trusted because another one was. On macOS a grant made for a root typed in another case than the disk's no longer counts; run the tool's `trust` again.
  - `@osdlc/agent-seat`, `@osdlc/markdown-vault-bases` and `@osdlc/rule-review` handle the new error: such a path is no other path's equal, lies outside the vault, and is not read.

## [0.6.3] - 2026-12-23

### Changed

- 9ab1a20: Fixed:

  - `tighten`, which `trust` calls, changes the modes of the store's own folders and markers only. It used to set any other file or folder in the store directory to 0600, and to change the target of a symlink there.
  - A `..` after a symlink is followed as the OS follows it, on Linux and macOS, in a root and in a `paths` pattern: `link/../app` is the `app` beside the link's target. It used to name the `app` beside the link, so a grant could land on another folder. If you trusted a path like that, check `list()`: the old grant is still on the folder beside the link. A `resolveRoot` passed to `expandTrustPath` can now be given a path that holds a `.`, a `..` or an extra `/`.
  - The policy trims and checks a scope as the store does, and trims the keys of `policy.scopes`, so `'just '` finds the `just` rules. `policyDecision` and `trustDecision` now always throw a `TypeError` for a scope the store refuses, and so does `policyExecGate`, except with `flag: false`.
  - A scope or repository key that holds a control character from U+0080 to U+009F is refused, as documented. A grant already made with one no longer counts; `untrustAll` removes such a scope's.
  - In a `paths` glob, `**` matches a folder name that holds a newline, and `?` matches any one Unicode code point, such as 😀.
- Updated dependencies:
  - @osdlc/command-seam@0.16.1
  - @osdlc/etag-write@0.3.2
  - @osdlc/path-guard@0.3.2
  - @osdlc/tiered-dirs@0.5.1
  - @osdlc/typed-git@0.25.1

## 0.6.2

### Patch Changes

- 0e9386e: The `origin` owner lookup in `@osdlc/trust-repo/git` sets `core.fsmonitor=false`, hooks off and the scrubbed config variables through typed-git's client `config` and `env` options, in place of a runner that rewrote each argv. git runs with the same settings.
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0

## 0.6.1

### Patch Changes

- Updated dependencies [fba8690]
  - @osdlc/typed-git@0.24.0

## 0.6.0

### Minor Changes

- f65f8b3: **Breaking:** the `TrustStore` interface now has overloads that take
  `{ repo }` beside a path. Code that implements `TrustStore` itself must
  provide them, or delegate to the store `trustStore()` returns instead.
  
  A grant can now name a repository as well as a folder. Pass
  `{ repo: 'github.com/acme/api' }` wherever a store method, `resolveExecGate`,
  `trustDecision`, `policyDecision` or `policyExecGate` takes a root. This is for
  a clone a tool may prune and make again in another folder: a grant on its path
  would be lost each time, a grant on its name is not.
  
  A repository key is trimmed and lower-cased, and must be `host/owner/name`
  with a real host name. A name ending in `.git` is refused, so
  `github.com/acme/api.git` and `github.com/acme/api` are never two grants.
  `parseTrustRepo` checks a key and throws a `TypeError` a command line can
  report as a usage error. A repository and a folder never
  share a grant: a folder named `github.com/acme/api` is still a path. Scopes
  work the same for both.
  
  `trust` results and `listGrants` entries now carry `kind`, `path` or `repo`.
  `list` and `listGrants` return folders first, then repositories. In a policy,
  `paths` never matches a repository, and `owners` matches the host and owner
  the key names, without calling `ownerOf`. A store written before reads as it
  did.
  
  `resolveRoot` returns a key in the kind it was given: a path stays a string,
  and `{ repo }` comes back as `{ repo }` with the key lower-cased, ready to pass
  to the other methods. Code that implements `TrustStore` itself must now
  provide these overloads.
- 61ce0e1: **Breaking:** `list`, `listGrants` and `tighten` can now throw, when the
  store's directory cannot be resolved (a relative `<PREFIX>_ROOT`, say). Catch
  the error where you call them, or pass an absolute root.
  
  A trust store can now live where the tool's other machine-local files live.
  Pass `vendorDirs` (the same `{ vendor, envVars }` value `machineConfigFile`
  takes) and the store is `<state home>/<tool>/trusted/`, resolved through
  `@osdlc/tiered-dirs`. It follows the convention, Windows' own state home, and
  the `<PREFIX>_ROOT` and `<PREFIX>_STATE_DIR` overrides. A `dirs` factory pins
  the convention or injects a rooted tree. A tool under a family root passes
  `app`, as in `{ tool: 'osdlc', app: 'pr-update' }`, and gets
  `<state home>/osdlc/pr-update/trusted/`. Its grants are its own: no other app,
  and not the family root, sees them. `trustStoreDir` takes the same options.
  `envVars` and the `TrustVendorDirs` type are exported.
  
  A tool that opts in reads only the new place. Grants made before, in the old
  place (`$XDG_STATE_HOME/<tool>/trusted/`, or `~/.local/state/<tool>/trusted/`),
  are not carried over, so the person runs the tool's `trust` command again,
  once per tool per machine. The old markers are never read or touched, so an
  older release of the tool keeps using the old place.
  The new place is the old folder only outside Windows and macOS `native`, with
  no `app`, no `<PREFIX>_ROOT` or `<PREFIX>_STATE_DIR`, and an `XDG_STATE_HOME`
  that does not start with `~`. There the grants are already in place; anywhere
  else the store starts empty.
  
  A `dirs` factory alone places the store. Passing `env` or `home` beside it
  throws a `TypeError`, since they would be ignored; the factory closes over
  them instead.
  
  A tool that passes neither `vendorDirs` nor `dir` keeps exactly the place it
  used before.
  
  `list`, `listGrants` and `tighten` used to be documented as never throwing.
  They now throw when the store's directory cannot be resolved, for example for
  a relative `<PREFIX>_ROOT`.
  
  A per-scope marker filed in another repository's `.scopes` folder is no
  longer listed by `listGrants`, nor reported by `untrustAll` for a repository
  whose grants it did not remove. `isTrusted` never read it.

### Patch Changes

- e4fd2d8: The owner lookup in `@osdlc/trust-repo/git` runs git with hooks off, and
  without every variable in typed-git's `REPOSITORY_VARS`, where before it
  removed only `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and
  `GIT_COMMON_DIR`. It still ignores inherited `GIT_CONFIG_*` variables, so an
  `insteadOf` rule passed on from a parent git cannot change the owner. The
  variables are now left out of git's environment only, so `process.env` is no
  longer changed during the lookup.
- Updated dependencies [9c11a22]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/command-seam@0.16.0
  - @osdlc/typed-git@0.23.0

## 0.5.14

### Patch Changes

- Updated dependencies [ebdb5ad]
  - @osdlc/typed-git@0.22.0

## 0.5.13

### Patch Changes

- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0

## 0.5.12

### Patch Changes

- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0

## 0.5.11

### Patch Changes

- Updated dependencies [6d37030]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/command-seam@0.15.1
  - @osdlc/typed-git@0.19.0

## 0.5.10

### Patch Changes

- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0

## 0.5.9

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0

## 0.5.8

### Patch Changes

- Updated dependencies [cde222c]
  - @osdlc/typed-git@0.16.0

## 0.5.7

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0

## 0.5.6

### Patch Changes

- Updated dependencies [e1a5941]
- Updated dependencies [cb8eafc]
  - @osdlc/command-seam@0.15.0
  - @osdlc/typed-git@0.14.0

## 0.5.5

### Patch Changes

- 2d0e130: `originOwner` now matches the `github:`, `gitlab:` and similar shortcut prefixes case-insensitively. A remote such as `GitHub:///evil/x` or `GitHub://x/evil/x` returned an owner like `github.com/evil`; it now returns null.

## 0.5.4

### Patch Changes

- Updated dependencies [25ccd9e]
  - @osdlc/typed-git@0.13.0

## 0.5.3

### Patch Changes

- Updated dependencies [e0aaba5]
  - @osdlc/typed-git@0.12.0

## 0.5.2

### Patch Changes

- Updated dependencies [82d9841]
- Updated dependencies [ebe0e0d]
  - @osdlc/typed-git@0.11.0

## 0.5.1

### Patch Changes

- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0
  - @osdlc/typed-git@0.10.0

## 0.5.0

### Minor Changes

- b835ae4: `list` and `listGrants` no longer report a whole-repository grant from a stray or renamed marker file (`old-repo`, an editor's `repo~`), which `isTrusted` never read and `untrustAll` never removed.
  `homeDir` and `expandTilde` are now `@osdlc/tiered-dirs`'s (a new runtime dependency). Behaviour change: `homeDir` throws a `TieredDirsError` (code `MISSING_BASE_DIR`) instead of a plain `Error` when no absolute home can be found; the home it returns is unchanged.

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [fdef74f]
  - @osdlc/command-seam@0.13.0
  - @osdlc/etag-write@0.3.0
  - @osdlc/tiered-dirs@0.5.0
  - @osdlc/typed-git@0.9.0

## 0.4.0

### Minor Changes

- 9616994: Grants for one tool, a private store, Windows path matching, and the path expander and git owner lookup that tools used to write themselves.
  
  - Grants are keyed by root and scope. The scope is `*` (`WHOLE_REPO_SCOPE`) for the whole repository, or any string you choose, such as a tool id. `isTrusted`, `trust`, `untrust` and `markerPath` take an optional `scope`, which defaults to `*`, so existing calls behave as before. A whole-repository grant covers every scope. Every store method trims its scope, so `'just '` and `'just'` are one grant. A scope that is then empty, longer than 200 characters or holds a control character throws a `TypeError`. `trust(root, '*')` throws too: a whole-repository grant is `trust(root)`, so a typed scope cannot widen into one. Existing markers are read as they are, with no migration.
  - New `parseTrustScope(input)`: a scope a person typed, trimmed and checked, with `*` refused. A CLI calls it on a `--scope` value and reports the `TypeError` as a usage error.
  - New store members: `untrustAll(root)` removes the root's marker and its whole folder of per-scope grants, `listGrants()` lists every grant with its scope, and `tighten()` sets the store's file modes. `list()` still returns only roots with a whole-repository grant.
  - `resolveExecGate` and `policyExecGate` take `scopes`, every tool a command will run (a mise task also runs mise). The gate allows the run only when every scope is trusted. `ExecGate` gains `scopes` and `missing`. `policyExecGate` returns `decisions`, one per scope. `TrustPolicy` gains `scopes`, rules for one scope each. A trusted `TrustDecision` now carries `scope`, the grant or rules that decided. A scope named after an `Object.prototype` member (`constructor`, `__proto__`) is an ordinary scope.
  - `policyExecGate` with `flag: false` now returns before any lookup. It reads no marker and does not call `ownerOf`, so `--no-exec` runs no git.
  - The store directory is created 0700 and markers are written 0600.
  - New `expandTrustPath(raw, home)`: the `expandPath` most tools want. It expands `~` and resolves symlinks in the glob's static prefix. Remove your own copy and use this one.
  - New entry point `@osdlc/trust-repo/git` with `originOwner(root)`, the git-backed `ownerOf` for `policy.owners`. The package now depends on `@osdlc/command-seam` and `@osdlc/typed-git`. The main entry point still runs no program.
  - Trust paths match on Windows. Keys and `paths` globs use `/` and a lower-case drive letter, and `~\` expands. New `normalizeTrustPath` and `expandTilde`. Windows was not supported before, so no Windows marker from an older release exists to move. Concurrent grants for one root no longer fail with `EPERM` on Windows.
  
  **Breaking changes**
  
  - `TrustStore` has new required members: `untrustAll`, `listGrants` and `tighten`, and a `scope` parameter on `markerPath`, `isTrusted`, `trust` and `untrust`. `TrustResult` has a new required `scope`. What to do: a class or test double that implements `TrustStore` adds the three methods and accepts `scope`. Code that builds a `TrustResult` sets `scope` (`WHOLE_REPO_SCOPE` for a whole-repository grant). A store from `trustStore()` needs no change.
  - `ExecGate` has new required fields `scopes` and `missing`. What to do: code that builds an `ExecGate` by hand, such as a test double, adds them (`scopes: ['*']`, `missing: []` for a trusted whole-repository gate).
  - A trusted `TrustDecision` and `PolicyDecision` now carry `scope`. What to do: a test that compares a decision with deep equality expects `scope: '*'` for a whole-repository grant or a top-level rule.
  - `trust()` now changes the modes of a store that already exists: on POSIX it sets the store directory to 0700 and every marker in it to 0600 when they are looser, including markers an older release wrote at 0755 and 0644. What to do: nothing, unless another account or group reads the store. That no longer works; give that reader its own store.
  - `engines.node` is `^22.22.2 || ^24.15.0 || >=26.0.0`, narrowed from `>=22`, the range of the new dependency `@osdlc/typed-git`. Node 22.0 to 22.22.1, 23, 24.0 to 24.14 and 25 are no longer supported. What to do: upgrade Node to a supported release.

### Patch Changes

- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
  - @osdlc/command-seam@0.12.0
  - @osdlc/typed-git@0.8.1

## 0.3.0

### Minor Changes

- 910deca: Security fixes.
  
  - `policy.owners` now matches the host as well as the owner. An entry is `host/owner` (`gitlab.com/my-org`) or a bare `owner`, which means `github.com/owner`. Before, `my-org` also trusted a clone from `gitlab.com/my-org`. Your `ownerOf` should return `host/owner`; a bare owner it returns is read as a GitHub owner, which keeps an older `ownerOf` working for GitHub remotes.
  - `xdgHome`, and so `trustStoreDir`, now ignores a relative XDG variable, as the XDG spec says, and uses the fallback under `home`. A relative `XDG_STATE_HOME` used to resolve against the cwd, which put the trust store inside whatever directory the tool ran in.
  - The default `home` of `trustStore` and `trustStoreDir` is the new `homeDir()`: `os.homedir()` when it is absolute, else the OS account's home. A relative `HOME` used to put the trust store under the cwd.
  - The README now says plainly that owner trust believes the repository's own git config: the remote URL comes from a `.git/config` that arrives with the directory, so `owners` fits clones you made yourself, and `paths` is the stronger form.

## 0.2.2

### Patch Changes

- fb712e0: Ship the compiled `dist/` only. The `bun` export condition and the TypeScript source are no longer in the package, so Bun, Node and every bundler load the same compiled ESM and `.d.ts` files. Bun still works through the compiled `dist/`.
- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
  - @osdlc/etag-write@0.2.1
  - @osdlc/path-guard@0.3.1

## 0.2.1

### Patch Changes

- Updated dependencies [b9d583c]
  - @osdlc/path-guard@0.3.0

## 0.2.0

### Minor Changes

- d093384: First release. Per-repository consent to run a repository's own scripts: a marker store kept under the XDG state directory, an exec gate that combines a configured value, a per-run flag and the store, and a policy of path globs and owners layered over the markers. It moved here from `@osdlc/cli-tool/trust`.
