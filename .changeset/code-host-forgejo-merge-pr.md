---
"@osdlc/code-host": minor
---

The Forgejo adapter's `mergePr` merges a pull request through
`POST /repos/{owner}/{repo}/pulls/{index}/merge`. It threw
`CodeHostUnsupported` before. It sends the method as `Do`, the head sha as
`head_commit_id`, so Forgejo refuses a moved head in the same request, and
`delete_branch_after_merge: false`. An empty `headSha` throws before any
request. A refusal throws a `FailureError` whose message carries Forgejo's
reason: a 404 (no such pull request, or a closed one) is `not-found`, and a
405 or 409 is `http` with the status. A pull request merged already returns,
as `gh pr merge` does. `setDraft` stays unsupported.
