---
"@osdlc/code-host": patch
---

Fixed, in the Forgejo adapter:

- `getPr` and `listPrDetails` read every page of a PR's reviews. They read the first 30, the oldest, so a newer request for changes was missed.
- `reviewDecision` keeps a reviewer's approval or request for changes when they comment later, and keeps a request for changes after a push. Either could turn `changes_requested` into `approved` when someone else had approved. An open request to a team gives `review_required`, as one to a person does, and your own pending review no longer does. Two verdicts are compared by time, also across a daylight saving change.
- A review request and a pending review are no longer counted in `reviewCount` or listed in `activity`.
- An inline comment's `location.line` is set. The adapter read a field Forgejo does not send. Replies share the `threadId` of the thread's first comment.
- An edited conversation comment has its `editedAt`.
- A PR or a list entry that Forgejo answers as `null`, one it could not load, is an `unreadable` failure. It threw a `TypeError`.
- The `author` filter of `listPrs` and `listPrDetails` ignores case.

Fixed, on both hosts: `prForBranch` prefers this repository's PR to one from a fork whose branch has the same name. It answered the newest.

Fixed: `assemblePrFacts` gives `null` for `behind` and `ahead` on a PR from a fork. It measured the branch of the same name on `origin`, so a PR from a fork's `main` read as up to date.

Fixed: on GitHub, `reviewCount` leaves out your own pending review.

Fixed: a failed `gh auth status` check shows gh's problem line. It showed only `github.com`.
