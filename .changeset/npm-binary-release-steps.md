---
"@osdlc/npm-binary": minor
---

Added: the release steps around the npm packages, for a script that ships the same binaries on GitHub and Homebrew. `releaseVersion` checks the crate's version against the tag, `buildMatrix` and `RUST_PLATFORMS` give the build jobs, `writeReleaseAssets` writes the renamed binaries and `SHA256SUMS`, `thirdPartyNotices` renders licence notices from cargo-about, `packPackages` and `checkInstall` try the packed packages, and `renderFormula` and `writeFormula` update a Homebrew tap.
