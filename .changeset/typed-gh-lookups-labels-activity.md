---
'@osdlc/typed-gh': patch
---

Fixes, and corrections to the README, SECURITY.md and TSDoc.

- `issueView` returns `null` for an issue that does not exist, as documented. It threw a `not-found` failure, because gh says "Could not resolve to an issue or pull request".
- `setIssueLabel` and `issueList({ label })` pass a label name that holds a comma or a quote to gh as one label. A comma split it into two labels, and a quote made gh refuse the call.
- `prFind` finds a branch's open pull request when more than 20 newer closed or merged ones share the branch.
- `prViewSettled` with a `fields` list waits only for `mergeable` and `mergeStateStatus`, and only for the ones in the list. It waited out every attempt for one that was not.
- `prActivity` puts a review that only replies in existing threads before all its replies, at the time it was submitted. With `since`, it keeps a reply that was drafted before `since` and submitted after.
- `prReviewThreads` fails as `unreadable`, and is `null` through `soft`, when GitHub sends a null thread or thread list. It threw a `TypeError`.
- Every method, with `try` and `soft` too, rethrows an error a runner threw as it is when the error's properties cannot be read, such as a revoked proxy. The error from reading it took its place.
- `./testing`: a pull request that `fakeGitHub`'s `createPr` adds no longer takes its review decision, merge state, author and fork owner from the newest row, and a head given as `owner:branch` is a fork's branch.
