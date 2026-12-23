---
"@osdlc/npm-binary": patch
---

Fixes to the launcher and to `publishPackages`, and corrections to the README, guide and TSDoc.

- The launcher prints `could not run …` and exits 1 when Node throws instead of reporting the failure as an event, such as for a binary that is still being written. The user used to get a stack trace.
- The launcher keeps waiting when it may not signal the binary, such as one that switched to another user through `sudo`. It used to print `could not run … kill EPERM` and exit while the binary ran on.
- `publishPackages` can look up versions from `npm run --silent`. npm printed no error there, so a version not yet published stopped the run with an empty message.
- `publishPackages` looks for published versions on the registry that `publishConfig` names as `@scope:registry`. It used to ask the default registry, so it could skip a package that was not published, or try to publish one that was.
- `publishPackages` skips a published version when npm is set to print JSON, and when the version has a leading `v` or build metadata (`v1.0.0`, `1.0.0+5`), which npm drops on publish. It used to try to publish them again.
- When `npm` itself cannot run, the error `publishPackages` throws says why, such as `spawn npm ENOENT`. The reason was missing.
- `launcherManifest` refuses a `launcherPath` that ends in `.mjs`: Node runs that as an ES module, and the launcher is CommonJS.

A launcher you already published gets the first two fixes when you render it again.
