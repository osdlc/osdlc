---
"@osdlc/package-checks": minor
---

package-checks runs git through `@osdlc/typed-git`, a new dependency: the changed files `affected` reads, the paths `semver` checks for changes, the release tag it fetches as a baseline, and the `version.generated.ts` status check in `ts`. Paths with characters git quotes now read as they are. A tag fetch that fails prints one line saying why, in place of git's own output, and its progress is no longer shown. `engines.node` narrows to typed-git's `^22.22.2 || ^24.15.0 || >=26.0.0`.
