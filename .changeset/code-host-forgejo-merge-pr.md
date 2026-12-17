---
"@osdlc/code-host": minor
---

The Forgejo adapter's `mergePr` merges a pull request through
`POST /repos/{owner}/{repo}/pulls/{index}/merge`. It threw
`CodeHostUnsupported` before. It sends the method as `Do`, the head sha as
`head_commit_id`, so Forgejo refuses a moved head in the same request, and
`delete_branch_after_merge: false`. An empty `headSha` throws before any
request. A refusal throws a `FailureError` whose message carries Forgejo's
reason when the answer has one. A merge conflict's answer has none, so its
message names only the status and git's output is in `detail`. A 404 (no
such pull request, or a closed one) is `not-found`, with the adapter's own
message, and a 405 or 409 is `http` with the status. A pull request merged
already returns when its head is still the `headSha` given, and throws when
it was merged with another head, which is stricter than `gh pr merge`. A 5xx
reads the pull request too, and does not claim the merge failed when it
cannot tell. `setDraft` stays unsupported.
