---
"@osdlc/package-checks": minor
---

`package-checks layer-smoke` installs a layer's workspace dependencies, and theirs, from local tarballs, as `package-checks ts` does. It took them from npm, so it failed on a release that bumps a layer and its dependency together, before the new version of the dependency was published. Build the dependencies first. `appWorkspace` and `workspaceDependencies` are exported.
