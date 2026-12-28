---
"@osdlc/typed-gh": minor
---

**Breaking:** Changed: a client in a clone sends every call about the clone's repository to the clone's host, and the package and its Rust twin agree on more edge cases.

- On a client that names no `repo` and no `hostname`, `prActivity`, `prReviewThreads`, `createReview`, `issueCommentEdit`, `api` with a placeholder in its endpoint and `graphql` with a `fromTarget` variable first ask gh which repository and host the clone is (`gh repo view --json nameWithOwner,url`), as the other calls do. They went to gh's default host, the wrong one in a clone of a GitHub Enterprise repository. Each is one more `gh` run: name `repo` to save it. A test fake that answers these calls must answer that one too, as `fakeGitHub` does, or name `repo`. The verb functions, and a call that names nothing of the clone such as `api('user')`, are unchanged.
- `graphql` with `paginate` throws `RangeError` for a query without `pageInfo`, `hasNextPage` or `endCursor`, which gh would read one page of. Without `partial`, it fails when the last page says any connection has a next page, a nested one included.
- `classifyGhFailure`, and the check for a thing that does not exist, read gh's stderr and not its stdout, which can hold what people wrote. Exit code 4, gh's own for a missing sign-in, is `not-authenticated`. `HTTP 404` and `Could not resolve to a …` are read in any case.
- `errors` in a GraphQL answer that is neither a list nor `null` fails the call, as does `data` that is a list.
- A `repo` of `o/.` or `o/..` throws `RangeError`. Surrounding space and one trailing `.git` are dropped, where space threw and `.git` was kept.
- `headRepositoryOwner` is `null`, not `''`, for an owner with no login.
- `PullRequest`, and `GhPrJson` in `./testing`, have a new field, `closedAt`: code that builds one whole must set it.
- `parseJsonPages` takes only JSON's own white space around a page. It took any, such as a no-break space.
