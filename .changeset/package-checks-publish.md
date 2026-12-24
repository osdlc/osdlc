---
"@osdlc/package-checks": minor
---

Add `package-checks publish`, which finds every npm package and crate that needs a first release, shows the plan, checks the logins, asks, and publishes them. Add `package-checks logins`, which checks the npm, crates.io and GitHub logins and says how to fix a missing one.

`first-release` waits when crates.io takes no more new crates and then goes on, and checks before it publishes that crates.io accepts the token and that `gh` is an admin of the repository. It makes the release tag only once the trusted publisher is added. `unpublished` lists crates that only need their release hold removed apart from those that need a first release.
