---
"@osdlc/code-host": minor
---

The Forgejo adapter's `createPr` opens a pull request through
`POST /repos/{owner}/{repo}/pulls` and returns its number and web URL. It threw
`CodeHostUnsupported` before. A pull request already open from the same head
into the same base throws a `FailureError` whose failure has `kind: 'http'` and
`status: 409`. A 404 is `not-found` with a message that names the head and the
base. `draft: true` still throws `CodeHostUnsupported`, since Forgejo
has no draft flag for a new pull request, and the adapter does not add a `WIP:`
title prefix in its place.
