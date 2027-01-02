# @osdlc/ecosystem

## [Unreleased]

## [0.2.4] - 2027-01-02

### Changed

- Updated dependencies:
  - @osdlc/typed-git@0.25.4

### Fixed

- 21d1aef: `discoverCheckouts` and `scanForCheckouts` find a checkout whose folder name starts with a dot, such as a clone of an owner's `.github` repository. Dot-named folders that are not checkouts are still not entered. A scan of a home folder now also finds clones such as `~/.oh-my-zsh`. The locator in `@osdlc/ecosystem`, a directory target of `@osdlc/repo-cleaner` and the checkout search of `@osdlc/workstation-cleaner` find them too.

## [0.2.3] - 2026-12-28

### Changed

- 85ad0c8: The README and guide say that `defaultRoots` gives none for a caller inside a bare store itself when git's `safe.bareRepository` is `explicit`. A caller beside the store or in one of its worktrees is not affected.

## [0.2.2] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.3
  - @osdlc/config-layers@0.13.3
  - @osdlc/typed-git@0.25.3

### Fixed

- 1eaee35: `CheckoutLocator` finds a bare store's worktree that was renamed inside the store's own folder without `git worktree move`, such as `proj/main` renamed to `proj/trunk`, when git lists no other on disk. The repository was left out, since the walk stops at `proj`. Version 0.2.1 only found one moved out of that folder; when a store has both, the row is the one the scan reaches first, which can now be the renamed one.

## [0.2.1] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.1
  - @osdlc/config-layers@0.13.2
  - @osdlc/etag-write@0.3.2
  - @osdlc/file-lock@0.5.1
  - @osdlc/tiered-dirs@0.5.1
  - @osdlc/typed-git@0.25.1

### Fixed

- 57b22d4: `defaultRoots` reads the owner in the caller's own repository. For a caller in a worktree of a bare store whose folder has no `.git` file, it used to read the `origin` of a repository around that folder, such as a dotfiles repository at the home directory, and could give the wrong root. It also counts a bare store as its folder when `core.bare` sits in the store's `config.worktree`, where `git sparse-checkout` moves it, and takes a `caller` that is a file, which threw.

  Fixed: `CheckoutLocator` finds a bare store's worktree that was moved without `git worktree move`, when git lists no other on disk; the repository was left out. Under `safe.bareRepository=explicit` it picks the worktree on the store's HEAD branch, as documented, not the first by path.

  Fixed: `writeRoots` throws `WriteConflictError` when the file changed since it was read into something that is not a YAML mapping. It threw the parse error.

## 0.2.0

### Minor Changes

- e2bf2e2: `CheckoutLocator` finds a repository kept as a bare store with its worktrees beside it: `proj/.git` a file pointing at `proj/.bare` (or a bare `proj/.git` folder), and each branch a worktree inside `proj`. The walk stops at `proj` as before; when git says its `.git` is a bare repository, the locator reads the repository's worktrees from `git worktree list`. The store has no main checkout, so its row is the worktree on the store's own HEAD branch, else its first worktree by path, either still on disk, with `origin` read and matched as for any checkout. A worktree of the store that the walk reaches itself gives the same row, so each store appears once. A `.git` file pointing at a missing or empty folder is still skipped. `defaultRoots` works out the roots for a caller in such a worktree too, using the store's folder (`proj`) where an ordinary caller uses its main checkout; it gave none before.

### Patch Changes

- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0

## 0.1.2

### Patch Changes

- Updated dependencies [fba8690]
  - @osdlc/typed-git@0.24.0

## 0.1.1

### Patch Changes

- Updated dependencies [8614b27]
  - @osdlc/file-lock@0.5.0

## 0.1.0

### Minor Changes

- 8995b20: First release. `@osdlc/ecosystem` holds the settings every osdlc tool shares, one module per concern.
  
  - The package entry gives the family's directories: `OSDLC_VENDOR_DIRS` (`osdlc`, moved by `OSDLC_ROOT` and `OSDLC_<HOME>_DIR`) and `osdlcDirs()`, pinned to the Xdg convention, so `~/.config/osdlc` on Linux and macOS. `osdlcDirs().standalone('osdlc').config().path` is that folder, and a tool passes `vendorDirs: OSDLC_VENDOR_DIRS`, `dirs: () => osdlcDirs()` and its own `env` (`<TOOL>_MACHINE_CONFIG`) to config-layers' `machineConfigFile` to keep its own file under `osdlc/<tool>/` in the same Xdg directories.
  - `@osdlc/ecosystem/repositories` reads and writes `repositories.yaml` in the osdlc config home. Its `roots` list the directories that hold a person's checkouts. `repositoriesFile()` is the handle: `OSDLC_REPOSITORIES` moves the file and must be absolute, the schema is strict, and `writeRoots(roots, { etag })` is a compare-and-swap that edits only the `roots` entry, keeping every other line and its comments, and throws `WriteConflictError` (re-exported from `@osdlc/etag-write`) when the file changed since it was read. It holds the lock file `repositories.yaml.lock` (`@osdlc/file-lock`) while it reads, checks and writes, so of two processes writing over the same read, one writes and the other gets the conflict. A lock is taken over once its holder has exited, or once it is 10 minutes old.
  - `resolveRoots()` gives the roots to scan. An absolute entry or one starting `~` is a root, a relative entry is dropped with a warning naming the file, a missing directory is skipped, and `roots: []` scans nothing. With no file or no `roots`, `defaultRoots()` uses the directory that holds the caller's main checkout, or the one above it when that directory is named after the owner in the caller's `origin`. It never steps up to the home directory or above it: a checkout directly in home uses home, and one that is home itself gets none.
  - `parseRepoTarget('host/owner/name')` (or `'owner/name'`) gives the target as a typed-git `RepoCoordinate`, and throws on any other shape, so a tool can check a `--repo` value before it scans: `locateCheckout(parseRepoTarget(value))`.
  - `CheckoutLocator` and `locateCheckout('owner/name')` find every checkout whose `origin` names a repository, through `@osdlc/typed-git`'s `scanForCheckouts`, `readRemote` and `sameRepo`. Each repository's main checkout is returned once, linked worktrees included. The scan reads each `origin` as written; `locate` resolves an SSH config alias only for a checkout whose owner and name match the target, so the hosts of checkouts that name another repository never reach `ssh -G`. A locator scans the roots once for all its targets, and gives the roots it searched, the file's path, and `depthLimited`, the directories the walk left unopened at `maxDepth`, for a caller's messages. A directory the walk found counts only when git, run in it, says it is the top of a working tree, so a broken `.git` cannot answer with the repository around a root. Every git call the package makes unsets an inherited `GIT_DIR` and the other variables that pick a repository, so the default roots and the locator give the same answer inside a git hook. A bare store with its worktrees beside it (`proj/.git` pointing at `proj/.bare`) is not found yet.
  
  Linux and macOS are tested and block a release. Windows is tested in the repository's Windows tier-2 workflow, which reports but does not block.

### Patch Changes

- 6a93ee1: `defaultRoots` gives no default root outside the home directory when the
  folder that holds the caller's checkout, or the folder above it that would be
  the root, can be written by others (`o+w`, sticky or not). A caller at
  `/tmp/proj` used to get `/tmp`, where anyone can put a checkout whose `origin`
  claims any repository. POSIX only.
- Updated dependencies [9c11a22]
- Updated dependencies [34cba08]
- Updated dependencies [7c6766a]
- Updated dependencies [cb29609]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/command-seam@0.16.0
  - @osdlc/config-layers@0.13.0
  - @osdlc/file-lock@0.4.1
  - @osdlc/typed-git@0.23.0
