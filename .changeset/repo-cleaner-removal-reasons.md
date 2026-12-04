---
"@osdlc/repo-cleaner": minor
---

`removeCandidate` says why it did not complete as a code as well as text: `CandidateRemoval.reason`
is a `RemovalReason`, such as `{ code: 'prune-drops-others', others }` for a prune that would also
drop other prunable worktrees, `{ code: 'live-process', path, processes }` or
`{ code: 'needs-allow', missing }`, and `null` when it completed. `error` keeps the same text as
before. `REMOVAL_CODES` lists every code.
