---
"@osdlc/package-checks": patch
---

`package-checks layer-smoke` installs the layer's workspace dependencies, and theirs, from local tarballs instead of npm, as `package-checks ts` does. A release that bumps a layer's dependency no longer fails the check because the new version is not on npm yet. Build those dependencies before the check. `appManifest` takes the pnpm overrides as an optional third argument.
