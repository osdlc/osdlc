# @osdlc/npm-binary

## [Unreleased]

## [0.2.0] - 2026-12-28

### Added

- 8ef95e7: the release steps around the npm packages, for a script that ships the same binaries on GitHub and Homebrew. `releaseVersion` checks the crate's version against the tag, `buildMatrix` and `RUST_PLATFORMS` give the build jobs, `writeReleaseAssets` writes the renamed binaries and `SHA256SUMS`, `thirdPartyNotices` renders licence notices from cargo-about, `packPackages` and `checkInstall` try the packed packages, and `renderFormula` and `writeFormula` update a Homebrew tap.

## [0.1.4] - 2026-12-23

### Changed

- 725cb73: Fixes to the launcher and to `publishPackages`, and corrections to the README, guide and TSDoc.

  - The launcher prints `could not run …` and exits 1 when Node throws instead of reporting the failure as an event, such as for a binary that is still being written. The user used to get a stack trace.
  - The launcher keeps waiting when it may not signal the binary, such as one that switched to another user through `sudo`. It used to print `could not run … kill EPERM` and exit while the binary ran on.
  - `publishPackages` can look up versions from `npm run --silent`. npm printed no error there, so a version not yet published stopped the run with an empty message.
  - `publishPackages` looks for published versions on the registry that `publishConfig` names as `@scope:registry`. It used to ask the default registry, so it could skip a package that was not published, or try to publish one that was.
  - `publishPackages` skips a published version when npm is set to print JSON, and when the version has a leading `v` or build metadata (`v1.0.0`, `1.0.0+5`), which npm drops on publish. It used to try to publish them again.
  - When `npm` itself cannot run, the error `publishPackages` throws says why, such as `spawn npm ENOENT`. The reason was missing.
  - `launcherManifest` refuses a `launcherPath` that ends in `.mjs`: Node runs that as an ES module, and the launcher is CommonJS.

  A launcher you already published gets the first two fixes when you render it again.
- Updated dependencies:
  - @osdlc/command-seam@0.16.2

## 0.1.3

### Patch Changes

- Updated dependencies [9c11a22]
  - @osdlc/command-seam@0.16.0

## 0.1.2

### Patch Changes

- Updated dependencies [e1a5941]
  - @osdlc/command-seam@0.15.0

## 0.1.1

### Patch Changes

- f30e5a1: The first release of `@osdlc/npm-binary` on npm. It ships a compiled binary through npm as one launcher package plus one `os`/`cpu`-gated package per platform, which npm picks through `optionalDependencies`.
  
  - Platform names: `platformKey`, `platformPackageName`, `binaryExt`, `binaryFileName`, `binaryPathInPackage`, `findPlatform`, `hostPlatform` and `NPM_PLATFORMS`. Any `process.platform`/`process.arch` pair can be a platform, and an empty `platformPrefix` gives esbuild-style names (`@scope/linux-x64`).
  - `platformManifest` and `launcherManifest` write the two `package.json` shapes. A `template` carries shared fields in the order you give them; `name`, `version` and `description` always come from the arguments; each package's `files` always covers its binary or launcher. `writeJson` and `copyExecutable` write them out.
  - `renderLauncher` writes a CommonJS launcher with no dependencies, for Node 18 or later. It runs the binary for the host with inherited stdio, forwards SIGTERM and SIGHUP, re-raises the binary's signal or exits `128 + signal`, and explains a missing or unsupported platform. It forwards SIGINT only when no standard stream is a terminal, and never on Windows, so one Ctrl-C reaches the binary once. Its handlers are in place before the binary starts, so a signal at startup is never lost. While a standard stream is a terminal, a SIGINT sent to the launcher's pid alone does not reach the binary; stop it with SIGTERM.
  - `publishPackages` publishes the platform packages first and the launcher last, skips versions already on the registry, stops before publishing anything when it cannot tell what is there, and returns the `published` and `skipped` packages. `viewRunner` and `publishRunner` replace `npm` in tests.
  - `cargoTargetDir` asks cargo for its target directory.
  - ESM only, compiled JavaScript with `.d.ts`, Node 22 or newer. Licence `MIT OR Apache-2.0`.

## History before the first public release

These versions were never published. The first release of `@osdlc/npm-binary`
on npm is 0.1.1, and the entry for it is added above this section when it is
released.

### [0.1.0] - 2026-10-06 (unpublished)

#### Added

- Ship a compiled binary through npm as one launcher package plus one
  `os`/`cpu`-gated package per platform.
- Platform helpers: `platformKey`, `platformPackageName`, `binaryExt`,
  `binaryFileName`, `binaryPathInPackage`, `findPlatform`, `hostPlatform`,
  `NPM_PLATFORMS`.
- `platformManifest` and `launcherManifest` package.json builders, which keep
  a product's template key order; `writeJson` and `copyExecutable`.
- `renderLauncher`: a Node launcher shim that resolves the platform package,
  runs the binary with inherited stdio, forwards signals to it and re-raises
  the binary's signal or exits `128 + signal`.
- `publishPackages`: platform packages first, the launcher last, skipping
  versions already published.
- `cargoTargetDir`: cargo's target directory from `cargo metadata`.
