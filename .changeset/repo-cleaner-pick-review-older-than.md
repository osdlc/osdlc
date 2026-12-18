---
"@osdlc/repo-cleaner": minor
---

`clean --pick-review-older-than <duration>` picks every `review` local branch whose last commit is older than the duration (`12h`, `30d`, `6w`), as if each were named with `--pick`. Risks still need `--allow`, `--spare` leaves a row out, and `--archive` archives each first. A plan now records each local branch's last commit, so the pick works with `clean --plan`. The age is measured from when `clean` runs, with or without `--plan`. In the library, `Approval.pickReviewBefore` does the same, and the resolved approval lists the rows in an optional `aged`.
